const localAccount = require('./local-account');
const cloudAccount = require('./cloud-account');
const maxPhotoBytes = 20 * 1024 * 1024;

function readPhoto(path) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      success: (result) => resolve(result.data),
      fail: () => reject(new Error('无法读取这张照片，请重新选择。'))
    });
  });
}

async function sendCloudPhoto(path, requestId, progress) {
  cloudAccount.initialize();
  const data = await readPhoto(path);
  if (!data.byteLength || data.byteLength > maxPhotoBytes) throw new Error('请选择不超过 20 MB 的图片。');
  const header = new Uint8Array(data, 0, Math.min(data.byteLength, 12));
  const starts = (...bytes) => bytes.every((byte, i) => header[i] === byte);
  let ext;
  if (starts(137,80,78,71,13,10,26,10)) ext = 'png';
  else if (starts(255,216,255)) ext = 'jpg';
  else if (starts(82,73,70,70) && String.fromCharCode(...header.slice(8)) === 'WEBP') ext = 'webp';
  else throw new Error('请选择 JPG、PNG 或 WebP 格式的题图。');
  async function call(input) {
    let response;
    try { response = await wx.cloud.callFunction({ name:'mathWebAccount', data:{ action:'photos', input } }); }
    catch { throw new Error('未能连接云端，照片已保留，请重试上传。'); }
    const result = response.result;
    if (!result || result.error || result.statusCode) throw Object.assign(new Error(result?.error || '云端题图服务尚未就绪。'), { needsLogin:result?.status === 401 });
    return result;
  }
  const upload = await call({ op:'start', requestId, size:data.byteLength, ext });
  if (!/^[a-f0-9]{64}$/.test(upload.photoId) || !Number.isInteger(upload.partSize) || upload.partSize <= 0 ||
      upload.parts !== Math.ceil(data.byteLength / upload.partSize)) throw new Error('题图服务返回的上传信息无效。');
  if (upload.state === 'uploading') {
    for (let i = 0; i < upload.parts; i += 3) {
      const group = [];
      for (let j = i; j < Math.min(i + 3, upload.parts); j++) {
        const part = data.slice(j * upload.partSize, (j + 1) * upload.partSize);
        group.push(call({ op:'put', photoId:upload.photoId, index:j, data:wx.arrayBufferToBase64(part) }));
      }
      await Promise.all(group);
      if (progress) progress(Math.floor(99 * Math.min(i + 3, upload.parts) / upload.parts));
    }
    await call({ op:'finish', photoId:upload.photoId });
  }
  return { cloud:true, expiresAt:upload.expiresAt };
}

async function uploadPhoto(path, requestId, progress) {
  const simulator = localAccount.isSimulator();
  if (wx.getStorageSync('math-login-mode') === '云端微信') {
    return sendCloudPhoto(path, requestId, progress);
  }
  const account = localAccount.getPhoneAccount() || (simulator ? await localAccount.restore() : null);
  if (!account) {
    throw Object.assign(new Error(simulator
      ? '请先登录本机测试账号。'
      : '请先到「登录网页版」输入电脑的六位码，确认后回来上传。'), { needsLogin: true });
  }

  const data = await readPhoto(path);
  if (data.byteLength > maxPhotoBytes) throw new Error('请选择不超过 20 MB 的图片。');
  const connection = account.connection;
  const header = {
    'Content-Type': 'application/octet-stream',
    'X-Math-Request': '1',
    'X-Photo-Request-Id': requestId,
    Authorization: 'Bearer ' + account.token
  };
  if (connection) header['X-Math-Lan-Key'] = connection.key;

  return new Promise((resolve, reject) => {
    wx.request({
      url: (connection ? connection.origin : localAccount.loopback) + '/api/photos/mini-upload',
      method: 'POST',
      timeout: 30000,
      header,
      data,
      success(response) {
        const { statusCode, data: receipt } = response;
        if (statusCode === 201 && receipt && typeof receipt.code === 'string' && /^\d{6}$/.test(receipt.code)
          && Number.isFinite(receipt.expiresAt)) {
          resolve(receipt);
          return;
        }
        if (connection && (statusCode === 401 || statusCode === 403)) {
          localAccount.forgetPhoneAccount(account);
          reject(Object.assign(new Error('连接已失效，请在电脑网页重新获取手机联调码。'), { needsLogin: true }));
          return;
        }
        reject(new Error((receipt && receipt.error) || '上传未确认，请重试。'));
      },
      fail() {
        reject(new Error(connection
          ? '上传未确认。请检查手机和电脑的网络连接后重试。'
          : '上传未确认。请确认本机联调服务已启动后重试。'));
      }
    });
  });
}

module.exports = { maxPhotoBytes, uploadPhoto };
