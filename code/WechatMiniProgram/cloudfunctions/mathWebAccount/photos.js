const crypto = require('crypto');

// Keep each encoded part below both the document and HTTPS response limits.
const partSize = 320 * 1024;
const day = 86400000;
let nextCleanup = 0;
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = (status, error) => ({ status, error });

async function photos(db, owner, input, mobile) {
  const table = db.collection('math_photo_transfers');
  const now = Date.now();
  const { op, photoId, index } = input || {};
  const permitted = mobile ? ['start', 'put', 'finish'] : ['list', 'get', 'part', 'received'];
  if (!permitted.includes(op)) return fail(400, '不支持此题图操作。');
  const serverRecord = { _openid: db.command.exists(false) };
  if ((op === 'start' || op === 'list') && now >= nextCleanup) {
    nextCleanup = now + 600000;
    try { await table.where({ ...serverRecord, purgeAt:db.command.lt(new Date(now)) }).remove(); }
    catch (error) { console.warn('Photo expiry cleanup', error.errCode || error.code || error.name); }
  }
  const one = async criteria => (await table.where({ ...criteria, ...serverRecord }).limit(1).get()).data[0];
  const live = { ...serverRecord, kind: 'photo', owner, expires: db.command.gt(now) };
  const summary = row => ({ photoId: row.photoId, size: row.size, name: row.name,
    expiresAt: row.expires / 1000, parts: Math.ceil(row.size / partSize), partSize, state: row.state });
  if (op === 'list') {
    const { data } = await table.where({ ...live, state: 'ready' }).limit(30).get();
    return { photos: data.sort((a, b) => b.expires - a.expires).map(summary) };
  }
  if (op === 'start') {
    const { requestId, size, ext } = input;
    if (typeof requestId !== 'string' || !/^[a-z0-9-]{16,64}$/.test(requestId) ||
        !Number.isInteger(size) || size < 1 || size > 20 * 1024 * 1024 || !['png','jpg','webp'].includes(ext)) {
      return fail(400, '请选择不超过 20 MB 的 JPG、PNG 或 WebP 题图。');
    }
    const id = digest(owner + ':' + requestId);
    const row = { kind:'photo', owner, photoId:id, generation:crypto.randomBytes(16).toString('hex'), size, name:'题图-' + id.slice(0, 8) + '.' + ext,
      state:'uploading', expires:now + day, purgeAt:new Date(now + day) };
    const previous = await one({ ...live, photoId:id });
    if (previous) return previous.size === size && previous.name === row.name ? summary(previous) : fail(409, '题图已变化，请重新选图。');
    // Fixed per-account slots bound storage even for simultaneous or abandoned uploads.
    const firstSlot = parseInt(id.slice(0, 8), 16) % 30;
    for (let n = 0; n < 30; n++) {
      const slot = digest('photo-slot:' + owner + ':' + (firstSlot + n) % 30);
      const old = await one({ _id:slot });
      if (old?.photoId === id && old.expires > now) {
        return old.size === size && old.name === row.name ? summary(old) : fail(409, '题图已变化，请重新选图。');
      }
      if (old && old.expires > now) continue;
      if (old) {
        const { stats } = await table.where({ _id:slot, photoId:old.photoId, expires:old.expires }).update({ data:row });
        if (stats.updated) return summary(row);
      } else {
        try { await table.add({ data:{ ...row, _id:slot } }); return summary(row); }
        catch (error) { if (!await one({ _id:slot })) throw error; }
      }
      // Inspect the winner before advancing so duplicate requests use the same slot.
      const winner = await one({ _id:slot });
      if (winner?.photoId === id) return summary(winner);
    }
    return fail(429, '这个账号 24 小时内的 30 个题图名额已用完。');
  }
  if (typeof photoId !== 'string' || !/^[a-f0-9]{64}$/.test(photoId)) return fail(400, '题图编号无效。');
  const row = await one({ ...live, photoId });
  if (!row) return fail(404, '题图已过期或不属于当前微信账号。');
  const chunks = { kind:'part', photoId, owner, generation:row.generation };
  const match = { _id:row._id, photoId, owner, generation:row.generation };
  const total = Math.ceil(row.size / partSize);
  if (op === 'received') {
    if (row.state === 'uploading') return fail(409, '题图尚未上传完成。');
    await table.where({ ...match, state:'ready' }).update({ data:{ state:'received' } });
    await table.where({ ...chunks, ...serverRecord }).remove();
    return { received:true };
  }
  if (op === 'finish') {
    if (row.state === 'uploading') {
      if ((await table.where({ ...chunks, ...serverRecord }).count()).total !== total) return fail(409, '题图上传不完整，请重试。');
      await table.where({ ...match, state:'uploading' }).update({ data:{ state:'ready' } });
    }
    return summary({ ...row, state:row.state === 'uploading' ? 'ready' : row.state });
  }
  if (!mobile && row.state !== 'ready') return fail(409, '题图已接收或尚未上传完成。');
  if (op === 'get') return summary(row);
  if (!Number.isInteger(index) || index < 0 || index >= total) return fail(400, '题图分片编号无效。');
  const key = digest('part:' + photoId + ':' + row.generation + ':' + index);
  const secret = process.env.MATH_WEB_BRIDGE_KEY;
  if (!secret || secret.length < 32) return fail(503, '题图中转密钥尚未配置。');
  const encryptionKey = crypto.createHmac('sha256', secret).update('photo-v1:' + key).digest();
  const existing = await one({ _id:key, owner });
  if (op === 'part') {
    if (!existing) return fail(410, '临时题图已过期。');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(existing.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(existing.tag, 'hex'));
    const bytes = Buffer.concat([decipher.update(Buffer.from(existing.bytes, 'base64')), decipher.final()]);
    return { data:bytes.toString('base64'), sha256:existing.sha };
  }
  if (row.state !== 'uploading') return fail(409, '题图已提交。');
  const len = Math.min(partSize, row.size - index * partSize);
  if (typeof input.data !== 'string' || input.data.length !== 4 * Math.ceil(len / 3)) return fail(400, '题图分片大小有误。');
  const bytes = Buffer.from(input.data, 'base64');
  if (bytes.length !== len || bytes.toString('base64') !== input.data) return fail(400, '题图分片编码有误。');
  const sha = digest(bytes);
  if (!existing) {
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
      await table.add({ data:{ _id:key, ...chunks, bytes:encrypted.toString('base64'), iv:iv.toString('hex'),
        tag:cipher.getAuthTag().toString('hex'), sha, purgeAt:new Date(row.expires) } });
      return { saved:true };
    } catch (error) {
      const winner = await one({ _id:key, owner });
      if (!winner) throw error;
      if (winner.sha === sha) return { saved:true };
    }
  }
  return existing?.sha === sha ? { saved:true } : fail(409, '题图内容已变化，请重新选图。');
}

module.exports = { photos };
