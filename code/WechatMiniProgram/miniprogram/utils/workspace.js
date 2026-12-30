const entry = '/pages/welcome/index';

function selectedRole() {
  const role = wx.getStorageSync('math-workspace-role');
  return role === 'student' || role === 'teacher' ? role : null;
}

function homeFor(role) {
  return role === 'teacher' ? '/pages/classroom/index' : '/pages/index/index';
}

function chooseRole() {
  wx.reLaunch({ url: entry + '?choose=1' });
}

module.exports = { entry, selectedRole, homeFor, chooseRole };
