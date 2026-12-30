'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);
const derivePassword = (password, salt) => scrypt(password, salt, 64, { N: 16384, r: 8, p: 5 });
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const bindingCode = /^W-[a-f0-9]{32}$/;
const day = 86400000;
const usernameFormat = /^[a-z0-9_]{4,24}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { accountStatus: status });
}

function usernameOf(value) {
  if (typeof value !== 'string' || !usernameFormat.test(value.trim().toLowerCase())) {
    fail(400, '账号名须为 4–24 位字母、数字或下划线。');
  }
  return value.trim().toLowerCase();
}

function validatePassword(value, creating) {
  if (typeof value !== 'string' || !value.length || value.length > 128 ||
      (creating && (Array.from(value).length < 12 || !value.trim()))) {
    fail(400, '请输入 12–128 位密码。');
  }
}

function publicDetails(grant, account) {
  const wechatBound = grant.authMethod !== 'password' || account?.wechatBound === true;
  const username = account?.username || null;
  const missing = wechatBound ? (username ? null : 'set-password') : 'bind-wechat';
  return { wechatBound, username, prompt: account?.dismissedPrompt === missing ? null : missing };
}

function credentials(db) {
  const users = db.collection('math_wechat_users');
  const tickets = db.collection('math_login_tickets');
  const accountId = userId => 'account-' + userId;
  const usernameId = username => 'username-' + hash(username).slice(0, 48);
  const get = async doc => (await doc.get()).data || null;

  async function throttle(username, registering) {
    const key = (registering ? 'signup-' : 'password-rate-') + hash(username).slice(0, 48);
    await db.runTransaction(async tx => {
      const doc = tx.collection('math_login_tickets').doc(key);
      const last = await get(doc);
      const now = Date.now();
      const recent = (last?.checks || []).filter(time => time > now - 600000);
      if (recent.length >= 12) fail(429, '尝试过于频繁，请稍后再试。');
      await doc.set({ data: { checks: [...recent, now], purgeAt: new Date(now + day) } });
    });
  }

  async function savePassword(userId, username, password, fromWechat) {
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = (await derivePassword(password, salt)).toString('hex');
    await db.runTransaction(async tx => {
      const rows = tx.collection('math_wechat_users');
      const account = rows.doc(accountId(userId));
      const name = rows.doc(usernameId(username));
      const existing = await get(account);
      if (existing?.username) fail(409, '此账号已设置账号名和密码。');
      if (await get(name)) fail(409, '该账号名已被使用。');
      await name.set({ data: { userId } });
      await account.set({ data: { username, salt, passwordHash, wechatBound: fromWechat } });
    });
  }

  async function login(payload, registering) {
    const { password, role, classroomHash, browserHash } = payload;
    const username = usernameOf(payload.username);
    validatePassword(password, registering);
    if (!['student', 'teacher'].includes(role) || typeof classroomHash !== 'string' ||
        !hex.test(classroomHash) || typeof browserHash !== 'string' || !hex.test(browserHash)) {
      fail(400, '请选择有效的工作台。');
    }
    let userId;
    if (registering) {
      await throttle(browserHash, true);
      userId = crypto.randomBytes(16).toString('hex');
      await savePassword(userId, username, password, false);
    } else {
      await throttle(username, false);
      const name = await get(users.doc(usernameId(username)));
      const account = name && await get(users.doc(accountId(name.userId)));
      const calculated = await derivePassword(password, account?.salt || '0'.repeat(32));
      if (!crypto.timingSafeEqual(calculated, Buffer.from(account?.passwordHash || '0'.repeat(128), 'hex')) || !account) {
        fail(401, '账号名或密码不正确。');
      }
      userId = name.userId;
    }
    const now = Date.now();
    await tickets.add({ data: {
      _id: 'session-' + classroomHash.slice(0, 48), authMethod: 'password', classroomHash, approvedUserId: userId,
      approvedRole: role, consumed: true, classroomExpires: now + day, purgeAt: new Date(now + day)
    } });
    return { status: 'authenticated', userId, role };
  }

  async function beginBinding(grant, browserHash) {
    if (typeof browserHash !== 'string' || !hex.test(browserHash)) fail(400, '浏览器凭证无效。');
    if (publicDetails(grant, await get(users.doc(accountId(grant.approvedUserId)))).wechatBound) {
      fail(409, '当前账号已绑定微信。');
    }
    const code = 'W-' + crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + 120000;
    await tickets.add({ data: {
      _id: hash(code), purpose: 'bind', browserHash, targetUserId: grant.approvedUserId,
      targetSessionHash: grant.classroomHash, approvedIdentity: null, consumed: false,
      expiresAt, purgeAt: new Date(expiresAt + day)
    } });
    return { code, expiresAt: expiresAt / 1000 };
  }

  async function finishBinding(grant, browserHash, code) {
    if (typeof code !== 'string' || !bindingCode.test(code)) fail(404, '绑定码无效。');
    const id = hash(code);
    function checkTicket(row) {
      if (!row || row.purpose !== 'bind' || row.browserHash !== browserHash ||
          row.targetUserId !== grant.approvedUserId || row.targetSessionHash !== grant.classroomHash) {
        fail(404, '找不到此会话发起的绑定请求。');
      }
      if (!row.consumed && row.expiresAt <= Date.now()) fail(410, '绑定码已过期，请重新获取。');
      if (row.consumed) return { status: 'bound' };
      if (!row.approvedIdentity) return { status: 'pending' };
      return null;
    }

    const pending = checkTicket(await get(tickets.doc(id)));
    if (pending) return pending;
    let result;
    await db.runTransaction(async tx => {
      const grants = tx.collection('math_login_tickets');
      const active = await get(grants.doc(grant._id));
      if (active?.classroomHash !== grant.classroomHash || active.classroomExpires <= Date.now()) {
        fail(401, '登录已失效，请重新登录。');
      }
      const ticket = grants.doc(id);
      const row = await get(ticket);
      result = checkTicket(row);
      if (result) return;

      const rows = tx.collection('math_wechat_users');
      const mapping = rows.doc(row.approvedIdentity);
      const account = rows.doc(accountId(grant.approvedUserId));
      const current = await get(account);
      const linked = await get(mapping);
      const legacyUser = row.approvedIdentity.slice(0, 32);
      const rooms = tx.collection('math_classrooms');
      const legacyClass = await get(rooms.doc(hash('class-' + legacyUser).slice(0, 32)));
      const legacyLink = await get(rooms.doc(hash('link-' + legacyUser).slice(0, 32)));
      if ((linked && linked.userId !== grant.approvedUserId) || legacyClass?.value || legacyLink?.value) {
        fail(409, '该微信已有独立账号或班级记录。请用微信登录原账号，再设置账号名和密码。');
      }
      if (!current?.username || (current.wechatBound && linked?.userId !== grant.approvedUserId)) {
        fail(409, '此账号已绑定其他微信，请刷新账号安全页面。');
      }
      await mapping.set({ data: { userId: grant.approvedUserId } });
      await account.update({ data: { wechatBound: true } });
      await ticket.update({ data: { consumed: true } });
      result = { status: 'bound' };
    });
    return result;
  }

  async function manage(grant, payload) {
    const userId = grant.approvedUserId;
    const account = users.doc(accountId(userId));
    switch (payload.action) {
      case 'accountDetails':
        return publicDetails(grant, await get(account));
      case 'setPassword': {
        if (grant.authMethod === 'password') fail(403, '请先用微信登录，再设置账号名和密码。');
        const username = usernameOf(payload.username);
        validatePassword(payload.password, true);
        await savePassword(userId, username, payload.password, true);
        return publicDetails(grant, { username });
      }
      case 'dismissPrompt':
        await db.runTransaction(async tx => {
          const doc = tx.collection('math_wechat_users').doc(accountId(userId));
          const current = await get(doc);
          const { prompt } = publicDetails(grant, current);
          if (prompt && current) await doc.update({ data: { dismissedPrompt: prompt } });
          if (prompt && !current) await doc.set({ data: { dismissedPrompt: prompt } });
        });
        return { ok: true };
      case 'beginBinding':
        return beginBinding(grant, payload.browserHash);
      case 'finishBinding':
        return finishBinding(grant, payload.browserHash, payload.code);
      default:
        fail(404, '接口不存在。');
    }
  }

  async function wechatUser(identity, reserve = false) {
    const doc = users.doc(identity);
    const current = await get(doc);
    if (current) return current.userId;
    const userId = identity.slice(0, 32);
    if (!reserve) return userId;
    try {
      await users.add({ data: { _id: identity, userId } });
      return userId;
    } catch (error) {
      const record = await get(doc);
      if (!record) throw error;
      return record.userId;
    }
  }

  return { login, manage, wechatUser };
}

module.exports = { credentials };
