const environment = 'YOUR_CLOUDBASE_ENV_ID';
let initialized = false;

function initialize() {
  if (!wx.cloud) throw new Error('当前微信版本无法使用云端登录。');
  if (!initialized) {
    wx.cloud.init({ env: environment });
    initialized = true;
  }
}

async function request(action, code, role) {
  initialize();
  let timeout;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(action === 'approve'
        ? '确认响应超时。请先查看电脑网页的结果，再重试。'
        : '查看请求超时。请检查网络，并使用网页当前显示的登录码或绑定码重试。')), 8000);
    });
    const call = wx.cloud.callFunction({ name: 'mathMiniAccount', data: { action, code, ...(role ? { role } : {}) } })
      .catch(() => { throw new Error('无法连接云端账号服务，请检查网络后重试。'); });
    const response = await Promise.race([call, deadline]);
    if (response.result?.status === 404) {
      throw new Error('云端找不到此请求。请核对网页上的登录码或绑定码。');
    }
    if (response.result?.error) throw new Error(response.result.error);
    if (!['pending', 'approved'].includes(response.result?.state)) throw new Error('云端登录响应异常。');
    return response.result;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { environment, initialize, request };
