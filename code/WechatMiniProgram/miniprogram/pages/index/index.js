const localAccount = require('../../utils/local-account');
const { maxPhotoBytes, uploadPhoto } = require('../../utils/photo-upload');

function formatExpiry(seconds) {
  const date = new Date(seconds * 1000);
  const time = [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

Page({
  data: { photoPath: '', choosing: false, uploading: false, message: '', needsLogin: false, receipt: null },

  onShow() {
    if (this.data.needsLogin && (localAccount.getPhoneAccount() || wx.getStorageSync('math-login-mode') === '云端微信')) {
      this.setData({ needsLogin: false, message: '' });
    }
    if (this.data.receipt && this.data.receipt.expiresAt * 1000 <= Date.now()) {
      this.setData({ receipt: null });
    }
  },

  choosePhoto(event) {
    if (this.data.choosing || this.data.uploading) return;
    const source = event.currentTarget.dataset.source;
    this.setData({ choosing: true });
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: [source],
      sizeType: ['original', 'compressed'],
      camera: 'back',
      success: ({ tempFiles }) => {
        const photo = tempFiles && tempFiles[0];
        if (!photo || !photo.tempFilePath) return;
        if (photo.size > maxPhotoBytes) {
          this.setData({ message: '请选择不超过 20 MB 的图片。', needsLogin: false });
          return;
        }
        // Keep the same ID for retries if the server received the image but the response was lost.
        this.photoRequestId = `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        this.setData({ photoPath: photo.tempFilePath, message: '', needsLogin: false }, () => {
          wx.pageScrollTo({ selector: '#photoPreview', duration: 220 });
        });
      },
      fail: ({ errMsg }) => {
        const reason = errMsg || '';
        if (/cancel/i.test(reason)) return;
        if (/privacy/i.test(reason)) {
          this.setData({ message: '请同意微信隐私授权后再试。', needsLogin: false });
          return;
        }
        if (/auth|permission/i.test(reason)) {
          const label = source === 'camera' ? '相机' : '照片';
          wx.showModal({
            title: `需要${label}访问权限`,
            content: `请在微信或手机系统设置中允许访问${label}后重试。`,
            confirmText: '打开设置',
            success: ({ confirm }) => { if (confirm) wx.openSetting(); }
          });
          return;
        }
        this.setData({ message: source === 'camera' ? '未能拍摄照片，请重试或从相册选择。' : '未能读取相册，请重试。', needsLogin: false });
      },
      complete: () => this.setData({ choosing: false })
    });
  },

  previewPhoto() {
    if (this.data.photoPath) wx.previewImage({ urls: [this.data.photoPath] });
  },

  discardPhoto() {
    if (this.data.choosing || this.data.uploading) return;
    this.setData({ photoPath: '', message: '', needsLogin: false });
  },

  async sendPhoto() {
    if (!this.data.photoPath || this.data.choosing || this.data.uploading) return;
    this.setData({ uploading: true, progress:0, message: '', needsLogin: false });
    try {
      const receipt = await uploadPhoto(this.data.photoPath, this.photoRequestId, progress => this.setData({progress}));
      this.setData({
        photoPath: '',
        receipt: { ...receipt, expiryLabel: formatExpiry(receipt.expiresAt) }
      }, () => wx.pageScrollTo({ selector: '#photoReceipt', duration: 220 }));
    } catch (error) {
      this.setData({ message: error.message, needsLogin: Boolean(error.needsLogin) });
    } finally {
      this.setData({ uploading: false });
    }
  },

  copyCode() {
    const { receipt } = this.data;
    if (!receipt) return;
    if (Date.now() >= receipt.expiresAt * 1000) {
      this.setData({ receipt: null });
      wx.showToast({ title: '取件码已过期', icon: 'none' });
      return;
    }
    wx.setClipboardData({ data: receipt.code });
  }
});
