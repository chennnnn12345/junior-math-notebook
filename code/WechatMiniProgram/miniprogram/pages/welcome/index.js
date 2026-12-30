const workspace = require('../../utils/workspace');

Page({
  data: { choosing: false },

  onLoad(query) {
    const role = workspace.selectedRole();
    if (role && query.choose !== '1') this.open(role);
  },

  select(event) {
    const role = event.currentTarget.dataset.role;
    if (this.data.choosing || !['student', 'teacher'].includes(role)) return;
    wx.setStorageSync('math-workspace-role', role);
    this.open(role);
  },

  open(role) {
    this.setData({ choosing: true });
    wx.reLaunch({
      url: workspace.homeFor(role),
      fail: () => {
        this.setData({ choosing: false });
        wx.showToast({ title: '打开工作台失败，请重试', icon: 'none' });
      }
    });
  }
});
