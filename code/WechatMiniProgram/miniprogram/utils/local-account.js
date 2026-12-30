const { selectedRole } = require('./workspace');
const loopback = 'http://127.0.0.1:8765';
const storageKey = 'math-local-account';
let pending;
let phoneAccount;

function isSimulator() {
  const info = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
  return info.platform === 'devtools';
}

function parseConnection(value) {
  const lan = /^MATH-LAN:((?:\d{1,3}\.){3}\d{1,3}):(\d{1,5}):([A-Za-z0-9_-]{24})$/.exec(value);
  if (!lan) return null;
  const [a, b, c, d] = lan[1].split('.').map(Number);
  const privateIp = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  const port = Number(lan[2]);
  if (!privateIp || [b, c, d].some((part) => part > 255) || port < 1 || port > 65535) return null;
  return { origin: `http://${a}.${b}.${c}.${d}:${port}`, key: lan[3] };
}

function request(action, data = {}, account = {}) {
  const { token, connection } = account;
  const header = { 'X-Math-Request': '1', 'Content-Type': 'application/json' };
  if (token) header.Authorization = 'Bearer ' + token;
  if (connection) header['X-Math-Lan-Key'] = connection.key;
  return new Promise((resolve, reject) => {
    wx.request({
      url: (connection?.origin || loopback) + '/api/account/mini/' + action,
      method: 'POST',
      timeout: 5000,
      data,
      header,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data);
        } else {
          reject(Object.assign(new Error(response.data?.error || '本机账号服务未启用。'), { status: response.statusCode }));
        }
      },
      fail() {
        reject(new Error(connection
          ? '手机无法连接电脑的账号服务。请确认两台设备在同一局域网，并检查电脑的联调服务。'
          : '无法连接本机账号服务，请先启动网页后端。'));
      }
    });
  });
}

const profiles = ['student-a', 'student-b', 'teacher-test'];
function testProfile() {
  const profile = wx.getStorageSync('math-test-profile');
  return profiles.includes(profile) ? profile : profiles[0];
}

function profilesForRole(role) {
  return role === 'teacher' ? ['teacher-test'] : ['student-a', 'student-b'];
}

async function signIn(connection, profile = testProfile()) {
  const account = await request('login', { profile }, { connection });
  account.profile = profile;
  if (connection) return { ...account, connection };
  wx.setStorageSync(storageKey, account.token);
  wx.setStorageSync('math-test-profile', profile);
  return account;
}

function restore() {
  if (pending) return pending;
  pending = (async () => {
    const workspaceProfiles = profilesForRole(selectedRole());
    const token = wx.getStorageSync(storageKey);
    if (token === 'signed-out') return null;
    if (!workspaceProfiles.includes(testProfile())) return signIn(undefined, workspaceProfiles[0]);
    if (token) {
      try {
        const account = await request('session', {}, { token });
        return { userId: account.userId, token, profile: testProfile() };
      } catch (error) {
        if (error.status !== 401) throw error;
      }
    }
    return signIn();
  })().finally(() => { pending = null; });
  return pending;
}

async function logout(account) {
  await request('logout', {}, account);
  if (account.connection) forgetPhoneAccount(account);
  else wx.setStorageSync(storageKey, 'signed-out');
}

function forgetPhoneAccount(account) {
  if (phoneAccount === account) {
    phoneAccount = null;
    wx.removeStorageSync('math-lan-session');
  }
}

function getPhoneAccount() {
  const allowed = profilesForRole(selectedRole());
  if (phoneAccount && allowed.includes(phoneAccount.profile)) return phoneAccount;
  const saved = wx.getStorageSync('math-lan-session');
  if (saved && saved.setup === wx.getStorageSync('math-lan-setup')) {
    const connection = parseConnection(saved.setup);
    if (connection && saved.token && saved.userId && allowed.includes(saved.profile || profiles[0])) {
      phoneAccount = { connection, profile: saved.profile || profiles[0], token: saved.token, userId: saved.userId };
    }
  }
  return phoneAccount;
}

async function approve(code, account, role) {
  const result = await request('approve', { code, role }, account);
  phoneAccount = account.connection ? account : null;
  if (phoneAccount) {
    const setup = 'MATH-LAN:' + account.connection.origin.slice('http://'.length) + ':' + account.connection.key;
    wx.setStorageSync('math-lan-setup', setup);
    wx.setStorageSync('math-lan-session', { setup, token: account.token, userId: account.userId, profile: account.profile });
  } else wx.removeStorageSync('math-lan-session');
  return result;
}

module.exports = {
  profilesForRole, loopback, isSimulator, parseConnection, restore, signIn, logout, approve, forgetPhoneAccount, testProfile,
  classroom: (data, account) => request('classroom', data, account),
  getPhoneAccount,
  check: (code, account) => request('check', { code }, account)
};
