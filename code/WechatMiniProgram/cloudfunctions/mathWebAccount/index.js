const crypto = require('crypto');
const { classroom } = require('./classroom');
const { photos } = require('./photos');
const { credentials } = require('./credentials');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const collection = db.collection('math_login_tickets');
const account = credentials(db);
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const ticketFormat = /^[0-9]{6}$/;
const accountActions = new Set(['accountDetails', 'setPassword', 'dismissPrompt', 'beginBinding', 'finishBinding']);

function reply(statusCode, result) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(result)
  };
}

async function begin(browserHash) {
  const expiresAt = Date.now() + 120000;
  const data = { browserHash, expiresAt, approvedUserId: null, approvedRole: null, consumed: false, purgeAt: new Date(expiresAt + 86400000) };
  for (let attempt = 0; attempt < 16; attempt++) {
    const ticket = String(crypto.randomInt(1000000)).padStart(6, '0');
    const id = hash(ticket);
    const { data: [existing] } = await collection.where({ _id: id }).limit(1).get();
    if (existing) {
      // A redeemed ticket also authenticates classroom requests for up to one day.
      if (existing.expiresAt + 86400000 >= Date.now()) continue;
      const { stats } = await collection.where({ _id: id, expiresAt: existing.expiresAt })
        .update({ data: { ...data, classroomHash: null, classroomExpires: 0 } });
      if (!stats.updated) continue;
    } else {
      try { await collection.add({ data: { _id: id, ...data } }); }
      catch (error) {
        const occupied = await collection.where({ _id: id }).limit(1).get();
        if (occupied.data.length) continue;
        throw error;
      }
    }
    return reply(200, { code: ticket, expiresAt: expiresAt / 1000 });
  }
  return reply(503, { error: '登录请求较多，请稍后再试。' });
}

async function redeem(browserHash, ticket, classroomHash) {
  if (typeof ticket !== 'string' || !ticketFormat.test(ticket)) return reply(404, { error: '登录码无效。' });
  const id = hash(ticket);
  const { data: [row] } = await collection.where({ _id: id, browserHash }).limit(1).get();
  if (!row) return reply(404, { error: '找不到此浏览器发起的登录请求。' });
  if (row.expiresAt <= Date.now()) return reply(410, { error: '登录码已过期，请重新获取。' });
  if (row.consumed) return reply(409, { error: '登录码已使用，请重新获取。' });
  if (!row.approvedUserId) return reply(200, { status: 'pending' });
  const grant = typeof classroomHash === 'string' && hex.test(classroomHash)
    ? { classroomHash, classroomExpires: Date.now() + 86400000 } : {};
  const { stats } = await collection.where({
    _id: id, browserHash, consumed: false, expiresAt: db.command.gt(Date.now()), approvedUserId: row.approvedUserId
  }).update({ data: { consumed: true, ...grant } });
  if (stats.updated !== 1) return reply(409, { error: '登录码已失效，请重新获取。' });
  return reply(200, { status: 'authenticated', userId: row.approvedUserId, role: row.approvedRole === 'teacher' ? 'teacher' : 'student' });
}

async function runClassroom(actor, input) {
  if (!input || typeof input !== 'object') return { status: 400, error: '班级请求格式有误。' };
  try {
    let result;
    await db.runTransaction(async tx => {
      const doc = key => tx.collection('math_classrooms').doc(hash(key).slice(0, 32));
      const writes = new Map();
      result = await classroom({
        async get(key) {
          if (writes.has(key)) return writes.get(key);
          const row = await doc(key).get();
          return row.data?.value || null;
        },
        put: (key, value) => writes.set(key, value),
        remove: key => writes.set(key, null)
      }, actor, input);
      for (const [key, value] of writes) {
        if (value === null) await doc(key).remove();
        else await doc(key).set({ data: { value } });
      }
    });
    return result;
  } catch (error) {
    if (error.classroomStatus) return { error: error.message, status: error.classroomStatus };
    console.error('Classroom transaction failed', error.errCode || error.code || error.name);
    return { error: '班级服务暂不可用，请检查云端班级集合和函数版本。', status: 503 };
  }
}

