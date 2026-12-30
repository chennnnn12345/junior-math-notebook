const workspace = require('./utils/workspace');

App({
  onShow({ path }) {
    const url = '/' + path;
    if (url === workspace.entry) return;
    const role = workspace.selectedRole();
    if (!role) {
      wx.reLaunch({ url: workspace.entry });
    } else if (role === 'teacher' && url !== workspace.homeFor(role) && url !== '/pages/web-login/index') {
      wx.reLaunch({ url: workspace.homeFor(role) });
    }
  }
});
