/* Mounted on authenticated classroom routes. Each mount owns its requests and forms. */
window.ClassroomPage = {
  mount(root, path, esc) {
    const teacher = path !== '/classroom';
    const role = teacher ? 'teacher' : 'student';
    const report = path === '/teacher/report';
    const roster = path.includes('/student');
    let room, selected = '', busy = false, filter = '', status = 'all';
    let publishKey = '';
    const button = (label, action) => '<button type="button" class="btn btn-ghost btn-sm" data-action="' + action + '">' + label + '</button>';
    const form = (action, content, label, attributes = '') => '<form data-action="' + action + '" ' + attributes + '>' + content +
      '<button class="btn btn-primary btn-sm">' + label + '</button></form>';
    const input = (name, label, max, multiline = false, value = '') => '<label>' + label +
      (multiline ? '<textarea class="ipt" rows="3" name="' + name + '" maxlength="' + max + '" required>' + esc(value) + '</textarea>'
        : '<input class="ipt" name="' + name + '" maxlength="' + max + '" required>') + '</label>';
    const card = (title, content) => '<section class="card classroom-card"><h2>' + title + '</h2>' + content + '</section>';
    const para = value => '<p class="classroom-text">' + esc(value) + '</p>';
    const historyButton = m => m.submission?.number > 1
      ? '<button type="button" class="btn btn-ghost btn-sm" data-action="history" data-member="' + esc(m.id) + '">查看订正记录</button>' : '';
    const dateLabel = stamp => stamp ? ' · ' + esc(new Date(stamp).toLocaleString('zh-CN', { hour12: false })) : '';
    const submissionLabel = sub => '第 ' + (sub.number || 1) + ' 次作答' + dateLabel(sub.submittedAt);
    const snapshot = value => value ? para('已核对 ' + value.count + ' 条错题记录 · ' +
      value.topics.map(t => t.name + '（' + t.count + '）').join('、')) +
      '<p class="note">分享于 ' + esc(new Date(value.sharedAt).toLocaleString('zh-CN')) + '</p>' : '<p class="note">尚未分享错题摘要</p>';
    const taskPicker = () => room.tasks.length ? '<label class="task-choice">选择任务<select class="sel" data-picker>' +
      room.tasks.map(t => '<option value="' + esc(t.id) + '"' + (t.id === selected ? ' selected' : '') + '>' + esc(t.title) + '</option>').join('') +
      '</select></label>' : '<p class="note">暂无班级任务</p>';

    function studentCards() {
      const me = room.me, sub = me.submission;
      let task = taskPicker();
      if (room.task) task += para(room.task.body) + (sub ? '<h3>' + submissionLabel(sub) + '</h3>' + para(sub.answer) +
        '<h3>教师反馈' + dateLabel(sub.reviewedAt) + '</h3>' + para(sub.feedback || '已提交，等待教师反馈。') + historyButton(me) : '') +
        form('submit', input('answer', sub ? '修改作答（重新提交后需重新批阅）' : '我的作答', 500, true, sub?.answer), sub ? '保存作答' : '提交给教师');
      return card('班级任务', task) + card('分享学习难点',
        (me.note ? para(me.note) + button('撤回分享', 'unshare') : '') +
        form('share', input('note', '我想请教的问题', 200, true, me.note), '分享给教师')) +
        card('我的错题摘要', snapshot(me.snapshot) +
          button(me.snapshot ? '更新分享的摘要' : '分享错题摘要给教师', 'shareSummary') +
          (me.snapshot ? ' ' + button('撤回错题摘要', 'revokeSummary') : '')) +
        card('班级关联', para('班内姓名 · ' + me.name) + button('退出班级', 'leave'));
    }

    function memberCards() {
      return room.members.map(m => {
        const sub = m.submission;
        return '<article class="classroom-member" data-name="' + esc(m.name) + '" data-status="' + (sub ? (sub.feedback ? 'reviewed' : 'pending') : 'open') + '">' +
          '<h3>' + esc(m.name) + (room.task ? '<small>' + (sub ? (sub.feedback ? '已反馈' : '待反馈') : '待提交') + '</small>' : '') + '</h3>' +
          (m.note ? '<p class="classroom-text">分享的难点 · ' + esc(m.note) + '</p>' : '<p class="note">尚未分享学习难点</p>') +
          snapshot(m.snapshot) +
          (sub ? '<div class="classroom-answer"><b>' + submissionLabel(sub) + '</b>' + para(sub.answer) + (sub.feedback ? '<b>教师反馈' + dateLabel(sub.reviewedAt) + '</b>' + para(sub.feedback) : '') + (report ? '' : historyButton(m)) + '</div>' +
            (report ? '' : form('feedback', input('feedback', '给这份作答的反馈', 350, true, sub.feedback),
              sub.feedback ? '更新反馈' : '发送反馈', 'data-member="' + esc(m.id) + '"')) : '') +
          (roster ? '<button class="btn btn-ghost btn-sm mt16" data-action="remove" data-member="' + esc(m.id) + '">移出班级</button>' : '') + '</article>';
      }).join('');
    }

    function teacherCards() {
      const members = room.members;
      const done = members.filter(m => m.submission).length;
      const reviewed = members.filter(m => m.submission?.feedback).length;
      const metrics = '<div class="classroom-stats"><span><b>' + members.length + '</b>班级人数</span><span><b>' + done +
        '</b>本项已提交</span><span><b>' + reviewed + '</b>已反馈</span></div>';
      const expires = new Date(room.expires).toLocaleString('zh-CN', { hour12: false });
      const tools = report || roster ? '' : '<div class="classroom-columns">' +
        card('邀请学生', '<strong class="classroom-code">' + esc(room.code) + '</strong><p class="note">' +
          (Date.now() >= room.expires ? '已过期，请换新码。' : '有效至 ' + esc(expires)) + '</p>' +
          button('复制邀请码', 'copy') + ' ' + button('换新码', 'rotate')) +
        card('布置新任务', form('publish', input('title', '任务标题', 60) + input('body', '题目或练习要求', 500, true), '发布给全班')) + '</div>';
      return tools + card(report && room.task ? '任务报告 · ' + esc(room.task.title) : '班级任务', taskPicker() + (room.task ? para(room.task.body) : '') + metrics) +
        (roster ? '' : card('学生分享的高频知识点', (room.sharedTopics || []).length ?
          room.sharedTopics.map(t => para(t.name + ' · ' + t.pupils + ' 人分享')).join('') : para('暂无学生分享错题摘要。'))) +
        card('学生名册', (members.length ? (report ? '' : '<div class="classroom-filters"><label>搜索学生<input class="ipt" type="search" data-filter value="' + esc(filter) +
          '"></label><label>提交状态<select class="sel" data-status><option value="all">全部</option><option value="pending">待反馈</option><option value="reviewed">已反馈</option><option value="done">已提交</option><option value="open">待提交</option></select></label></div>') +
          memberCards() + '<p data-empty hidden>没有符合条件的学生。</p>' : '<p class="note">暂无学生</p>'));
    }

    function applyFilter() {
      let count = 0;
      root.querySelectorAll('article[data-name]').forEach(el => {
        const matches = status === 'all' || status === el.dataset.status || (status === 'done' && el.dataset.status !== 'open');
        el.hidden = !el.dataset.name.includes(filter) || !matches;
        if (!el.hidden) count++;
      });
      const empty = root.querySelector('[data-empty]');
      if (empty) empty.hidden = count !== 0;
    }

    function draw(message = '') {
      const title = report ? '班级报告' : roster ? '学生名册' : teacher ? '班级看板' : '我的班级';
      const empty = teacher ? card('创建班级', form('create', input('name', '班级名称', 40), '创建并获取邀请码')) :
        card('加入教师的班级', form('join', input('code', '教师提供的 12 位邀请码', 12) + input('name', '班内姓名', 24), '确认加入'));
      root.innerHTML = '<header class="teacher-hero"><div><h1>' + title + '</h1>' +
        (room ? '<p>' + esc(room.name) + '</p>' : '') + '</div><div class="teacher-actions">' +
        (report && room ? button('打印班级报告', 'print') : '') + button('刷新班级', 'view') + '</div></header>' +
        '<p data-message role="status">' + esc(message) + '</p>' +
        (room === undefined ? '' : !room ? empty : teacher ? teacherCards() : studentCards());
      const select = root.querySelector('select[data-status]');
      if (select) select.value = status;
      applyFilter();
    }

    async function run(action, data = {}) {
      if (busy) return;
      busy = true;
      root.querySelectorAll('button,select,input,textarea').forEach(el => { el.disabled = true; });
      try {
        if (action === 'join') {
          const preview = await LocalAccount.classroom({ role, action: 'previewInvite', code: data.code });
          if (!root.isConnected || !confirm('以“' + data.name + '”加入“' + preview.className + '”？')) return;
        }
        const result = await LocalAccount.classroom({ role, action, taskId: selected, ...data });
        if (!root.isConnected) return;
        room = result.room;
        selected = room?.task?.id || '';
        if (action === 'publish') publishKey = '';
        draw(action === 'shareSummary' && room?.me && !room.me.snapshot
          ? '没有可分享的错题，已撤回原摘要。' : action === 'view' ? '' : '已保存');
      } catch (error) {
        if (!root.isConnected) return;
        if (error.status === 401) { location.reload(); return; }
        const msg = root.querySelector('[data-message]');
        const picker = root.querySelector('[data-picker]');
        if (picker) picker.value = selected;
        if (msg) msg.textContent = error.message;
        else draw(error.message);
      } finally {
        busy = false;
        root.querySelectorAll('button,select,input,textarea').forEach(el => { el.disabled = false; });
      }
    }
    root.onsubmit = e => {
      e.preventDefault();
      const f = e.target, action = f.dataset.action;
      const data = Object.fromEntries(new FormData(f));
      if (action === 'publish') {
        publishKey ||= crypto.randomUUID().replaceAll('-', '');
        data.requestId = publishKey;
      }
      if (action === 'feedback') {
        data.memberId = f.dataset.member;
        const sub = room.members.find(m => m.id === data.memberId).submission;
        data.version = sub.version;
        data.feedbackVersion = sub.feedbackVersion || '';
      } else if (room?.me) {
        data.memberId = room.me.id;
        data.version = room.me.submission?.version || '';
      }
      run(action, data);
    };
    async function showHistory(member) {
      const dialog = document.createElement('dialog');
      dialog.className = 'classroom-history';
      dialog.setAttribute('aria-label', member.name + '的订正记录');
      dialog.innerHTML = '<h2>订正记录 · ' + esc(member.name) + '</h2><div data-record aria-live="polite"></div>' +
        '<div class="teacher-actions"><button class="btn btn-ghost" data-step="-1">更早一次</button><button class="btn btn-ghost" data-step="1">较新一次</button>' +
        '<button class="btn btn-primary" autofocus data-dismiss>关闭</button></div>';
      root.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.querySelector('[data-dismiss]').onclick = () => dialog.close();
      dialog.showModal();
      const latest = member.submission.number - 1;
      const steps = Array.from(dialog.querySelectorAll('[data-step]'));
      const record = dialog.querySelector('[data-record]');
      async function read(number) {
        steps.forEach(el => { el.disabled = true; });
        record.textContent = '正在读取…';
        try {
          const { revision } = await LocalAccount.classroom({ role, action: 'revision', memberId: member.id, taskId: selected, number });
          if (!dialog.open) return;
          record.innerHTML = '<h3>' + submissionLabel(revision) + '</h3>' + para(revision.answer) +
            '<b>当时的教师反馈' + dateLabel(revision.reviewedAt) + '</b>' + para(revision.feedback || '本次作答未收到反馈。');
          for (const el of steps) {
            const target = number + Number(el.dataset.step);
            el.disabled = target < 1 || target > latest;
            el.onclick = () => read(target);
          }
        } catch (error) { record.textContent = error.message; }
      }
      await read(latest);
    }
    root.onclick = async e => {
      const action = e.target.closest('button[data-action]')?.dataset.action;
      if (!action || busy) return;
      if (action === 'history') {
        const id = e.target.closest('button').dataset.member;
        return showHistory(teacher ? room.members.find(m => m.id === id) : room.me);
      }
      if (action === 'print') return window.print();
      if (action === 'copy') {
        try { await navigator.clipboard.writeText(room.code); root.querySelector('[data-message]').textContent = '已复制邀请码'; }
        catch { root.querySelector('[data-message]').textContent = '请选中邀请码手动复制。'; }
      } else if (action === 'rotate') {
        if (confirm('换新后旧邀请码立即失效。继续吗？')) run('rotate', { code: room.code });
      } else if (action === 'leave') {
        if (confirm('退出后将失去本班任务和反馈的访问权限。确认退出？')) run('leave', { memberId: room.me.id });
      } else if (action === 'remove') {
        const id = e.target.closest('button').dataset.member;
        const pupil = room.members.find(m => m.id === id);
        if (pupil && confirm('将“' + pupil.name + '”移出班级？该学生将失去本班任务和反馈的访问权限。')) run('remove', { memberId: id });
      } else if (action === 'unshare') run('share', { memberId: room.me.id, note: '' });
      else if (['shareSummary','revokeSummary'].includes(action)) run(action, { memberId: room.me.id });
      else run(action);
    };
    root.onchange = e => {
      if (e.target.matches('[data-picker]')) run('view', { taskId: e.target.value });
      if (e.target.matches('select[data-status]')) { status = e.target.value; applyFilter(); }
    };
    root.oninput = e => {
      if (e.target.matches('[data-filter]')) { filter = e.target.value.trim(); applyFilter(); }
      if (e.target.closest('form[data-action="publish"]')) publishKey = '';
    };
    draw();
    run('view');
  }
};