exports.main = async (event) => {
  if (!event?.httpMethod && event?.action === 'photos') {
    const { APPID, OPENID } = cloud.getWXContext();
    if (!OPENID || APPID !== 'YOUR_WECHAT_APPID') return { status:401, error:'请从本项目的小程序上传。' };
    try {
      const owner = await account.wechatUser(hash(APPID + ':' + OPENID));
      const { data } = await collection.where({ approvedUserId:owner, consumed:true, classroomExpires:db.command.gt(Date.now()) }).limit(1).get();
      if (!data.length) return { status:401, error:'请先在「登录网页版」用云端微信确认登录，再上传题图。' };
      return await photos(db, owner, event.input, true);
    } catch (error) {
      console.error('Cloud photo upload failed', error.errCode || error.code || error.name);
      return { status:503, error:'题图暂未上传成功，请保留照片后重试。' };
    }
  }
  if (!event?.httpMethod && event?.action === 'classroom') {
    const { APPID, OPENID } = cloud.getWXContext();
    if (!OPENID || APPID !== 'YOUR_WECHAT_APPID') return { error: '请从本项目的小程序进入班级。', status: 401 };
    if (['readGraph', 'writeGraph'].includes(event.input?.action)) {
      return { error: '请从电脑网页打开班级导图。', status: 403 };
    }
    if (event.input?.action === 'recordPractice') return { error: '请从电脑网页记录作答。', status: 403 };
    if (event.input?.action === 'shareSummary') return { error: '请从保存错题记录的电脑网页分享。', status: 400 };
    try {
      // Reserve the original identity before allowing the first classroom write.
      const owner = await account.wechatUser(hash(APPID + ':' + OPENID), ['create', 'join'].includes(event.input?.action));
      return runClassroom(owner, event.input);
    } catch (error) {
      console.error('Cloud classroom identity lookup failed', error.errCode || error.code || error.name);
      return { status: 503, error: '班级账号暂不可用，请稍后重试。' };
    }
  }
  if (event?.httpMethod !== 'POST') return reply(405, { error: '请使用 POST。' });
  const key = process.env.MATH_WEB_BRIDGE_KEY || '';
  if (key.length < 32) return reply(503, { error: '云端登录凭证尚未配置。' });
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
  const supplied = String(headers['x-math-bridge-key'] || '');
  if (!crypto.timingSafeEqual(Buffer.from(hash(key)), Buffer.from(hash(supplied)))) {
    return reply(403, { error: '云端登录凭证不匹配。' });
  }
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body;
    if (typeof raw !== 'string' || raw.length > 8192) return reply(400, { error: '请求格式不正确。' });
    let payload;
    try { payload = JSON.parse(raw); } catch { return reply(400, { error: '请求格式不正确。' }); }
    const { action, browserHash, code } = payload || {};
    if (action === 'passwordLogin' || action === 'registerPassword') {
      return reply(200, await account.login(payload, action === 'registerPassword'));
    }
    if (action === 'classroom' || action === 'revokeClassroom' || action === 'photos' || accountActions.has(action)) {
      if (typeof payload.proof !== 'string' || !hex.test(payload.proof)) return reply(403, { error: '班级会话凭据无效。' });
      const classroomHash = hash(payload.proof);
      const grants = collection.where({ classroomHash, consumed: true, classroomExpires: db.command.gt(Date.now()) });
      if (action === 'revokeClassroom') {
        await grants.update({ data: { classroomHash: null, classroomExpires: 0 } });
        return reply(200, { ok: true });
      }
      const { data: [ticket] } = await grants.limit(1).get();
      if (accountActions.has(action)) {
        if (!ticket?.approvedUserId) return reply(401, { error: '登录已失效，请重新登录。' });
        return reply(200, await account.manage(ticket, payload));
      }
      if (action === 'photos') {
        if (!ticket?.approvedUserId) return reply(403, { error:'网页登录已过期，请重新登录后接收题图。' });
        const result = await photos(db, ticket.approvedUserId, payload.input, false);
        return reply(result.status || 200, result);
      }
      if (!ticket?.approvedUserId) return reply(409, { error: '班级会话已失效，请重新登录。' });
      const role = ticket.approvedRole === 'teacher' ? 'teacher' : 'student';
      if (payload.input?.role !== role) return reply(403, { error: '当前会话的身份与请求不符。' });
      const result = await runClassroom(ticket.approvedUserId, payload.input);
      return reply(result.status || 200, result);
    }
    if (action === 'health') {
      // Real account IDs are hexadecimal. This checks an empty classroom without touching user data.
      const result = await runClassroom('health-check', { role: 'teacher', action: 'view' });
      if (result.status) return reply(result.status, result);
      return reply(200, { status: 'ready', classroom: 'ready' });
    }
    if (typeof browserHash !== 'string' || !hex.test(browserHash)) return reply(400, { error: '浏览器凭证无效。' });
    if (action === 'begin') return await begin(browserHash);
    if (action === 'redeem') return await redeem(browserHash, code, payload.classroomHash);
    return reply(404, { error: '接口不存在。' });
  } catch (error) {
    if (error.accountStatus) return reply(error.accountStatus, { error: error.message });
    console.error('Cloud web login failed', error.errCode || error.code || error.name);
    return reply(502, { error: '云端登录服务请求失败，请检查云函数和数据库。' });
  }
};
