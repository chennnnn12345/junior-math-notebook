const local = require('../../utils/local-account');
const cloud = require('../../utils/cloud-account');
const workspace = require('../../utils/workspace');

const stages = ['全部', '待反馈', '已反馈', '待提交'];
function rosterSelection(members, stage, preferredId) {
  const list = members.filter(m => {
    const state = !m.submission ? 3 : m.submission.feedback ? 2 : 1;
    return stage === 0 || stage === state;
  });
  const pupilIndex = Math.max(0, list.findIndex(m => m.id === preferredId));
  return { pupilIndex, pupil: list[pupilIndex] || null, choices: list.map(m => ({ id: m.id, name: m.name })) };
}

Page({
  data: {
    teacher: false, simulator: false, mode: '', modes: ['本机联调', '云端微信'], modeIndex: 0,
    busy: false, ready: false, room: null, message: '', fields: {},
    taskIndex: 0, pupilIndex: 0, pupil: null, done: 0, reviewed: 0, expiry: '',
    stages, stage: 0, choices: [], revision: null
  },

  onLoad() {
    const teacher = workspace.selectedRole() === 'teacher';
    const simulator = local.isSimulator();
    this.setData({ teacher, simulator });
    wx.setNavigationBarTitle({ title: teacher ? '教师工作台' : '我的班级' });
  },
  onShow() {
    if (!workspace.selectedRole()) return;
    const saved = wx.getStorageSync('math-classroom-mode');
    const mode = local.getPhoneAccount() ? 'local' : this.data.simulator ? (saved || 'local') : 'cloud';
    this.setData({ mode, modeIndex: mode === 'cloud' ? 1 : 0 });
    this.run('view');
  },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()); },
  refresh() { return this.run('view', { taskId: this.data.room?.task?.id || '' }); },
  changeMode(e) {
    const modeIndex = Number(e.detail.value);
    const mode = modeIndex ? 'cloud' : 'local';
    wx.setStorageSync('math-classroom-mode', mode);
    this.setData({ modeIndex, mode, room: null, ready: false, fields: {}, pupil: null, revision: null, stage: 0, choices: [] });
    this.run('view');
  },
  async request(packet) {
    if (this.data.mode === 'cloud') {
      if (!wx.cloud) throw new Error('当前微信版本无法使用云班级。');
      wx.cloud.init({ env: cloud.environment });
      let response;
      try {
        response = await wx.cloud.callFunction({ name: 'mathWebAccount', data: { action: 'classroom', input: packet } });
      } catch { throw new Error('连接云班级失败，请检查网络或重试。'); }
      if (response.result?.error) throw new Error(response.result.error);
      const expected = ({ previewInvite: 'className', revision: 'revision' })[packet.action] || 'room';
      if (!response.result || !Object.prototype.hasOwnProperty.call(response.result, expected)) {
        throw new Error('云端尚未启用班级，请检查 mathWebAccount 部署版本。');
      }
      return response.result;
    }
    const account = local.getPhoneAccount() || (this.data.simulator ? await local.restore() : null);
    if (!account) throw new Error('请先到“登录网页版”连接本机账号。');
    return local.classroom(packet, account);
  },
  async run(action, extra = {}) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try {
      const packet = { action, role: this.data.teacher ? 'teacher' : 'student', ...extra };
      if (action === 'revision') {
        const { revision } = await this.request(packet);
        const format = time => time ? new Date(time).toLocaleString() : '';
        this.setData({ revision: { ...revision, submittedLabel: format(revision.submittedAt), reviewedLabel: format(revision.reviewedAt) } });
        return;
      }
      if (action === 'join') {
        const preview = await this.request({ role: 'student', action: 'previewInvite', code: extra.code });
        const confirmed = await new Promise((resolve, reject) => wx.showModal({
          title: '确认加入班级', content: '以“' + (extra.name || '') + '”加入“' + preview.className + '”？',
          success: res => resolve(res.confirm), fail: reject
        }));
        if (!confirmed) return;
      }
      const { room } = await this.request(packet);
      const members = room?.members || [];
      const selection = rosterSelection(members, this.data.stage, this.data.pupil?.id);
      const { pupil } = selection;
      const fields = { answer: room?.me?.submission?.answer || '', note: room?.me?.note || '', feedback: pupil?.submission?.feedback || '' };
      if (action === 'publish') this.publishKey = '';
      this.setData({
        room, ...selection, fields, ready: true, revision: null,
        taskIndex: Math.max(0, room?.tasks.findIndex(t => t.id === room.task?.id) || 0),
        expiry: room?.expires ? new Date(room.expires).toLocaleDateString() : '',
        done: members.filter(m => m.submission).length, reviewed: members.filter(m => m.submission?.feedback).length,
        message: action === 'view' ? '' : '已保存'
      });
    } catch (error) {
      this.setData({ revision: null });
      if (action === 'view' || error.status === 401) this.setData({ ready: false, room: null, pupil: null });
      this.setData({ message: error.message });
    } finally { this.setData({ busy: false }); }
  },
  edit(e) {
    const key = e.currentTarget.dataset.field;
    if (key === 'title' || key === 'body') this.publishKey = '';
    this.setData({ ['fields.' + key]: e.detail.value });
  },
  chooseTask(e) {
    const task = this.data.room.tasks[Number(e.detail.value)];
    this.run('view', { taskId: task.id });
  },
  choosePupil(e) {
    const pupilIndex = Number(e.detail.value);
    const pupil = this.data.room.members.find(m => m.id === this.data.choices[pupilIndex].id);
    this.setData({ pupilIndex, pupil, revision: null, 'fields.feedback': pupil.submission?.feedback || '' });
  },
  chooseStage(e) {
    const stage = Number(e.detail.value);
    const selection = rosterSelection(this.data.room.members, stage, this.data.pupil?.id);
    this.setData({ stage, ...selection, revision: null, 'fields.feedback': selection.pupil?.submission?.feedback || '' });
  },
  history(e) {
    const { teacher, pupil, room, revision } = this.data;
    const person = teacher ? pupil : room.me;
    const step = Number(e.currentTarget.dataset.step);
    const number = revision ? revision.number + step : person.submission.number - 1;
    return this.run('revision', { number, memberId: person.id, taskId: room.task.id });
  },
  closeHistory() { this.setData({ revision: null }); },
  copy() { wx.setClipboardData({ data: this.data.room.code }); },
  rotate() {
    wx.showModal({ title: '更换邀请码', content: '旧邀请码将立即失效。', success: res => {
      if (res.confirm) this.run('rotate', { code: this.data.room.code });
    } });
  },
  leave() {
    wx.showModal({ title: '退出班级', content: '退出后将失去本班任务和反馈的访问权限。', success: res => {
      if (res.confirm) this.run('leave', { memberId: this.data.room.me.id });
    } });
  },
  removePupil() {
    const pupil = this.data.pupil;
    wx.showModal({ title: '移出班级', content: '将“' + pupil.name + '”移出班级？该学生将失去本班任务和反馈的访问权限。', success: res => {
      if (res.confirm) this.run('remove', { memberId: pupil.id, taskId: this.data.room.task?.id });
    } });
  },
  act(e) {
    const { room, fields, pupil } = this.data;
    const action = e.currentTarget.dataset.action;
    const taskId = room?.task?.id || '';
    const memberId = room?.me?.id;
    switch (action) {
      case 'create': return this.run(action, { name: fields.name });
      case 'join': return this.run(action, { code: fields.code, name: fields.name });
      case 'publish':
        if (!this.publishKey) this.publishKey = Date.now().toString(16) + Math.random().toString(16).slice(2).padEnd(12, '0');
        return this.run(action, { requestId: this.publishKey, title: fields.title, body: fields.body });
      case 'submit': return this.run(action, { taskId, memberId, answer: fields.answer, version: room.me.submission?.version || '' });
      case 'feedback': return this.run(action, { taskId, memberId: pupil.id, version: pupil.submission.version,
        feedbackVersion: pupil.submission.feedbackVersion || '', feedback: fields.feedback });
      case 'revokeSummary': return this.run(action, { taskId, memberId });
      case 'share': case 'unshare': return this.run('share', { taskId, memberId, note: action === 'share' ? fields.note : '' });
    }
  }
});

