const crypto = require('crypto');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const tickets = db.collection('math_login_tickets');
const users = db.collection('math_wechat_users');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function allowLoginAttempt(userId) {
  const id = 'rate-' + userId;
  const record = tickets.where({ _id: id }).limit(1);
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data: [last] } = await record.get();
    const now = Date.now();
    const checks = (last?.checks || []).filter(time => time > now - 60000);
    if (checks.length >= 12) return false;
    const next = { checks: [...checks, now], purgeAt: new Date(now + 86400000),
      revision: crypto.randomBytes(16).toString('hex') };
    if (last) {
      // Compare the revision so concurrent requests cannot overwrite each other's attempts.
      const revision = last.revision ?? db.command.exists(false);
      const { stats } = await tickets.where({ _id: id, revision }).update({ data: next });
      if (stats.updated === 1) return true;
    } else {
      try {
        await tickets.add({ data: { _id: id, ...next } });
        return true;
      } catch (error) {
        if (!(await record.get()).data.length) throw error;
      }
    }
  }
  return false;
}

async function approveBinding(row, identity, action) {
  if (row.approvedIdentity && row.approvedIdentity !== identity) {
    return { status: 409, error: '此绑定请求已由另一个微信确认。' };
  }
  if (action === 'check' || row.approvedIdentity) {
    return { purpose: 'bind', state: row.approvedIdentity ? 'approved' : 'pending' };
  }
  const { stats } = await tickets.where({
    _id: row._id, purpose: 'bind', approvedIdentity: null, consumed: false, expiresAt: db.command.gt(Date.now())
  }).update({ data: { approvedIdentity: identity } });
  if (stats.updated !== 1) return { status: 409, error: '绑定请求刚发生变化，请返回电脑查看。' };
  return { purpose: 'bind', state: 'approved' };
}

exports.main = async (event) => {
  const { OPENID, APPID } = cloud.getWXContext();
  if (!OPENID || APPID !== 'YOUR_WECHAT_APPID') {
    return { status: 401, error: '请从本项目的小程序打开登录确认页。' };
  }
  const { action, code, role = 'student' } = event || {};
  if (action !== 'check' && action !== 'approve') return { status: 404, error: '接口不存在。' };
  if (typeof code !== 'string' || !/^(?:[0-9]{6}|W-[a-f0-9]{32})$/.test(code)) {
    return { status: 404, error: '请核对电脑上显示的登录码或绑定码。' };
  }
  const id = hash(code);
  const identity = hash(`${APPID}:${OPENID}`);
  const originalUser = identity.slice(0, 32);
  try {
    if (!await allowLoginAttempt(originalUser)) return { status: 429, error: '尝试过于频繁，请一分钟后再试。' };
    const { data: [row] } = await tickets.where({ _id: id }).limit(1).get();
    if (!row) return { status: 404, error: '找不到此登录请求。' };
    if (row.expiresAt <= Date.now()) return { status: 410, error: '登录码已过期，请刷新电脑网页。' };
    if (row.consumed) return { status: 409, error: '登录码已使用，请在电脑上重新获取。' };
    if (row.purpose === 'bind') return await approveBinding(row, identity, action);
    const accountQuery = users.where({ _id: identity }).limit(1);
    const { data: [account] } = await accountQuery.get();
    let userId = account?.userId || originalUser;
    if (row.approvedUserId && row.approvedUserId !== userId) {
      return { status: 409, error: '此请求已由另一个账号确认。' };
    }
    if (action === 'check') {
      return { state: row.approvedUserId ? 'approved' : 'pending', userId, canTeach: true };
    }
    if (!['student', 'teacher'].includes(role)) {
      return { status: 400, error: '请选择学生或教师身份。' };
    }
    if (!row.approvedUserId) {
      if (!account) {
        try {
          await users.add({ data: { _id: identity, userId } });
        } catch (error) {
          const { data: [created] } = await accountQuery.get();
          if (!created) throw error;
          userId = created.userId;
        }
      }
      const { stats } = await tickets.where({
        _id: id, approvedUserId: null, consumed: false, expiresAt: db.command.gt(Date.now())
      }).update({ data: { approvedUserId: userId, approvedRole: role } });
      if (stats.updated !== 1) return { status: 409, error: '登录请求刚发生变化，请返回电脑查看。' };
    }
    return { state: 'approved', userId, role: row.approvedUserId ? row.approvedRole || 'student' : role };
  } catch (error) {
    console.error('Cloud mini login failed', error.errCode || error.code || error.name);
    return { status: 502, error: '云端账号服务暂不可用。' };
  }
};
