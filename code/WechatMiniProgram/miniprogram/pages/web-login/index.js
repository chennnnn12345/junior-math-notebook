const localAccount = require('../../utils/local-account');
const cloudAccount = require('../../utils/cloud-account');
const workspace = require('../../utils/workspace');
const loginCodePattern = /^[0-9]{6}$/;
const bindingCodePattern = /^W-[a-f0-9]{32}$/;

Page({
  data: { simulator: false, cloudMode: false, userId: '', code: '', codeReady: false, binding: false,
    checked: false, busy: false, message: '', role: 'student' },

  onLoad() {
    const role = workspace.selectedRole();
    if (!role) {
      wx.reLaunch({ url: workspace.entry });
      return;
    }
    this.profileOptions = localAccount.profilesForRole(role);
    this.account = localAccount.getPhoneAccount();
    const simulator = localAccount.isSimulator();
    const modes = simulator ? ['本机模拟器', '云端微信', '局域网电脑'] : ['云端微信', '局域网电脑'];
    const mode = modes.includes(wx.getStorageSync('math-login-mode')) ? wx.getStorageSync('math-login-mode') : modes[0];
    this.setData({ role, simulator, modes, mode, modeIndex: modes.indexOf(mode), setup: wx.getStorageSync('math-lan-setup') || '',
      cloudMode: mode === '云端微信', userId: mode === '局域网电脑' && this.account ? this.account.userId : '',
      profiles: role === 'teacher' ? ['教师测试账号'] : ['学生测试账号 A', '学生测试账号 B'],
      profileIndex: Math.max(0, this.profileOptions.indexOf(this.account?.profile || localAccount.testProfile())) });
  },

  changeMode(e) {
    const modeIndex = Number(e.detail.value), mode = this.data.modes[modeIndex];
    this.setData({ modeIndex, mode, cloudMode: mode === '云端微信', checked: false, binding: false,
      code: '', codeReady: false, userId: '', message: '' });
  },
  changeSetup(e) { this.setData({ setup: e.detail.value.trim(), checked: false, message: '' }); },

  selectProfile(e) {
    this.setData({ profileIndex: Number(e.detail.value), checked: false, message: '' });
  },

  async signIn() {
    if (!this.data.simulator || this.data.userId || this.data.checked) return;
    await this.run(async () => {
      this.account = await localAccount.signIn(undefined, this.profileOptions[this.data.profileIndex]);
      this.setData({ cloudMode: false, userId: this.account.userId });
    });
  },

  async logout() {
    await this.run(async () => {
      await localAccount.logout(this.account);
      this.account = null;
      this.setData({ userId: '', code: '', codeReady: false, checked: false, message: '已退出小程序会话。' });
    });
  },

  changeCode(event) {
    const code = event.detail.value.trim();
    const binding = this.data.cloudMode && bindingCodePattern.test(code);
    this.setData({ code, binding, codeReady: binding || loginCodePattern.test(code), checked: false, message: '' });
  },

  async checkLocal(code) {
    const lan = this.data.mode === '局域网电脑';
    const connection = lan ? localAccount.parseConnection(this.data.setup) : null;
    if (lan && !connection) throw new Error('请先粘贴网页“局域网连接设置”中的连接信息。');
    if (!connection && !this.data.simulator) throw new Error('此登录码仅供电脑模拟器使用。');

    const previous = this.account?.connection;
    const profile = this.profileOptions[this.data.profileIndex];
    if (connection && (previous?.origin !== connection.origin || previous?.key !== connection.key || this.account.profile !== profile)) {
      this.account = await localAccount.signIn(connection, profile);
    } else if (!connection) {
      this.account = profile !== localAccount.testProfile() ? await localAccount.signIn(undefined, profile) : await localAccount.restore();
    }
    this.setData({ cloudMode: false, userId: this.account?.userId || '' });
    if (!this.account) throw new Error('请先登录本机测试账号。');

    const result = await localAccount.check(code, this.account);
    this.loginCode = code;
    return { status: result.status, canTeach: result.canTeach };
  },

  async check() {
    await this.run(async () => {
      const code = this.data.code.trim();
      if (!this.data.codeReady) throw new Error('请输入网页上显示的登录码或绑定码。');
      let login;
      if (this.data.mode === '云端微信') {
        this.setData({ cloudMode: true, userId: '' });
        const result = await cloudAccount.request('check', code);
        this.loginCode = code;
        this.setData({ userId: result.userId || '', binding: result.purpose === 'bind' });
        login = { status: result.state };
      } else {
        login = await this.checkLocal(code);
      }
      const checked = login.status === 'pending';
      const instruction = this.data.binding ? '请确认你正在将当前微信绑定到电脑上的账号。' : '请确认这是你正在操作的电脑。';
      this.setData({ checked, message: checked ? instruction : '此请求已确认，请回到电脑网页。' });
    });
  },

  async confirm() {
    if (!this.data.checked) return;
    await this.run(async () => {
      let userId = this.data.userId;
      const role = this.data.role;
      if (this.data.cloudMode) {
        const result = await cloudAccount.request('approve', this.loginCode, role);
        if (result.purpose === 'bind') {
          wx.setStorageSync('math-login-mode', this.data.mode);
          wx.setStorageSync('math-classroom-mode', 'cloud');
          this.setData({ checked: false, binding: false, code: '', codeReady: false, message: '已确认，请回到电脑查看绑定结果。' });
          return;
        }
        if (role === 'teacher' && result.role !== role) throw new Error('请更新云端登录服务后重新确认教师登录。');
        userId = result.userId;
        localAccount.forgetPhoneAccount(localAccount.getPhoneAccount());
      } else {
        await localAccount.approve(this.loginCode, this.account, role);
      }
      wx.setStorageSync('math-classroom-mode', this.data.cloudMode ? 'cloud' : 'local');
      wx.setStorageSync('math-login-mode', this.data.mode);
      const message = role === 'student' && !this.data.cloudMode && this.account.connection
        ? '已连接电脑。请确认网页已登录，然后返回拍照页上传。'
        : '已确认，请回到电脑网页。';
      this.setData({ userId, checked: false, code: '', codeReady: false, message });
    });
  },

  returnToWorkspace() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: workspace.homeFor(this.data.role) });
  },

  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try {
      await action();
    } catch (error) {
      if (error.status === 401) {
        localAccount.forgetPhoneAccount(this.account);
        this.account = null;
        this.setData({ userId: '', checked: false });
      }
      this.setData({ message: error.message });
    } finally {
      this.setData({ busy: false });
    }
  }
});
