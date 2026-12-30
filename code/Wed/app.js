/* AI 错题本 · 初中数学 —— PC 网页端原型
   纯静态：hash 路由 + 模板字符串渲染，无框架、无外部依赖 */

(function () {
  'use strict';

  var D = window.APP_DATA;
  var accountState = null;

  /* ---------- 本地持久化（角色记忆） ---------- */
  var LS = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  var K_ROLE = 'kp_role', K_AUTH = 'kp_auth', K_VER = 'kp_ver', VER = '1';
  if (LS.get(K_VER) !== VER) {           // 版本不符则丢弃旧缓存
    LS.del(K_ROLE); LS.del(K_AUTH); LS.set(K_VER, VER);
  }
  var sampleMistakes = D.mistakes;
  function deletedMistakeKey(id) {
    var user = accountState && accountState.userId;
    return 'kp_deleted_mistake:' + (user ? user + ':' : '') + id;
  }
  function readRole() {
    var r = LS.get(K_ROLE);
    return (r === 'student' || r === 'teacher') ? r : null;
  }
  function homeOf(r) { return r === 'teacher' ? '/teacher' : '/mistakes'; }

  var S = {
    role: readRole(),
    auth: LS.get(K_AUTH) === '1',   // 记住登录态（原型用布尔值代替 token）
    trIdx: 0,             // 题目校验当前题
    teacherRoster: { name: '', status: 'all' },
    selected: {},
    theme: '全部',
    state: '全部',
    q: '',
    train: { idx: 0 },
    checked: {},          // 已提交的题目 {variantKey:true}
    streak: { 'KP-1.2.04': 1, 'KP-2.2.05': 1 },
    printOpts: { analysis: true, variant: false }
  };

  /* ============ 小工具 ============ */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function stateTag(st) {
    if (st === 0) return '<span class="tag tag-orange tag-dot">未掌握</span>';
    if (st === 1) return '<span class="tag tag-blue tag-dot">复习中</span>';
    return '<span class="tag tag-green tag-dot">已掌握</span>';
  }
  function stateName(st) { return ['未掌握', '复习中', '已掌握'][st]; }
  function dots(n) {
    var s = '';
    for (var i = 1; i <= 5; i++) s += i <= n ? '★' : '☆';
    return '<span class="dots">' + s + '</span>';
  }
  function findM(id) {
    for (var i = 0; i < D.mistakes.length; i++) if (D.mistakes[i].id === id) return D.mistakes[i];
    return null;
  }
  function themeStat() {
    var map = {};
    D.themes.forEach(function (t) { map[t] = [0, 0, 0]; });
    D.knowledge.forEach(function (k) { map[k.theme][k.state]++; });
    return map;
  }
  function pct(a, b) { return b ? Math.round(a / b * 100) : 0; }

  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast'; t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('on'); }, 2600);
  }

  window.go = function (p) { location.hash = p; };

  function afterMistakeDelete(id) {
    D.mistakes = D.mistakes.filter(function (m) { return m.id !== id; });
    delete S.selected[id];
    window.go('/mistakes');
    toast('已删除错题');
  }

  window.deleteMistake = function (id) {
    var mistake = findM(id);
    if (!mistake || mistake.isLocalPhoto) return;
    if (!window.confirm('确定从错题本删除这道错题？')) return;
    try {
      localStorage.setItem(deletedMistakeKey(id), '1');
    } catch (error) {
      toast('无法保存删除结果，请检查浏览器存储权限。');
      return;
    }
    afterMistakeDelete(id);
  };

  window.toggleSel = function (id) {
    S.selected[id] = !S.selected[id];
    rerender();
  };
  window.selectAll = function () {
    var all = Object.keys(S.selected).filter(function (k) { return S.selected[k]; }).length >= D.mistakes.length;
    D.mistakes.forEach(function (m) { S.selected[m.id] = !all; });
    rerender();
  };
  window.setTheme = function (t) { S.theme = t; rerender(); };
  window.setStateF = function (t) { S.state = t; rerender(); };
  window.setQ = function (v) { S.q = v; rerender(); };

  /* ============ 外壳 ============ */
  var navIcons = {
    notebook: '<rect x="5" y="3" width="15" height="18" rx="3"/><path d="M3 7h4m-4 5h4m-4 5h4m4-9h5m-5 4h3"/>',
    review: '<path d="M3 5v5h5M3.4 9.4A9 9 0 1 1 4 16"/><path d="M12 7v5l3 2"/>',
    chart: '<path d="M3 3v15a3 3 0 0 0 3 3h15M8 16v-5m5 5V5m5 11V8" />',
    printer: '<path d="M6 8V3h12v5m0 9h2a2 2 0 0 0 2-2v-5a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2m11-6h1"/><rect x="6" y="14" width="12" height="7" rx="1"/>',
    group: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1zM16 5a3.5 3.5 0 0 1 0 6.5m2 3a5 5 0 0 1 4 5V20"/>',
    board: '<rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M12 17v4m-4 0h8M7 12l3-3 3 2 4-4"/>',
    book: '<path d="M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Zm0 0v14"/>',
    check: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="m7.5 12 3 3 6-6"/>',
    school: '<path d="m2 9 10-6 10 6H2Zm3 4v4m5-4v4m4-4v4m5-4v4M2 21h20"/>',
    inbox: '<path d="M12 3v10m-4-4 4 4 4-4M5 8l-3 7v4a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-4l-3-7M2 15h6l2 2h4l2-2h6"/>'
  };
  function navIcon(key) {
    return '<span class="nav-icon nav-icon-' + key + '" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
      'stroke-linecap="round" stroke-linejoin="round" focusable="false">' + navIcons[key] + '</svg></span>';
  }
  var NAV_STUDENT = [
    { r: '/mistakes', t: '错题本', ic: 'notebook' },
    { r: '/review', t: '今日复习', ic: 'review' },
    { r: '/report', t: '学情报告', ic: 'chart' },
    { r: '/print', t: '打印 / 导出', ic: 'printer' }
  ];
  var studentSections = [
    { root: '/mistakes', label: '错题本', pages: [['/mistakes', '我的错题'], ['/exams', '真题例题']] },
    { root: '/report', label: '学情报告', pages: [['/report', '学情报告'], ['/mastery', '掌握度']] }
  ];

  function sectionLinks(section, active) {
    if (!section) return '';
    return '<nav class="section-links" aria-label="' + section.label + '">' +
      section.pages.map(function (item) {
        return '<a href="#' + item[0] + '"' + (active === item[0] ? ' aria-current="page"' : '') + '>' + item[1] + '</a>';
      }).join('') + '</nav>';
  }
  var teacherSections = [
    { root: '/teacher', label: '班级管理', icon: 'board', pages: [
      ['/teacher', '班级看板'], ['/teacher/students', '学生名册'], ['/teacher/report', '报告导出']
    ] },
    { root: '/teacher/mastery', label: '教学资源', icon: 'book', pages: [
      ['/teacher/mastery', '知识导图'], ['/exams', '真题例题']
    ] }
  ];
  var NAV_TEACHER = teacherSections.map(function (section) {
    return { r: section.root, t: section.label, ic: section.icon };
  }).concat([
    { r: '/teacher/review', t: '题目校验', ic: 'check' },
    { r: '/teacher/subscribe', t: '机构订阅', ic: 'school' }
  ]);

  function navItems(list, active) {
    return list.map(function (i) {
      var reviewCount = i.r === '/review' && !accountState.enabled ? reviewQueue().length : 0;
      return '<a class="nav-item' + (active === i.r ? ' active" aria-current="page"' : '"') + ' href="#' + i.r + '">' +
        navIcon(i.ic) + '<span>' + i.t +
        (accountState.enabled && ['/teacher/review', '/teacher/subscribe'].includes(i.r) ? '<small>（示例）</small>' : '') + '</span>' +
        (reviewCount ? '<span class="badge-n">' + reviewCount + '</span>' : '') + '</a>';
    }).join('');
  }

  function navHtml(active) {
    var teacher = S.role === 'teacher';
    return '<div class="nav-label">' + (teacher ? '教师工作台' : '学生工作台') + '</div>' +
      navItems(teacher ? NAV_TEACHER : NAV_STUDENT, active);
  }

  function shell(active, crumb, page) {
    var isT = S.role === 'teacher';
    var whoName = accountState.enabled ? (accountState.mode === 'cloud' ? '微信账号' : '本机测试账号') : isT ? '王老师' : D.user.name;
    var whoSub = isT ? (accountState.enabled ? '班级教师' : '示例教师') : accountState.enabled ? '学生 · 账号设置' : D.user.grade + ' · ' + D.user.textbook;
    var accountLabel = isT && !accountState.enabled ? '返回学生端' : '账号';
    var accountPath = isT ? (accountState.enabled ? '/role' : '/mistakes') : '/account';
    var activePage = active.startsWith('/teacher/student/') ? '/teacher/students' : active;
    var section = (isT ? teacherSections : studentSections).find(function (group) {
      return group.pages.some(function (item) { return item[0] === activePage; });
    });
    var classLink = isT ? '' : navItems([{ r: '/classroom', t: '我的班级', ic: 'group' }], active);
    return '<div class="shell' + (isT ? ' teacher-shell' : '') + '">' +
      '<aside class="sidebar">' +
        '<div class="brand"><div class="brand-mark">AI</div>' +
          '<div class="brand-txt"><strong>AI 错题本</strong><span>初中数学 · 浙教版</span></div></div>' +
        '<nav class="nav">' + navHtml(section ? section.root : active) + '</nav>' +
        '<div class="side-foot">' + classLink + '<a class="who" href="#' + accountPath + '"' +
          (active === accountPath ? ' aria-current="page"' : '') + '>' +
          '<div class="avatar">' + (isT ? '师' : '同') + '</div>' +
          '<div class="who-txt"><strong>' + esc(whoName) + '</strong>' +
          '<span>' + esc(whoSub) + '</span></div>' +
          '<span class="note" style="margin-left:auto;white-space:nowrap">' + accountLabel + '</span>' +
        '</a></div>' +
      '</aside>' +
      '<div class="main">' +
        '<header class="topbar">' +
          '<span class="crumb">' + crumb + '</span>' +
          '<span class="spacer"></span>' +
          (accountState.mode === 'classroom-demo' ? '<span class="pill-proto">本机班级演示 · ' + (isT ? '教师' : '学生') + '测试账号</span>' : '') +
          (isT
            ? (accountState.enabled && !['/teacher/review','/teacher/subscribe'].includes(active) ? '' : '<span class="pill-proto">教师预览 · 示例数据</span>')
            : (accountState.mode === 'classroom-demo' ? '' : '<span class="pill-proto">v0.3 · 本地照片可用</span>') +
              '<button class="btn btn-ghost photo-inbox-link" onclick="go(\'/relay\')">' + navIcon('inbox') + '接收手机照片</button>') +
        '</header>' +
        '<div class="page">' + sectionLinks(section, activePage) + page + '</div>' +
      '</div></div>';
  }

  /* ============ 登录 ============ */
  function accountLogin() {
    if (accountState.unavailable) return '<p class="login-foot">无法连接本机服务，请刷新页面重试。</p>';
    if (!accountState.enabled) return '<p class="login-foot">本机账号模式未启用。</p>' +
      '<button class="btn btn-primary account-button" onclick="go(\'/role\')">打开原型预览</button>';
    if (accountState.mode === 'classroom-demo') return '<div id="classroomDemoLogin">' +
      '<button type="button" class="btn btn-primary account-button" data-profile="teacher-test">以教师身份演示</button>' +
      '<button type="button" class="btn btn-secondary account-button" data-profile="student-a">以学生身份演示</button>' +
      '<p class="login-foot" role="status"></p></div>';
    var cloudMode = accountState.mode === 'cloud';
    var wechatLogin = '<div id="localAccountLogin"' + (cloudMode ? ' hidden' : '') + '>' +
      '<p id="accountLoginMode" class="account-code-label"' + (cloudMode ? '>小程序连接方式 · 云端微信' : '>小程序连接方式 · 本机模拟器') + '</p>' +
      '<p id="accountLoginStatus" class="login-foot" role="status"></p>' +
      '<label class="account-code-label" for="accountLoginCode">一次性登录码</label>' +
      '<div class="account-code"><input id="accountLoginCode" readonly><button id="accountCopy" class="btn btn-ghost btn-sm">复制</button></div>' +
      '<button id="accountRefresh" class="btn btn-secondary account-button">重新获取登录码</button>' +
      '<details id="lanSetup" hidden><summary>局域网连接设置</summary><p>手机与电脑连同一 Wi-Fi。首次配对或服务重启后，复制下方信息至小程序「局域网电脑」。</p><input readonly aria-label="局域网连接信息" onclick="this.select()"><button id="setupCopy" class="btn btn-ghost btn-sm">复制连接信息</button></details>' +
      '</div>';
    if (!cloudMode) return wechatLogin;
    return '<div id="cloudLoginMethods">' +
      '<div class="login-methods" role="group" aria-label="登录方式">' +
      '<button type="button" class="btn btn-ghost" data-login-method="password" aria-pressed="true">账号密码</button>' +
      '<button type="button" class="btn btn-ghost" data-login-method="wechat" aria-pressed="false">微信登录</button></div>' +
      '<div data-password-panel><form class="credential-form"><div data-credential-fields></div>' +
      '<label>进入工作台<select name="role"><option value="student">学生</option><option value="teacher">教师</option></select></label>' +
      '<button class="btn btn-primary" type="submit">登录</button></form>' +
      '<button type="button" class="btn btn-ghost account-button" data-register-toggle>创建账号</button>' +
      '<p class="account-feedback" role="status"></p></div>' + wechatLogin + '</div>';
  }

  function viewLogin() {
    return '<div class="login-wrap">' +
      '<div class="login-left">' +
        '<div class="login-brand"><div class="brand-mark">AI</div>AI 错题本 · 初中数学</div>' +
        '<h1>数学错题本<br><em>学习工作台</em></h1>' +
      '</div>' +
      '<div class="login-right"><div class="login-card">' +
        '<h2>' + (accountState.mode === 'classroom-demo' ? '本机班级演示' : accountState.mode === 'cloud' ? '登录工作台' : '用小程序登录') + '</h2>' +
        accountLogin() +
      '</div></div></div>';
  }

  /* ============ 错题本 ============ */
  function filtered() {
    return D.mistakes.filter(function (m) {
      var k = null;
      for (var i = 0; i < D.knowledge.length; i++) if (D.knowledge[i].code === m.kp) k = D.knowledge[i];
      if (S.theme !== '全部' && (!k || k.theme !== S.theme)) return false;
      if (S.state !== '全部' && String(m.status) !== S.state) return false;
      if (S.q) {
        var hay = (m.title + m.ocr + D.kpName(m.kp) + (m.skill || '')).toLowerCase();
        if (hay.indexOf(S.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
  }

  function viewMistakes() {
    var list = filtered();
    var selN = Object.keys(S.selected).filter(function (k) { return S.selected[k]; }).length;

    var chips = '<button class="chip-f' + (S.state === '全部' ? ' on' : '') + '" onclick="setStateF(\'全部\')">全部</button>' +
      '<button class="chip-f' + (S.state === '0' ? ' on' : '') + '" onclick="setStateF(\'0\')">未掌握</button>' +
      '<button class="chip-f' + (S.state === '1' ? ' on' : '') + '" onclick="setStateF(\'1\')">复习中</button>' +
      '<button class="chip-f' + (S.state === '2' ? ' on' : '') + '" onclick="setStateF(\'2\')">已掌握</button>';

    var themeSel = '<select class="sel" onchange="setTheme(this.value)"><option' +
      (S.theme === '全部' ? ' selected' : '') + '>全部</option>' +
      D.themes.map(function (t) {
        return '<option' + (S.theme === t ? ' selected' : '') + '>' + t + '</option>';
      }).join('') + '</select>';

    var rows = list.map(function (m) {
      var on = !!S.selected[m.id];
      return '<div class="mitem' + (on ? ' on' : '') + '" onclick="go(\'/mistake/' + m.id + '\')">' +
        '<div class="thumb"></div>' +
        '<div><h3>' + esc(m.title) + '</h3>' +
          '<div class="meta">' + stateTag(m.status) +
            '<span class="kp">知识点 <b>' + esc(D.kpName(m.kp)) + '</b></span>' +
            (m.skill ? '<span class="tag tag-blue">' + esc(m.skill) + '</span>' : '') +
            '<span class="tag tag-line">难度 ' + m.difficulty + '</span>' +
            '<span class="tag tag-line">' + esc(m.chapter) + '</span>' +
          '</div></div>' +
        '<div class="note">错因：' + esc(m.reasonTag) + '</div>' +
        '<div style="display:flex;align-items:center;gap:10px;justify-content:flex-end">' +
          '<span class="date">' + esc(m.date) + '</span>' +
          '<span class="chk' + (on ? ' on' : '') + '" onclick="event.stopPropagation();toggleSel(\'' + m.id + '\')">✓</span>' +
        '</div>' +
      '</div>';
    }).join('');

    var page =
      '<div class="page-hd"><div><h1>错题本</h1>' +
        '<p>共 ' + D.mistakes.length + ' 道错题 · ' + D.themes.length + ' 个主题</p></div>' +
        '<div class="acts">' +
          '<button class="btn btn-ghost" onclick="selectAll()">全选 / 取消</button>' +
          '<button class="btn btn-primary" onclick="go(\'/print\')">导出 / 打印' +
            (selN ? '（' + selN + '）' : '') + '</button>' +
        '</div></div>' +

      '<div class="filterbar">' + chips +
        '<span style="width:1px;height:18px;background:var(--line)"></span>' + themeSel +
        '<input class="ipt" style="width:220px" placeholder="搜索题目 / 知识点" value="' + esc(S.q) + '"' +
          ' oninput="setQ(this.value)">' +
        '<span class="spacer"></span>' +
        '<span class="note">筛选结果 <b>' + list.length + '</b> 道</span>' +
      '</div>' +

      '<div class="mlist">' + (rows || '<div class="card"><div class="empty"><span class="em-ic">🔍</span>没有符合条件的错题，换个筛选条件试试</div></div>') + '</div>' +

      (selN ? '<div class="card mt16" style="position:sticky;bottom:16px"><div class="card-bd row">' +
        '<b>已选 ' + selN + ' 道</b>' +
        '<span class="right"></span>' +
        '<button class="btn btn-ghost btn-sm" onclick="selectAll()">取消</button>' +
        '<button class="btn btn-primary btn-sm" onclick="go(\'/print\')">去打印</button>' +
      '</div></div>' : '');

    return shell('/mistakes', '错题本', page);
  }

  /* ============ 错题详情 ============ */
  function mistakeDetailLayout(options) {
    var training = options.training || '<button id="mistakeStartTraining" class="btn btn-primary" disabled>开始真题训练</button>';
    return shell('/mistakes', '<span>错题本</span> / <b>错题详情</b>',
      '<div class="page-hd"><div><h1>错题详情</h1><p class="photo-detail-meta">' + esc(options.subtitle) +
      '</p></div><div class="acts">' + options.remove +
      '<button class="btn btn-ghost" onclick="toggleSel(this.dataset.id)" data-id="' + esc(options.id) + '">' +
      (S.selected[options.id] ? '移出打印单' : '加入打印单') + '</button>' + training + '</div></div>' +
      (options.notice || '') + '<div class="split"><div><section class="paper">' +
      '<h2 class="qno' + (options.title ? ' photo-question-title' : '') + '">' +
      esc(options.title || '原题 · OCR 识别结果') + '</h2>' + options.question + '</section>' +
      options.practice + '</div><div><section class="card"><div class="card-hd"><h2>AI 分析</h2></div>' +
      '<div class="card-bd" id="mistakeAnalysisBody">' + options.analysis + '</div></section>' +
      '<div class="mt16">' + options.actions + '</div></div></div>');
  }

  function viewDetail(id) {
    if (/^local-[a-f0-9]{64}(?:-\d{1,2})?$/.test(id)) return PhotoPage.renderDetail(id, shell, mistakeDetailLayout);
    var m = findM(id);
    if (!m) return shell('/mistakes', '错题详情', '<div class="empty">题目不存在</div>');
    var k = null;
    for (var i = 0; i < D.knowledge.length; i++) if (D.knowledge[i].code === m.kp) k = D.knowledge[i];
    var streak = S.streak[m.kp] || 0;

    var variants = m.variants.map(function (v, idx) {
      return '<div class="vrow"><div class="idx">' + (idx + 1) + '</div>' +
        '<div class="stem">' + esc(v.stem) + '</div>' +
        '<span class="tag tag-line">' + (v.type === 'choice' ? '选择' : '填空') + '</span></div>';
    }).join('');

    return mistakeDetailLayout({
      id: m.id,
      subtitle: m.chapter + ' · 录入于 ' + m.date,
      remove: '<button class="btn btn-danger" data-id="' + esc(m.id) + '" onclick="deleteMistake(this.dataset.id)">删除错题</button>',
      training: '<button class="btn btn-primary" onclick="go(\'/train/' + m.id + '\')">开始变式训练</button>',
      question: '<div class="qtext">' + esc(m.title) + '</div>' +
        '<div class="hand"><b>我的作答（手写识别）</b>' + esc(m.studentAnswer) + '</div>' +
        '<div class="ocr"><b>OCR 原文</b>' + esc(m.ocr) + '</div>',
      practice: '<div class="card mt16"><div class="card-hd"><h2>变式题</h2>' +
        '<span class="sub">' + m.variants.length + ' 道</span>' +
        '<div class="acts"><button class="btn btn-teal btn-sm" onclick="go(\'/train/' + m.id + '\')">逐题训练</button></div>' +
        '</div><div class="card-bd" style="padding-top:6px">' + variants + '</div></div>',
      analysis:
            '<dl class="kv">' +
              '<dt>知识点</dt><dd><b style="color:var(--blue)">' + esc(k ? k.name : '') + '</b>' +
                '<div class="note">' + esc(m.kp) + ' · ' + esc(k ? k.theme : '') + ' · ' + dots(k ? k.star : 0) + '</div>' +
                '<button class="btn btn-ghost btn-sm mt8" data-kp="' + esc(m.kp) + '" onclick="ExamBankPage.related(this.dataset.kp)">找同知识点真题</button></dd>' +
              '<dt>关联知识点</dt><dd>' + (m.related.length ?
                m.related.map(function (c) { return '<span class="tag tag-line" style="margin-right:4px">' + esc(D.kpName(c)) + '</span>'; }).join('')
                : '<span class="note">无</span>') + '</dd>' +
              '<dt>错误原因</dt><dd><span class="tag tag-orange">' + esc(m.reasonTag) + '</span>' +
                '<div class="note">' + esc(m.reason) + '</div></dd>' +
              '<dt>难度</dt><dd>' + dots(m.difficulty) + '</dd>' +
              '<dt>当前状态</dt><dd>' + stateTag(m.status) + '</dd>' +
            '</dl>' +
            '<div class="divider"></div>' +
            '<div class="note"><b>纠正思路</b><br>' + esc(m.analysis) + '</div>' +
            '<div class="divider"></div>' +
            '<div class="row"><span class="note">连续做对</span>' +
              '<span class="streak" style="margin:0"><span class="sdots">' +
                '<i class="' + (streak >= 1 ? 'on' : '') + '">1</i>' +
                '<i class="' + (streak >= 2 ? 'on' : '') + '">2</i>' +
              '</span></span>' +
              '<span class="note">' + (streak >= 2 ? '已达「已掌握」' : '再做对 ' + (2 - streak) + ' 次即掌握') + '</span>' +
            '</div>',
      actions: '<button class="btn btn-ghost btn-sm" onclick="go(\'/mastery\')">查看掌握度看板</button>'
    });
  }

  /* ============ 训练 ============ */
  function viewTrain(id) {
    var m = findM(id);
    if (!m) return shell('/mistakes', '训练', '<div class="empty">题目不存在</div>');
    var idx = Math.min(S.train.idx || 0, m.variants.length - 1);
    var v = m.variants[idx];
    var key = m.id + ':' + idx;
    var done = !!S.checked[key];
    var chosen = S.picks && S.picks[key];

    var body = '';
    if (v.type === 'choice') {
      body = '<div class="opts">' + v.options.map(function (o, i) {
        var cls = 'opt';
        if (done) {
          if (i === v.answer) cls += ' right';
          else if (chosen === i) cls += ' wrong';
        } else if (chosen === i) cls += ' on';
        return '<button class="' + cls + '" onclick="pick(\'' + key + '\',' + i + ')"' +
          (done ? ' disabled' : '') + '><span class="k">' + 'ABCD'[i] + '</span><span>' + esc(o) + '</span></button>';
      }).join('') + '</div>';
    } else {
      body = '<div class="fillbox"><input class="ipt" id="fillIn" placeholder="输入答案（如：2、k>1、70）"' +
        ' value="' + esc(done ? (chosen || '') : '') + '"' + (done ? ' disabled' : '') + '>' +
        '<button class="btn btn-primary" onclick="submitFill(\'' + key + '\')"' + (done ? ' disabled' : '') + '>提交</button></div>';
    }

    var verdict = '';
    if (done) {
      var ok = judge(v, chosen);
      verdict = '<div class="verdict ' + (ok ? 'ok' : 'no') + '">' +
        '<b>' + (ok ? '✓ 答对了' : '✗ 答错了') + '</b><br>' +
        '正确答案：<b>' + esc(v.type === 'choice' ? v.options[v.answer] : v.answer) + '</b><br>' +
        '<span style="display:block;margin-top:6px">' + esc(v.analysis) + '</span></div>';
    }

    var streak = S.streak[m.kp] || 0;
    var page = '<div class="train-wrap">' +
      '<div class="page-hd"><div><h1>变式训练</h1>' +
        '<p>' + esc(D.kpName(m.kp)) + ' · 第 ' + (idx + 1) + ' / ' + m.variants.length + ' 题</p></div>' +
        '<div class="acts"><button class="btn btn-ghost" onclick="go(\'/mistake/' + m.id + '\')">返回错题</button></div></div>' +

      '<div class="qcard">' +
        '<div class="qmeta"><span class="tag tag-blue">' + esc(D.kpName(m.kp)) + '</span>' +
          '<span class="tag tag-line">' + (v.type === 'choice' ? '选择题' : '填空题') + '</span>' +
          '<span class="tag tag-line">难度 ' + m.difficulty + '</span></div>' +
        '<h2>' + esc(v.stem) + '</h2>' +
        body + verdict +
        '<div class="streak" style="justify-content:flex-end">' +
          '<span>连续做对</span><span class="sdots">' +
            '<i class="' + (streak >= 1 ? 'on' : '') + '">1</i>' +
            '<i class="' + (streak >= 2 ? 'on' : '') + '">2</i></span>' +
          '<span>' + (streak >= 2 ? '已掌握' : '再对 ' + (2 - streak) + ' 次') + '</span></div>' +
      '</div>' +

      '<div class="row mt16">' +
        '<button class="btn btn-ghost" onclick="prevV(' + idx + ')"' + (idx === 0 ? ' disabled' : '') + '>上一题</button>' +
        (done ? '<button class="btn btn-ghost" onclick="retry(\'' + key + '\')">重做本题</button>' : '') +
        '<span class="right"></span>' +
        '<button class="btn btn-primary" onclick="nextV(' + idx + ',' + m.variants.length + ')">' +
          (idx < m.variants.length - 1 ? '下一题' : '完成训练') + '</button>' +
      '</div>' +

      '<div class="card mt16"><div class="card-hd"><h2>本组训练</h2>' +
        '<span class="sub">' + m.variants.length + ' 道</span></div>' +
        '<div class="card-bd" style="padding-top:6px">' +
          m.variants.map(function (v, i) {
            var k2 = m.id + ':' + i, ok2 = !!S.checked[k2], jd = ok2 ? judge(v, S.picks && S.picks[k2]) : null;
            var st = ok2 ? (jd ? '<span class="tag tag-green">已答对</span>' : '<span class="tag tag-red">答错</span>')
                         : (i === idx ? '<span class="tag tag-blue">当前题</span>' : '<span class="tag tag-line">未做</span>');
            return '<div class="vrow" style="cursor:pointer" onclick="jumpV(' + i + ')">' +
              '<div class="idx">' + (i + 1) + '</div>' +
              '<div class="stem">' + esc(v.stem) + '</div>' +
              '<span class="right"></span>' + st + '</div>';
          }).join('') +
        '</div></div>' +

      '</div>';

    return shell('/mistakes', '<span>错题本</span> / <b>变式训练</b>', page);
  }

  function judge(v, chosen) {
    if (chosen == null) return false;
    if (v.type === 'choice') return chosen === v.answer;
    const actual = norm(chosen), expected = norm(v.answer);
    if (actual === expected) return true;
    if (!/^-?\d+$/.test(expected) || actual.length > 100) return false;
    const fraction = /^([+-]?\d+)\/([+-]?\d+)$/.exec(actual);
    if (fraction) return BigInt(fraction[2]) !== 0n && BigInt(fraction[1]) === BigInt(expected) * BigInt(fraction[2]);
    return /^[+-]?\d+(?:\.0+)?$/.test(actual) && BigInt(actual.split('.')[0]) === BigInt(expected);
  }
  function norm(s) {
    return String(s ?? '').normalize('NFKC').trim().replace(/−/g, '-')
      .replace(/\s*([<>/=])\s*/g, '$1')
      .replace(/^(-?\d+)([<>])([a-z])$/, (_, n, sign, variable) => variable + (sign === '<' ? '>' : '<') + n);
  }

  window.pick = function (key, i) {
    S.picks = S.picks || {};
    S.picks[key] = i;
    S.checked[key] = true;
    var m = findM(key.split(':')[0]), v = m.variants[+key.split(':')[1]];
    var kp = m.kp;
    if (judge(v, i)) S.streak[kp] = (S.streak[kp] || 0) + 1;
    else S.streak[kp] = 0;
    rerender();
  };
  window.submitFill = function (key) {
    var el = document.getElementById('fillIn');
    if (!el) return;
    S.picks = S.picks || {};
    S.picks[key] = el.value;
    S.checked[key] = true;
    var m = findM(key.split(':')[0]), v = m.variants[+key.split(':')[1]];
    if (judge(v, el.value)) S.streak[m.kp] = (S.streak[m.kp] || 0) + 1;
    else S.streak[m.kp] = 0;
    rerender();
  };
  window.retry = function (key) { delete S.checked[key]; delete S.picks[key]; rerender(); };
  window.prevV = function (i) { S.train.idx = Math.max(0, i - 1); rerender(); };
  window.jumpV = function (i) { S.train.idx = i; rerender(); };
  window.nextV = function (i, n) {
    if (i < n - 1) { S.train.idx = i + 1; rerender(); }
    else { toast('本组变式题已完成，掌握度已按知识点更新'); go('/mistakes'); }
  };

  /* ============ 掌握度 ============ */
  var graphData, graphSignature, graphError = '', graphPending, graphRefreshQueued;
  var mapRoutePattern = /^\/(?:teacher\/)?mastery(?:\/(chapters|domain\/[^/]+|(-?\d+)(?:\/(KP-[\d.]+))?))?$/;
  function graphScreen() {
    return /^#\/(?:teacher\/)?mastery(?:\/|$)|^#\/exams\/kp\//.test(location.hash);
  }
  async function syncGraph() {
    if (!graphScreen() || !accountState || graphPending) return;
    graphPending = true;
    try {
      var response = await fetch('/api/knowledge-map', {cache: 'no-store'});
      var data = await response.json();
      if (!response.ok) throw Error(data.error || '无法同步知识导图，正在重连…');
      var signature = JSON.stringify(data);
      if (signature === graphSignature && !graphError) return;
      graphSignature = signature;
      graphData = data;
      graphError = '';
    } catch (e) {
      var message = e.message || '无法同步知识导图，正在重连…';
      if (graphError === message) return;
      graphError = message;
    } finally {
      graphPending = false;
      if (graphRefreshQueued) {
        graphRefreshQueued = false;
        syncGraph();
      }
    }
    if (graphScreen()) render();
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncGraph(); });
  window.addEventListener('hashchange', syncGraph);
  function graphBase() { return S.role === 'teacher' ? '/teacher/mastery' : '/mastery'; }
  function mapPointPath(point) { return '#' + graphBase() + '/' + (point.chapter - 1) + '/' + point.code; }
  function graphReadyPage() {
    return shell(graphBase(), '知识导图', '<p role="status">' + esc(graphError || '正在读取知识导图…') + '</p>');
  }
  function editGraph(action, chapterId, point) {
    var snapshot = graphData;
    var chapter = snapshot.chapters.find(function (c) { return c.id === Number(chapterId); });
    var dialog = document.createElement('dialog');
    dialog.className = 'classroom-history';
    var deleting = action === 'deletePoint', restoring = action === 'restorePoint';
    var titles = {addChapter:'新增章节', renameChapter:'修改章节名称', addPoint:'新增知识点', editPoint:'编辑知识点',
      deletePoint:'删除知识点', restorePoint:'恢复知识点'};
    var fields = '<label>名称<input name="name" maxlength="60" required></label>' +
      (action === 'addPoint' ? '<label>知识点编码<input name="code" placeholder="KP-1.1.10" required></label>' : '') +
      (action === 'editPoint' ? '<label>所属章节<select name="chapter">' + snapshot.chapters.map(function (c) {
        return '<option value="' + c.id + '"' + (point.chapter === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>';
      }).join('') + '</select></label>' : '');
    if (deleting || restoring) {
      if (!point || !chapter) return;
      fields = '<p><b>' + esc(point.name) + '</b>（' + esc(point.code) + '）</p><p>' +
        esc(snapshot.className) + ' · ' + esc(chapter.name) + '</p><p class="note">' +
        (deleting ? '删除后，本班师生的导图将不再显示该知识点。真题、作答记录和其他班级不受影响。可在本章节的“已删除知识点”中恢复。' :
          '恢复后，本班师生可在该章节重新查看此知识点。') + '</p>';
    }
    dialog.innerHTML = '<form class="graph-editor"><h2>' + titles[action] + '</h2>' + fields +
      '<p role="status"></p><div><button type="button" class="btn btn-ghost">取消</button> ' +
      '<button type="submit" class="btn ' + (deleting ? 'btn-danger' : 'btn-primary') + '">' +
      (deleting ? '确认删除' : restoring ? '确认恢复' : '保存') + '</button></div></form>';
    dialog.setAttribute('aria-label', titles[action]);
    document.body.appendChild(dialog);
    var form = dialog.querySelector('form');
    if (form.elements.name) form.elements.name.value = point ? point.name : action === 'renameChapter' ? chapter.name : '';
    var cancel = form.querySelector('[type=button]');
    cancel.onclick = function () { dialog.close(); };
    dialog.oncancel = function (event) { if (cancel.disabled) event.preventDefault(); };
    dialog.onclose = function () { dialog.remove(); };
    form.onsubmit = async function (event) {
      event.preventDefault();
      var button = form.querySelector('[type=submit]');
      if (button.disabled) return;
      button.disabled = cancel.disabled = true;
      var packet = {action:action, revision:snapshot.revision, code:point ? point.code : form.elements.code && form.elements.code.value};
      if (!deleting && !restoring) {
        packet.name = form.elements.name.value;
        packet.chapter = form.elements.chapter ? Number(form.elements.chapter.value) : chapter && chapter.id;
      }
      try {
        var response = await fetch('/api/knowledge-map', {method:'POST', headers:{'Content-Type':'application/json','X-Math-Request':'1'}, body:JSON.stringify(packet)});
        var result = await response.json();
        if (!response.ok) throw Error(result.error);
        dialog.close();
        if (deleting || restoring) {
          location.replace(deleting ? '#' + graphBase() + '/' + (point.chapter - 1) : mapPointPath(point));
          toast(deleting ? '已从本班导图删除知识点' : '知识点已恢复');
        }
        if (graphPending) graphRefreshQueued = true;
        else await syncGraph();
      } catch (e) {
        form.querySelector('[role=status]').textContent = e.message || '保存失败，请重试。';
        button.disabled = cancel.disabled = false;
        syncGraph();
      }
    };
    dialog.showModal();
  }
  function viewMastery() {
    var branches = '', paths = '';
    if (!graphData || graphError) return graphReadyPage();
    var base = graphBase(), teacher = S.role === 'teacher';
    graphData.chapters.forEach(function (chapter, position) {
      var branch = chapter.id - 1;
      var angle = Math.PI * 2 * position / graphData.chapters.length - Math.PI / 2;
      var dx = Math.cos(angle), dy = Math.sin(angle);
      var x = 50 + 36 * dx, y = 50 + 36 * dy;
      paths += '<path pathLength="1" d="M50 50 Q' + (50 + 18 * dx - 4 * dy) + ' ' +
        (50 + 18 * dy + 4 * dx) + ' ' + x + ' ' + y + '"/>';
      branches += '<a class="mind-node chapter" data-branch="' + branch + '" style="left:' + x +
        '%;top:' + y + '%;--dx:' + (-dx * 16) + 'px;--dy:' + (-dy * 16) +
        'px;--delay:' + position * 14 + 'ms" href="#' + base + '/' + branch + '">' + esc(chapter.name) + '</a>';
    });
    var scope = graphData.className ? esc(graphData.className) + ' · 班级知识导图' : '公共知识导图';
    var page = '<div class="page-hd"><div><h1>' + (teacher ? '知识导图' : '掌握度') + '</h1><p>' +
      scope + '</p>' +
      (teacher && graphData.className && !graphData.classPractice ? '<p>班级作答统计暂不可用。</p>' : '') +
      '</div><div class="acts">' +
      (teacher ? (graphData.canEditGraph ? '<button class="btn btn-primary" data-map-action="addChapter">新增章节</button>' :
        (accountState.enabled ? '<a class="btn btn-primary" href="#/teacher">去创建班级</a>' : '')) :
      '<a class="btn btn-ghost" href="#/report">看学情报告</a><a class="btn btn-primary" href="#/review">去今日复习</a>') + '</div></div>' +
      '<section class="mind-panel" aria-label="初中数学知识导图"><div class="mind-overview"><div class="mind-map">' +
      '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="mind-orbit" cx="50" cy="50" r="36"/>' +
      '<circle class="mind-orbit inner" cx="50" cy="50" r="23"/>' + paths + '</svg>' + branches +
      '<a class="mind-node subject" href="#' + base + '/chapters"><b>初中数学</b><small></small></a></div></div>' +
      '<aside class="mind-aside" inert><div class="mind-sheet"></div></aside></section>';
    return shell(base, teacher ? '知识导图' : '掌握度', page);
  }

  function updateMindMap(panel, stage, chapterStage, pointCode) {
    var expanded = stage !== undefined;
    var chapter = graphData.chapters.find(function (c) { return String(c.id - 1) === chapterStage; });
    var editable = S.role === 'teacher' && graphData.canEditGraph;
    var base = '#' + graphBase();
    var root = panel.querySelector('.subject');
    root.href = base + (expanded ? '' : '/chapters');
    root.setAttribute('aria-expanded', String(expanded));
    root.querySelector('small').textContent = expanded ? '收起章节 −' : '展开章节 +';
    panel.classList.toggle('expanded', expanded);
    panel.classList.toggle('has-chapter', Boolean(chapter));
    panel.querySelectorAll('[data-branch]').forEach(function (node) {
      var selected = node.dataset.branch === chapterStage;
      node.href = base + '/' + (selected ? 'chapters' : node.dataset.branch);
      node.setAttribute('aria-expanded', String(selected));
      node.inert = !expanded;
    });
    panel.querySelector('.mind-aside').inert = !chapter;
    if (!chapter || panel.dataset.stage === stage) return;
    var focusSkills = pointCode && panel.contains(document.activeElement) && document.activeElement.matches('.mind-leaf');
    panel.dataset.stage = stage;
    panel.dataset.chapter = chapter.id;
    var points = graphData.points.filter(function (point) { return point.chapter === chapter.id; });
    var deleted = editable ? (graphData.deletedPoints || []).filter(function (point) { return point.chapter === chapter.id; }) : [];
    var activePoint = points.find(function (point) { return point.code === pointCode; });
    panel.querySelector('.mind-sheet').innerHTML = '<div class="mind-sheet-hd"><h2>' + esc(chapter.name) +
      '</h2><span>' + points.length + ' 个知识点</span></div>' +
      (editable ? '<div class="graph-tools"><button class="btn btn-ghost btn-sm" data-map-action="renameChapter">章节改名</button> <button class="btn btn-ghost btn-sm" data-map-action="addPoint">新增知识点</button></div>' : '') +
      (deleted.length ? '<details class="graph-deleted"><summary>已删除知识点（' + deleted.length + '）</summary>' +
        deleted.map(function (p) {
          return '<div class="row mt8"><span>' + esc(p.name) + ' · ' + esc(p.code) + '</span>' +
            '<button class="btn btn-ghost btn-sm" data-map-action="restorePoint" data-code="' + esc(p.code) + '">恢复</button></div>';
        }).join('') + '</details>' : '') +
      mindPointList(points, activePoint, base + '/' + chapterStage) +
      (activePoint ? mindSkillList(activePoint, editable) : '');
    if (focusSkills) panel.querySelector('.mind-skills')?.focus();
  }

  function mindPointList(points, activePoint, themePath) {
    if (!points.length) return '<p class="note">此主题暂无知识点。</p>';
    var frequency = ExamBankPage.pointFrequency();
    var legend = graphData.classPractice
      ? '<div class="mind-scale">' +
        ['未记录', '全部答对', '做错率低于 50%', '做错率至少 50%'].map(function (label, i) {
          return '<span><i data-class-heat="' + i + '"></i>' + label + '</span>';
        }).join('') + '</div>'
      : frequency.total ? '<p>' + esc(frequency.years) + ' 年浙江中考 · 共 ' + frequency.total +
        ' 题</p><div class="mind-scale">' +
      ['0 题', '1–2 题', '3–4 题', '5 题及以上'].map(function (label, i) {
        return '<span><i data-heat="' + i + '"></i>' + label + '</span>';
      }).join('') + '</div>' : '题库暂无真题';
    return '<div class="mind-frequency">' + legend + '</div><div class="mind-leaves">' + points.map(function (point, i) {
      var count = frequency.count(point.code);
      var heat = count === 0 ? 0 : count <= 2 ? 1 : count <= 4 ? 2 : 3;
      var title = frequency.total ? '考查频率 ' + count + ' / ' + frequency.total + '（' +
        (100 * count / frequency.total).toFixed(1) + '%）' : '题库暂无真题';
      var counts = ExamBankPage.classCounts('points', point.code);
      if (counts) title += ' · ' + ExamBankPage.classCountsText(counts);
      var active = point === activePoint;
      return '<a class="mind-leaf" data-code="' + esc(point.code) +
        (counts ? '" data-class-heat="' + counts.heat : '" data-heat="' + heat) +
        '" aria-expanded="' + active + '" title="' + esc(title) + '" style="--delay:' + Math.min(i * 22, 160) +
        'ms" href="' + (active ? themePath : esc(mapPointPath(point))) + '"><span>' + esc(point.name) +
        '</span><small>' + count + ' 题</small>' +
        (counts ? '<small class="mind-result" aria-label="' + ExamBankPage.classCountsText(counts) + '">对 ' +
          counts.right + ' · 错 ' + counts.wrong + '</small>' : '') + '</a>';
    }).join('') + '</div>';
  }

  function mindSkillList(point, editable) {
    var skills = ExamBankPage.skillsForPoint(point.code);
    var pointCounts = ExamBankPage.classCounts('points', point.code);
    var rows = skills.map(function (entry) {
      var counts = ExamBankPage.classCounts('skills', JSON.stringify([point.code, entry[0]]));
      return '<li><a href="' + esc(ExamBankPage.pointPath(point.code, entry[0])) + '"' +
        (counts ? ' data-class-heat="' + counts.heat + '"' : '') + '><span>' + esc(entry[0]) +
        (counts ? '<small class="mind-skill-result">' + ExamBankPage.classCountsText(counts) + '</small>' : '') +
        '</span><small>' + entry[1] + ' 题</small></a></li>';
    }).join('');
    return '<section class="mind-skills" aria-label="具体考法" tabindex="-1"><div class="mind-sheet-hd"><h3>' +
      esc(point.name) + '的具体考法</h3></div>' +
      (pointCounts ? '<p class="class-practice-badge" data-class-heat="' + pointCounts.heat + '">' +
        ExamBankPage.classCountsText(pointCounts) + '</p>' : '') +
      (rows ? '<ul>' + rows + '</ul>' : '<p class="note">题库尚未标注此知识点的具体考法。</p>') +
      '<div class="mind-skill-actions"><a class="btn btn-ghost btn-sm" href="' + esc(ExamBankPage.pointPath(point.code)) +
      '">查看全部例题</a>' + (editable ? ' <button class="btn btn-ghost btn-sm" data-map-action="editPoint" data-code="' +
      esc(point.code) + '">编辑知识点</button> <button class="btn btn-danger btn-sm" data-map-action="deletePoint" data-code="' +
      esc(point.code) + '">删除知识点</button>' : '') + '</div></section>';
  }

  /* ============ 学情报告 ============ */
  function lineChart(data) {
    var w = 560, h = 190, pad = { l: 36, r: 14, t: 14, b: 26 };
    var min = 40, max = 80;
    var iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
    function X(i) { return pad.l + iw * i / (data.length - 1); }
    function Y(v) { return pad.t + ih * (1 - (v - min) / (max - min)); }

    var grid = '';
    [40, 50, 60, 70, 80].forEach(function (v) {
      grid += '<line x1="' + pad.l + '" y1="' + Y(v) + '" x2="' + (w - pad.r) + '" y2="' + Y(v) +
        '" stroke="#EDF1F8" stroke-width="1"/>' +
        '<text x="' + (pad.l - 8) + '" y="' + (Y(v) + 4) + '" text-anchor="end" font-size="10" fill="#7C889E">' + v + '</text>';
    });
    var pts = data.map(function (d, i) { return X(i) + ',' + Y(d.v); }).join(' ');
    var area = pad.l + ',' + Y(min) + ' ' + pts + ' ' + X(data.length - 1) + ',' + Y(min);
    var dotsSvg = data.map(function (d, i) {
      return '<circle cx="' + X(i) + '" cy="' + Y(d.v) + '" r="3" fill="#2F5BE0"/>';
    }).join('');
    var labels = data.map(function (d, i) {
      return '<text x="' + X(i) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="10" fill="#7C889E">' +
        d.w.replace('第', '').replace('周', '') + '</text>';
    }).join('');

    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto">' +
      grid +
      '<polygon points="' + area + '" fill="rgba(47,91,224,.10)"/>' +
      '<polyline points="' + pts + '" fill="none" stroke="#2F5BE0" stroke-width="2.2" stroke-linejoin="round"/>' +
      dotsSvg + labels + '</svg>';
  }

  function viewReport() {
    var max = D.report.weak[0].hits;
    var rank = D.report.weak.map(function (w, i) {
      return '<div class="rankrow">' +
        '<div class="n">' + (i + 1) + '</div>' +
        '<div><div class="nm">' + esc(D.kpName(w.code)) +
          '<small>' + esc(w.code) + '</small></div>' +
          '<div class="bar-track mt8"><div class="bar-fill" style="width:' + pct(w.hits, max) +
            '%;background:' + (i < 2 ? 'var(--orange)' : 'var(--blue)') + '"></div></div></div>' +
        '<div class="note">错 ' + w.hits + ' 次 · ' + w.rate + '%</div>' +
        '<div class="cnt note" style="text-align:right">' + w.hits + '</div>' +
      '</div>';
    }).join('');

    var tot = [0, 0, 0];
    D.knowledge.forEach(function (k) { tot[k.state]++; });

    var page = '<div class="page-hd"><div><h1>学情报告</h1>' +
      '<p>统计周期：近 8 周 · 数据来自 6 道错题与 12 道变式题作答</p></div>' +
      '<div class="acts"><button class="btn btn-ghost" onclick="toast(\'原型：实际会生成 PDF 报告并支持分享给家长\')">导出报告</button>' +
      '<button class="btn btn-primary" onclick="go(\'/print\')">打印错题本</button></div></div>' +

      '<div class="split">' +
        '<div class="card"><div class="card-hd"><h2>薄弱知识点排行</h2></div>' +
          '<div class="card-bd"><div class="rank">' + rank + '</div></div></div>' +

        '<div>' +
          '<div class="card"><div class="card-hd"><h2>正确率趋势</h2><span class="sub">按周</span></div>' +
            '<div class="card-bd">' + lineChart(D.report.weekly) +
            '<div class="row mt8"><span class="note">8 周内正确率由 <b>52%</b> 提升到 <b>73%</b></span></div>' +
          '</div></div>' +
          '<div class="card mt16"><div class="card-hd"><h2>掌握度分布</h2></div><div class="card-bd">' +
            '<div class="stack" style="height:12px">' +
              '<i style="width:' + pct(tot[2], 59) + '%;background:var(--teal)"></i>' +
              '<i style="width:' + pct(tot[1], 59) + '%;background:var(--blue);opacity:.65"></i>' +
              '<i style="width:' + pct(tot[0], 59) + '%;background:var(--orange)"></i>' +
            '</div>' +
            '<div class="row mt12 note"><span>已掌握 <b>' + tot[2] + '</b></span>' +
              '<span>复习中 <b>' + tot[1] + '</b></span><span>未掌握 <b>' + tot[0] + '</b></span></div>' +
            '<div class="divider"></div>' +
            '<p class="note">最该补的三块：<b>二次函数最值</b>、<b>圆的基本性质</b>、<b>分式方程增根</b>。</p>' +
          '</div></div>' +
        '</div>' +
      '</div>';

    return shell('/report', '学情报告', page);
  }

  /* ============ 今日复习 ============ */
  function reviewQueue() {
    return [
      { code: 'KP-1.3.07', due: '今天', why: '遗忘曲线到期 · 未掌握', star: 3, mid: 'm3' },
      { code: 'KP-1.2.06', due: '今天', why: '上次做错 · 未掌握', star: 3, mid: 'm2' },
      { code: 'KP-2.2.05', due: '今天', why: '连续对 1 次，差 1 次', star: 3, mid: 'm4' },
      { code: 'KP-1.2.04', due: '今天', why: '连续对 1 次，差 1 次', star: 3, mid: 'm1' },
      { code: 'KP-2.1.10', due: '明天', why: '已掌握 · 长间隔复检', star: 3, mid: 'm5' }
    ].filter(function (q) { return findM(q.mid); });
  }

  function viewReview() {
    if (accountState.enabled) {
      return shell('/review', '今日复习',
        '<div class="page-hd"><h1>今日复习</h1></div><div id="liveReview"></div>');
    }
    var queue = reviewQueue();
    var rows = queue.map(function (q) {
      return '<div class="mitem" style="grid-template-columns:minmax(0,1fr) 210px 120px" onclick="go(\'/train/' + q.mid + '\')">' +
        '<div><h3>' + esc(D.kpName(q.code)) + '</h3>' +
          '<div class="meta"><span class="tag tag-line">' + esc(q.code) + '</span>' +
          '<span class="tag tag-orange tag-dot">' + esc(q.why) + '</span>' + dots(q.star) + '</div></div>' +
        '<div class="note">' + esc(q.due) + '到期 · 2 道变式题</div>' +
        '<div style="display:flex;justify-content:flex-end"><span class="btn btn-primary btn-sm">开始</span></div>' +
      '</div>';
    }).join('');

    var page = '<div class="page-hd"><h1>今日复习</h1>' +
      (queue.length ? '<div class="acts"><button class="btn btn-primary" onclick="go(\'/train/' + queue[0].mid +
        '\')">开始复习（' + queue.length + '）</button></div>' : '') + '</div>' +
      '<div class="grid g3" style="margin-bottom:16px">' +
        '<div class="stat"><div class="lb">今日待复习</div><div class="nm">' + queue.length + '<small>个知识点</small></div></div>' +
        '<div class="stat"><div class="lb">预计用时</div><div class="nm">' + Math.round(queue.length * 2.4) + '<small>分钟</small></div></div>' +
        '<div class="stat"><div class="lb">本周已完成</div><div class="nm">18<small>次</small></div></div>' +
      '</div>' +
      '<div class="mlist">' + (rows || '<div class="empty">暂无待复习错题</div>') + '</div>';
    return shell('/review', '今日复习', page);
  }

  /* ============ 打印 / 导出 ============ */
  function viewPrint() {
    var sel = D.mistakes.filter(function (m) { return S.selected[m.id]; });
    var n = sel.length;
    var list = n ? sel.map(function (m) {
      return '<div class="vrow"><div class="stem">' + esc(m.title) + '</div>' +
        (m.kp ? '<span class="right"></span><span class="tag tag-line">' + esc(D.kpName(m.kp)) + '</span>' : '') + '</div>';
    }).join('') : '<div class="empty"><span class="em-ic">🖨️</span>还没有选择错题' +
      '<div class="mt12"><button class="btn btn-ghost btn-sm" onclick="selectAll()">选择全部错题</button></div></div>';

    var page = '<div class="page-hd"><h1>打印 / 导出</h1>' +
      '<div class="acts"><button class="btn btn-ghost" onclick="go(\'/mistakes\')">去选错题</button></div></div>' +

      '<div class="split">' +
        '<div class="card"><div class="card-hd"><h2>已选错题（' + n + '）</h2>' +
          '<div class="acts"><button class="btn btn-ghost btn-sm" onclick="selectAll()">全选 / 取消</button></div></div>' +
          '<div class="card-bd" style="padding-top:6px">' + list + '</div></div>' +

        '<div class="card"><div class="card-hd"><h2>版式设置</h2></div><div class="card-bd">' +
          '<label class="optrow"><input type="checkbox"' + (S.printOpts.analysis ? ' checked' : '') +
            ' onchange="setPrintOption(\'analysis\', this.checked)"> 附答案、原作答与解析</label>' +
          '<label class="optrow"><input type="checkbox"' + (S.printOpts.variant ? ' checked' : '') +
            ' onchange="setPrintOption(\'variant\', this.checked)"> 包含变式练习</label>' +
          '<button class="btn btn-primary mt16" style="width:100%;justify-content:center"' +
            (n ? '' : ' disabled') + ' onclick="genPdf()">生成并打开打印页</button>' +
        '</div></div>' +
      '</div>';

    return shell('/print', '打印 / 导出', page);
  }

  window.setPrintOption = function (key, checked) { S.printOpts[key] = checked; };

  window.genPdf = async function () {
    var sel = D.mistakes.filter(function (m) { return S.selected[m.id]; });
    if (!sel.length) { toast('请先选择错题'); return; }
    var popup = window.open('', '_blank');
    if (!popup) { toast('浏览器拦截了新窗口，请允许弹出窗口后重试'); return; }
    try {
      if (await MistakePrint.render(popup, sel, Object.assign({}, S.printOpts), esc, D.kpName)) toast('已生成打印页');
    } catch (error) {
      if (!popup.closed) popup.document.getElementById('print-status').textContent = '生成失败，请关闭此页后重试。';
      toast('打印页生成失败，请重试');
      console.error(error);
    }
  };

  /* ============ 我的与会员 ============ */
  function viewAccount() {
    var q = D.quota, used = q.used, total = q.total, rate = pct(used, total);
    var dash = 2 * Math.PI * 44;

    var identity = accountState.enabled
      ? (accountState.mode === 'cloud' ? '用户 ID ' : '本机测试账号 · 用户 ID ') + '<code data-account-id>' + esc(accountState.userId) + '</code>'
      : esc(D.user.name) + ' · 学生预览';
    var page = '<div class="page-hd account-heading"><div><h1>账号</h1><p>' + identity + '</p></div><div class="acts">' +
      (accountState.enabled ? '' : '<button class="btn btn-ghost" onclick="go(\'/role\')">切换身份</button>') +
      accountSecurityButton() +
      '<button class="btn btn-ghost" onclick="logout()">退出登录</button></div></div>' +
      '<h2 class="membership-heading">会员权益' + (accountState.enabled ? '（示例）' : '') + '</h2>' +

      '<div class="split">' +
        '<div class="card"><div class="card-hd"><h2>本月录题额度</h2>' +
          '<span class="sub">免费版每月 30 道，1 号重置</span></div>' +
          '<div class="card-bd"><div class="ring-wrap">' +
            '<div class="ring"><svg width="104" height="104">' +
              '<circle cx="52" cy="52" r="44" fill="none" stroke="#ECEFF5" stroke-width="10"/>' +
              '<circle cx="52" cy="52" r="44" fill="none" stroke="' + (rate > 80 ? '#EE6C1C' : '#2F5BE0') +
                '" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + dash +
                '" stroke-dashoffset="' + (dash * (1 - rate / 100)) + '"/>' +
            '</svg><div class="rt"><b>' + (total - used) + '</b><span>剩余 / ' + total + '</span></div></div>' +
            '<div><div class="note">已用 <b>' + used + '</b> 道，剩余 <b>' + (total - used) + '</b> 道</div>' +
            '<div class="row mt12"><button class="btn btn-primary btn-sm" onclick="toast(\'原型：跳转支付，暂不接真实订单\')">升级会员</button>' +
              '<button class="btn btn-ghost btn-sm" onclick="go(\'/print\')">导出本月错题</button></div></div>' +
          '</div></div></div>' +

        '<div class="card"><div class="card-hd"><h2>我的权益</h2></div><div class="card-bd">' +
          '<dl class="kv">' +
            '<dt>当前套餐</dt><dd><span class="tag tag-line">' + esc(q.plan) + '</span></dd>' +
            '<dt>变式题</dt><dd>每道错题 1 道（会员 3 道）</dd>' +
            '<dt>掌握度</dt><dd>最近 30 天（会员全周期）</dd>' +
            '<dt>学情报告</dt><dd>基础版（会员完整版 + 可分享）</dd>' +
            '<dt>打印导出</dt><dd>可导出，按本计费（会员含 2 本/月）</dd>' +
          '</dl>' +
        '</div></div>' +
      '</div>' +

      '<div class="card mt16"><div class="card-hd"><h2>升级方案（示例）</h2></div>' +
        '<div class="card-bd"><div class="grid g3">' +
          '<div class="plan"><h3>免费版</h3><div class="price">¥0<small>/月</small></div>' +
            '<ul><li>每月 30 道录题</li><li>每错题 1 道变式题</li><li>30 天掌握度</li></ul></div>' +
          '<div class="plan hot"><span class="hot-tag">推荐</span><h3>月卡</h3>' +
            '<div class="price">¥15<small>/月</small></div>' +
            '<ul><li>录题不限</li><li>每错题 3 道变式题</li><li>全周期掌握度</li><li>完整学情报告</li></ul></div>' +
          '<div class="plan"><h3>年卡</h3><div class="price">¥98<small>/年</small></div>' +
            '<ul><li>月卡全部权益</li><li>含 2 本/月打印</li><li>中考专题包</li></ul></div>' +
        '</div></div></div>';

    return shell('/account', '账号', page);
  }

  /* ============ 教师端示例班级 ============ */
  var ASSOCIATION = {
    linked: { label: '已关联', tone: 'green' },
    pending: { label: '待确认', tone: 'orange' },
    unlinked: { label: '未关联', tone: 'neutral' }
  };

  function teacherLearning(student) {
    return student.association === 'linked' && student.learningConsent ? student.learning : null;
  }

  function teacherSummary() {
    var summary = { linked: 0, pending: 0, unlinked: 0, authorized: 0, withRecords: 0, mistakes: 0 };
    var pointCounts = new Map();
    D.klass.list.forEach(function (student) {
      summary[student.association]++;
      if (student.association === 'linked' && student.learningConsent) summary.authorized++;
      var learning = teacherLearning(student);
      if (!learning) return;
      summary.withRecords++;
      summary.mistakes += learning.mistakes;
      learning.weakPoints.forEach(function (code) {
        pointCounts.set(code, (pointCounts.get(code) || 0) + 1);
      });
    });
    summary.weakPoints = Array.from(pointCounts).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5);
    return summary;
  }

  function teacherStat(label, value, unit) {
    return '<div class="stat"><div class="lb">' + esc(label) + '</div><div class="nm">' +
      esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div></div>';
  }

  function associationTag(status) {
    var state = ASSOCIATION[status];
    return '<span class="tag tag-dot teacher-tag-' + state.tone + '">' + state.label + '</span>';
  }

  function consentTag(student) {
    if (student.association !== 'linked') return '<span class="note" aria-label="尚未关联">—</span>';
    return student.learningConsent
      ? '<span class="tag teacher-tag-blue">已授权</span>'
      : '<span class="tag teacher-tag-neutral">未授权</span>';
  }

  function viewTeacher() {
    var summary = teacherSummary();
    var points = summary.weakPoints.map(function (point) {
      return '<li><div class="teacher-point"><span>' + esc(D.kpName(point[0])) + '</span>' +
        '<strong>' + point[1] + ' 人</strong></div>' +
        '<meter min="0" max="' + summary.withRecords + '" value="' + point[1] +
        '" aria-label="' + esc(D.kpName(point[0])) + '"></meter></li>';
    }).join('');
    var progress = Object.keys(ASSOCIATION).map(function (status) {
      return '<li>' + associationTag(status) + '<strong>' + summary[status] + ' 人</strong></li>';
    }).join('');

    var page = '<div class="teacher-hero"><div><h1>班级看板</h1><p>' + esc(D.klass.name) + ' · 初中数学</p></div>' +
      '<div class="teacher-actions"><a class="btn btn-ghost" href="#/teacher/report">报告预览</a>' +
      '<a class="btn btn-primary" href="#/teacher/students">查看学生名册</a></div></div>' +
      '<div class="grid g4 teacher-metrics mt16">' +
        teacherStat('名册学生', D.klass.list.length, '人') +
        teacherStat('已关联学生', summary.linked, '人') +
        teacherStat('已授权学情', summary.authorized, '人') +
        teacherStat('近 7 天错题', summary.withRecords ? summary.mistakes : '—', summary.withRecords ? '道' : '') +
      '</div>' +
      '<div class="teacher-overview mt16">' +
        '<section class="card"><div class="card-hd"><div><h2>班级薄弱知识点</h2>' +
          '<p class="sub">近 7 天 · 有记录的已授权学生 ' + summary.withRecords + ' 人</p></div></div>' +
          (points ? '<ul class="teacher-points card-bd">' + points + '</ul>' :
            '<p class="empty">暂无可汇总的学情记录</p>') + '</section>' +
        '<section class="card"><div class="card-hd"><h2>师生关联进度</h2></div>' +
          '<div class="card-bd"><ul class="teacher-progress">' + progress + '</ul></div></section>' +
      '</div>';
    return shell('/teacher', '教师工作台 / 班级看板', page);
  }

  function matchesTeacherRoster(name, status) {
    var filter = S.teacherRoster;
    return name.toLowerCase().includes(filter.name.trim().toLowerCase()) &&
      (filter.status === 'all' || status === filter.status);
  }

  function updateTeacherRoster() {
    var count = 0;
    document.querySelectorAll('#teacherRosterRows tr').forEach(function (row) {
      row.hidden = !matchesTeacherRoster(row.dataset.name, row.dataset.association);
      if (!row.hidden) count++;
    });
    document.getElementById('teacherRosterCount').textContent = '显示 ' + count + ' / ' + D.klass.list.length + ' 人';
    document.getElementById('teacherRosterEmpty').hidden = count !== 0;
  }

  function viewTeacherRoster() {
    var rows = D.klass.list.map(function (student) {
      var learning = teacherLearning(student);
      return '<tr data-name="' + esc(student.name) + '" data-association="' + student.association + '">' +
        '<th scope="row"><strong>' + esc(student.name) + '</strong></th>' +
        '<td>' + associationTag(student.association) + '</td><td>' + consentTag(student) + '</td>' +
        '<td class="num">' + (learning ? learning.mistakes : '—') + '</td>' +
        '<td>' + (learning ? esc(learning.active) : '—') + '</td>' +
        '<td><a class="btn btn-ghost btn-sm" href="#/teacher/student/' + esc(student.id) + '" aria-label="' +
          (learning ? '查看学情' : '查看详情') + ' · ' + esc(student.name) + '">' +
          (learning ? '查看学情' : '查看详情') + '</a></td></tr>';
    }).join('');
    var filters = Object.keys(ASSOCIATION).map(function (status) {
      return '<option value="' + status + '">' + ASSOCIATION[status].label + '</option>';
    }).join('');
    var page = '<div class="page-hd teacher-heading"><div><h1>学生名册</h1><p>' + esc(D.klass.name) +
      '</p></div><div class="acts"><a class="btn btn-ghost" href="#/teacher">返回班级看板</a></div></div>' +
      '<details class="card teacher-association"><summary>师生关联流程<span>账号模式可用</span></summary>' +
        '<ol><li>教师生成班级邀请。</li><li>学生在小程序确认关联。</li>' +
        '<li>学生可分享或撤回学习难点与错题摘要。</li></ol></details>' +
      '<section class="card mt16">' +
        '<div class="teacher-roster-controls">' +
          '<div class="teacher-field"><label for="teacherRosterName">搜索学生</label>' +
            '<input id="teacherRosterName" type="search" class="ipt" placeholder="输入姓名"></div>' +
          '<div class="teacher-field"><label for="teacherRosterStatus">关联状态</label>' +
            '<select id="teacherRosterStatus" class="sel"><option value="all">全部状态</option>' +
            filters + '</select></div>' +
          '<p id="teacherRosterCount" class="note" role="status"></p></div>' +
        '<div class="teacher-table" role="region" aria-label="学生名册表格" tabindex="0"><table class="tbl">' +
          '<thead><tr><th scope="col">学生</th><th scope="col">关联状态</th><th scope="col">学情授权</th>' +
          '<th scope="col">近 7 天错题</th><th scope="col">最近活跃</th><th scope="col">操作</th></tr></thead>' +
          '<tbody id="teacherRosterRows">' + rows + '</tbody></table></div>' +
        '<p id="teacherRosterEmpty" class="empty" hidden>未找到符合条件的学生</p></section>';
    return shell('/teacher/students', '教师工作台 / 学生名册', page);
  }

  function mountTeacherRoster() {
    var name = document.getElementById('teacherRosterName');
    var status = document.getElementById('teacherRosterStatus');
    name.value = S.teacherRoster.name;
    status.value = S.teacherRoster.status;
    name.addEventListener('input', function () {
      S.teacherRoster.name = name.value;
      updateTeacherRoster();
    });
    status.addEventListener('change', function () {
      S.teacherRoster.status = status.value;
      updateTeacherRoster();
    });
    updateTeacherRoster();
  }

  function viewTeacherStudent(id) {
    var student = D.klass.list.find(function (item) { return item.id === id; });
    var back = '<a class="btn btn-ghost" href="#/teacher/students">返回学生名册</a>';
    var crumb = '教师工作台 / 学生名册 / 学生详情';
    if (!student) return shell('/teacher/students', crumb,
      '<div class="card empty"><h1>未找到这名学生</h1><div class="mt16">' + back + '</div></div>');

    var page = '<div class="page-hd teacher-heading"><div><h1>' + esc(student.name) + '</h1>' +
      '<p>' + esc(D.klass.name) + '</p><div class="teacher-student-tags">' + associationTag(student.association) +
      (student.association === 'linked' ? consentTag(student) : '') +
      '</div></div><div class="acts">' + back + '</div></div>';
    var learning = teacherLearning(student);
    if (!learning) {
      var message = {
        linked: student.learningConsent ? '这名学生暂无学情记录。' : '学生授权后，教师可查看错题与薄弱知识点。',
        pending: '等待学生在小程序确认关联。',
        unlinked: '建立关联后，学生可以授权教师查看学情。'
      };
      return shell('/teacher/students', crumb, page +
        '<section class="card"><div class="card-hd"><h2>学情记录</h2></div>' +
        '<p class="empty">' + message[student.association] + '</p></section>');
    }
    var points = learning.weakPoints.map(function (code) {
      return '<li><strong>' + esc(D.kpName(code)) + '</strong><span class="note">' + esc(code) + '</span></li>';
    }).join('');
    return shell('/teacher/students', crumb, page +
      '<div class="grid g3 teacher-metrics">' + teacherStat('近 7 天错题', learning.mistakes, '道') +
      teacherStat('近 7 天薄弱知识点', learning.weakPoints.length, '个') + teacherStat('最近活跃', learning.active) + '</div>' +
      '<section class="card mt16"><div class="card-hd"><h2>薄弱知识点</h2></div>' +
      (points ? '<ul class="card-bd teacher-student-points">' + points + '</ul>' :
        '<p class="empty">近 7 天暂无薄弱知识点</p>') + '</section>');
  }

  /* ============ 身份选择 ============ */
  window.pickRole = function (r) {
    if (accountState.enabled || accountState.unavailable) return;
    S.role = r;
    S.auth = true;
    LS.set(K_ROLE, r);
    LS.set(K_AUTH, '1');
    go(homeOf(r));
  };

  window.logout = async function () {
    if (accountState.enabled) {
      try {
        await LocalAccount.logout();
        location.replace('#/login');
        location.reload();
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    S.role = null;
    S.auth = false;
    LS.del(K_ROLE);
    LS.del(K_AUTH);
    go('/login');
    toast('已清除本机记住的身份与登录态');
  };

  function accountSecurityButton() {
    return accountState.mode === 'cloud'
      ? '<button class="btn btn-secondary" onclick="openAccountSecurity()">账号安全</button>' : '';
  }
  window.openAccountSecurity = function () { LocalAccount.openSecurity(toast); };

  function viewRole() {
    if (accountState.enabled && S.role === 'student') return viewAccount();
    if (accountState.enabled) {
      return shell('/role', '账号设置', '<div class="page-hd"><div><h1>账号设置</h1><p>' +
        (accountState.mode === 'cloud' ? '云端账号' : accountState.mode === 'classroom-demo' ? '本机测试账号' : '本机微信联调') + ' · ' +
        (S.role === 'teacher' ? '教师' : '学生') + '</p></div></div>' +
        '<div class="card"><div class="card-bd"><p>用户 ID <code data-account-id>' + esc(accountState.userId) + '</code></p>' +
        '<div class="teacher-actions mt16">' + accountSecurityButton() + '<button class="btn btn-ghost" onclick="logout()">退出登录</button></div></div></div>');
    }
    var remembered = S.role
      ? '当前记住的身份：<b>' + (S.role === 'teacher' ? '老师' : '学生') + '</b>'
      : '本机还没有记住身份';
    return '<div class="role-wrap">' +
      '<div class="role-hd"><h1>选择你的身份</h1></div>' +
      '<div class="role-grid">' +
        '<div class="role-card" onclick="pickRole(\'student\')">' +
          '<div class="ic-big">🎒</div><h2>我是学生</h2>' +
          '<ul><li>已开通 · 九年级上 · 浙教版 2024</li>' +
            '<li>本月录题额度剩余 7 / 30 道</li>' +
            '<li>今日待复习 5 个知识点</li></ul>' +
          '<span class="go">进入学生工作台 →</span>' +
        '</div>' +
        '<div class="role-card t" onclick="pickRole(\'teacher\')">' +
          '<div class="ic-big">🏫</div><h2>教师工作台预览</h2>' +
          '<ul><li>' + esc(D.klass.name) + ' · ' + D.klass.list.length + ' 名示例学生</li>' +
            '<li>查看师生关联和学情授权状态</li></ul>' +
          '<span class="go">进入教师工作台 →</span>' +
        '</div>' +
      '</div>' +
      '<p class="role-note">' +
        '<span style="color:var(--ink-2)">' + remembered + '</span>' +
        (S.role ? '　·　<a href="javascript:void 0" onclick="logout()" style="color:var(--muted);text-decoration:underline">忘记我</a>' : '') +
      '</p>' +
      '</div>';
  }

  /* ============ 老师端：题目校验 ============ */
  window.setTr = function (i) { S.trIdx = i; rerender(); };

  function trQueue() {
    var all = [];
    sampleMistakes.forEach(function (m) {
      m.variants.forEach(function (v) {
        all.push({ m: m, v: v });
      });
    });
    return all;
  }

  function viewTeacherReview() {
    var q = trQueue();
    var idx = Math.min(S.trIdx || 0, q.length - 1);
    var cur = q[idx];

    var list = q.slice(0, 8).map(function (it, i) {
      return '<div class="qitem' + (i === idx ? ' on' : '') + '" onclick="setTr(' + i + ')">' +
        '<div class="idx">' + (i + 1) + '</div>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
            esc(it.v.stem) + '</div>' +
          '<div class="note" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
            esc(D.kpName(it.m.kp)) + ' · 来自「' + esc(it.m.title.slice(0, 14)) + '…」</div></div>' +
        '</div>';
    }).join('');

    var page = '<div class="page-hd"><h1>题目校验</h1>' +
      '<div class="acts"><button class="btn btn-ghost" onclick="toast(\'原型：实际会按知识点批量抽检\')">抽检 10 题</button></div></div>' +

      '<div class="qcheck">' +
        '<div class="card"><div class="card-hd"><h2>待校验队列</h2>' +
          '<span class="sub">共 ' + q.length + ' 题</span></div>' +
          '<div class="card-bd"><div class="qlist">' + list + '</div></div></div>' +

        '<div class="card"><div class="card-hd"><h2>题目详情</h2>' +
          '<span class="sub">AI 生成 · 待人工确认</span></div><div class="card-bd">' +
          '<div class="row" style="gap:6px;flex-wrap:wrap"><span class="tag tag-blue">' +
            esc(D.kpName(cur.m.kp)) + '</span><span class="tag tag-line">' +
            (cur.v.type === 'choice' ? '选择题' : '填空题') + '</span>' +
            '<span class="tag tag-line">难度 ' + cur.m.difficulty + '</span></div>' +
          '<div class="qstem">' + esc(cur.v.stem) + '</div>' +
          (cur.v.options ? '<div class="opts" style="margin-top:0">' + cur.v.options.map(function (o, i) {
            return '<div class="opt' + (i === cur.v.answer ? ' right' : '') + '"><span class="k">' +
              'ABCD'[i] + '</span><span>' + esc(o) + '</span></div>';
          }).join('') + '</div>' : '') +
          '<div class="verdict" style="background:var(--blue-lt);border:1px solid #C9D8FB;color:var(--ink);margin-top:14px">' +
            '<b>AI 给出的答案：</b>' +
            esc(cur.v.type === 'choice' ? cur.v.options[cur.v.answer] : cur.v.answer) +
            '<br><span style="display:block;margin-top:6px;color:var(--ink-2)">' + esc(cur.v.analysis) + '</span></div>' +
          '<div class="qreview-acts">' +
            '<button class="btn btn-primary" onclick="toast(\'已通过，将进入学生训练池\')">通过</button>' +
            '<button class="btn btn-ghost" onclick="toast(\'原型：可替换为团队题库中的同类题\')">替换题目</button>' +
            '<button class="btn btn-ghost" onclick="toast(\'已标记低质，将回流给模型优化\')">标记低质</button>' +
          '</div>' +
        '</div></div>' +
      '</div>';

    return shell('/teacher/review', '教师工作台 / 题目校验', page);
  }

  /* ============ 老师端：报告导出 ============ */
  function viewTeacherReport() {
    var summary = teacherSummary();
    var outline = [
      ['一、班级概况', D.klass.list.length + ' 人 · 已授权 ' + summary.authorized + ' 人'],
      ['二、班级薄弱知识点', '按涉及人数排序'],
      ['三、知识点掌握热力', '按主题展示掌握情况'],
      ['四、个人诊断摘要', '仅包含已授权学生'],
      ['五、教学建议', '按课标要求给出 3 条']
    ].map(function (o) {
      return '<div class="ol"><span>' + o[0] + '</span><span class="note">' + o[1] + '</span></div>';
    }).join('');

    var page = '<div class="page-hd"><h1>报告导出</h1></div>' +

      '<div class="split">' +
        '<div class="card"><div class="card-hd"><h2>报告内容</h2></div>' +
          '<div class="card-bd"><div class="outline"><div class="oh">班级报告 · ' + esc(D.klass.name) + '</div>' +
            outline + '</div>' +
            '<div class="optrow mt12"><span>包含学生个人明细</span><span class="right"></span>' +
              '<span class="switch on"></span></div>' +
            '<div class="optrow"><span>隐去学生姓名（打码）</span><span class="right"></span>' +
              '<span class="switch on"></span></div>' +
          '</div></div>' +

        '<div class="card"><div class="card-hd"><h2>导出设置</h2></div><div class="card-bd">' +
          '<dl class="kv">' +
            '<dt>统计周期</dt><dd><select class="sel" style="width:100%"><option>近 4 周</option>' +
              '<option>本学期</option><option>自定义</option></select></dd>' +
            '<dt>范围</dt><dd><select class="sel" style="width:100%"><option>已授权学生 ' + summary.authorized + ' 人</option>' +
              '<option>已授权且有薄弱项的学生</option></select></dd>' +
            '<dt>数据来源</dt><dd>示例班级学情</dd>' +
          '</dl>' +
          '<div class="divider"></div>' +
          '<div class="grid g2" style="gap:10px">' +
            '<div class="stat" style="padding:10px 12px"><div class="lb">预计页数</div>' +
              '<div class="nm" style="font-size:19px">7</div></div>' +
            '<div class="stat" style="padding:10px 12px"><div class="lb">生成耗时</div>' +
              '<div class="nm" style="font-size:19px">~5<small>秒</small></div></div>' +
          '</div>' +
          '<button class="btn btn-primary mt16" style="width:100%;justify-content:center"' +
            ' onclick="toast(\'原型：实际会生成 PDF 并进入下载列表\')">生成班级报告</button>' +
          '<p class="note mt12">最近导出：11-10 单元测验分析 · 11-03 家长会材料</p>' +
        '</div></div>' +
      '</div>';

    return shell('/teacher/report', '教师工作台 / 报告导出', page);
  }

  /* ============ 老师端：机构订阅 ============ */
  function viewTeacherSub() {
    var classes = [
      [D.klass.name, D.klass.list.length, '使用中', '本班'],
      ['九年级（5）班', 40, '使用中', '本班'],
      ['八年级（2）班', 38, '试用中 · 剩 12 天', '试用']
    ];
    var usedSeats = classes.reduce(function (total, item) { return total + item[1]; }, 0);
    var seats = classes.map(function (s) {
      var tag = s[3] === '试用'
        ? '<span class="tag tag-orange">' + s[2] + '</span>'
        : '<span class="tag tag-green">' + s[2] + '</span>';
      return '<div class="seat"><span class="dot"></span><span style="flex:1">' + s[0] + '</span>' +
        '<span class="note">' + s[1] + ' 人</span>' + tag + '</div>';
    }).join('');

    var page = '<div class="page-hd"><h1>机构订阅</h1>' +
      '<div class="acts"><button class="btn btn-primary" onclick="toast(\'原型：跳转续费，暂不接支付\')">续费</button></div></div>' +

      '<div class="grid g3" style="margin-bottom:16px">' +
        '<div class="stat"><div class="lb">当前套餐</div><div class="nm" style="font-size:19px">机构版 · 试用</div>' +
          '<div class="ft">到期 2026-11-28（剩 12 天）</div></div>' +
        '<div class="stat"><div class="lb">已用席位</div><div class="nm">' + usedSeats + '<small>/ 150</small></div>' +
          '<div class="ft">3 个班级 · 还可开通 1 个</div></div>' +
        '<div class="stat"><div class="lb">本月自动续费</div><div class="nm" style="font-size:19px">未开启</div></div>' +
      '</div>' +

      '<div class="split">' +
        '<div class="card"><div class="card-hd"><h2>班级与席位</h2>' +
          '<div class="acts"><button class="btn btn-ghost btn-sm" onclick="toast(\'原型：可开通新班级\')">开通班级</button></div></div>' +
          '<div class="card-bd">' + seats + '</div></div>' +

        '<div class="card"><div class="card-hd"><h2>机构版权益</h2></div><div class="card-bd">' +
          '<div class="note" style="display:grid;gap:8px">' +
            '<span>· 班级看板 + 单学生诊断（需学生授权）</span>' +
            '<span>· 变式题人工校验与替换</span>' +
            '<span>· 班级报告导出（PDF）</span>' +
            '<span>· 校本题库收藏</span>' +
            '<span>· 按班级席位计费，示意 2000–5000 元 / 班 / 年</span>' +
          '</div>' +
        '</div></div>' +
      '</div>';

    return shell('/teacher/subscribe', '教师工作台 / 机构订阅', page);
  }

  /* ============ 接收手机照片（方案 A：一次性中转） ============ */
  function viewRelay() { return PhotoPage.renderRelay(shell); }

  var ROUTES = [
    { re: /^\/classroom$/, fn: function () { return accountState.enabled ? classroomShell('/classroom') : shell('/classroom','我的班级','<h1>我的班级</h1><p>请使用账号模式登录后加入教师的班级。</p>'); } },
    { re: /^\/login$/, fn: function () { return viewLogin(); } },
    { re: /^\/role$/, fn: function () { return viewRole(); } },
    { re: /^\/mistakes$/, fn: function () { return viewMistakes(); } },
    { re: /^\/exams$/, fn: function () { return ExamBankPage.list(shell); } },
    { re: /^\/exams\/(zj-20\d{2}-(?:[a-z]{2}-)?\d{2})$/, fn: function (m) { return ExamBankPage.detail(shell, m[1]); } },
    { re: /^\/exams\/practice\/(local-[a-f0-9]{64}(?:-\d{1,2})?)\/(zj-20\d{2}-(?:[a-z]{2}-)?\d{2}(?:,zj-20\d{2}-(?:[a-z]{2}-)?\d{2}){0,2})\/([0-2])$/, fn: function (m) { return ExamBankPage.practice(shell, m[1], m[2], m[3]); } },
    { re: /^\/relay$/, fn: function () { return viewRelay(); } },
    { re: /^\/mistake\/([\w-]+)$/, fn: function (m) { return viewDetail(m[1]); } },
    { re: /^\/train\/([\w-]+)$/, fn: function (m) { return viewTrain(m[1]); } },
    { re: mapRoutePattern, fn: viewMastery },
    { re: /^\/exams\/kp\/(KP-[\d.]+)(?:\/skill\/([^/]+))?(?:\/(zj-20\d{2}-(?:[a-z]{2}-)?\d{2}))?$/, fn: function (m) { return graphData && !graphError ? ExamBankPage.byPoint(shell, m[1], m[3], m[2]) : graphReadyPage(); } },
    { re: /^\/report$/, fn: function () { return viewReport(); } },
    { re: /^\/review$/, fn: function () { return viewReview(); } },
    { re: /^\/practice\/([0-9a-f]{32}(?:-\d{1,2})?|bank)\/(zj-20\d{2}-(?:[a-z]{2}-)?\d{2})$/, fn: function (m) {
      return shell('/review', '同类真题练习', '<div id="livePractice" data-transfer="' + m[1] +
        '" data-question="' + m[2] + '"><p role="status">正在读取练习…</p></div>');
    } },
    { re: /^\/print$/, fn: function () { return viewPrint(); } },
    { re: /^\/account$/, fn: function () { return viewAccount(); } },
    { re: /^\/teacher$/, fn: function () { return viewTeacher(); } },
    { re: /^\/teacher\/students$/, fn: function () { return viewTeacherRoster(); } },
    { re: /^\/teacher\/student\/(\d+)$/, fn: function (m) { return viewTeacherStudent(m[1]); } },
    { re: /^\/teacher\/review$/, fn: function () { return viewTeacherReview(); } },
    { re: /^\/teacher\/report$/, fn: function () { return viewTeacherReport(); } },
    { re: /^\/teacher\/subscribe$/, fn: function () { return viewTeacherSub(); } }
  ];

  function render() {
    if (!accountState) return;
    var raw = (location.hash || '').replace(/^#/, '');
    if (accountState.enabled || accountState.unavailable) {
      var signedIn = Boolean(accountState.userId);
      if (!signedIn && raw !== '/login') { location.replace('#/login'); return; }
      if (signedIn) {
        S.role = accountState.role === 'teacher' ? 'teacher' : 'student';
        var teacherPage = /^\/teacher(?:\/|$)/.test(raw);
        var sharedPage = raw === '/role' || /^\/exams(?:\/|$)/.test(raw);
        if (!raw || raw === '/login' || (!sharedPage && teacherPage !== (S.role === 'teacher'))) {
          location.replace('#' + homeOf(S.role)); return;
        }
      }
    }
    if (raw === '/miniapp') { location.replace('#' + homeOf(S.role)); return; }
    if (!raw) {
      // 没有 hash：记住过身份就直接进工作台，否则回登录页
      location.hash = (S.auth && S.role) ? homeOf(S.role) : '/login';
      return;
    }
    var path = raw;
    var mapRoute = path.match(mapRoutePattern);
    var existingMap = document.querySelector('.mind-panel');
    if (mapRoute && existingMap && !graphError && existingMap.mapData === graphData && existingMap.dataset.base === (path.startsWith('/teacher/') ? '/teacher/mastery' : '/mastery')) {
      updateMindMap(existingMap, mapRoute[1], mapRoute[2], mapRoute[3]);
      return;
    }
    var html = null;
    for (var i = 0; i < ROUTES.length; i++) {
      var m = path.match(ROUTES[i].re);
      if (!m) continue;
      if (!accountState.enabled && path !== '/login' && path !== '/role') {
        var sharedExam = /^\/exams(?:\/|$)/.test(path);
        S.role = /^\/teacher(?:\/|$)/.test(path) || (sharedExam && S.role === 'teacher') ? 'teacher' : 'student';
        S.auth = true;
        LS.set(K_ROLE, S.role);
        LS.set(K_AUTH, '1');
      }
      var liveTeacher = accountState.enabled && /^\/teacher(?:$|\/students$|\/student\/\d+$|\/report$)/.test(path);
      html = liveTeacher ? classroomShell(path) : ROUTES[i].fn(m);
      break;
    }
    document.getElementById('app').innerHTML = html || viewLogin();
    var mapPanel = document.querySelector('.mind-panel');
    if (mapRoute && mapPanel) {
      mapPanel.mapData = graphData;
      mapPanel.dataset.base = graphBase();
      updateMindMap(mapPanel, mapRoute[1], mapRoute[2], mapRoute[3]);
    }
    var methods = document.getElementById('cloudLoginMethods');
    var login = document.getElementById('localAccountLogin');
    if (methods) LocalAccount.mountMethods(methods);
    else if (login) LocalAccount.mount(login);
    var demoLogin = document.getElementById('classroomDemoLogin');
    if (demoLogin) LocalAccount.mountDemo(demoLogin);
    const inbox = document.getElementById('photoInbox');
    if (inbox) PhotoPage.mountInbox(inbox);
    var liveReview = document.getElementById('liveReview');
    if (liveReview) PracticePage.mountReview(liveReview, esc);
    var livePractice = document.getElementById('livePractice');
    if (livePractice) PracticePage.mountPractice(livePractice, livePractice.dataset.transfer, livePractice.dataset.question, esc);
    var classroomRoot = document.getElementById('classroomRoot');
    if (classroomRoot) ClassroomPage.mount(classroomRoot, path, esc);
    else if (path === '/teacher/students') mountTeacherRoster();
    window.scrollTo(0, 0);
  }

  function classroomShell(path) {
    var title = path === '/classroom' ? '我的班级' : path === '/teacher' ? '班级看板' : path === '/teacher/report' ? '班级报告' : '学生名册';
    return shell(path, title, '<div id="classroomRoot" class="live-classroom" aria-label="' + title + '"><p role="status">正在读取班级…</p></div>');
  }

  function rerender() {
    var path = (location.hash || '').replace(/^#/, '') || '/login';
    var keepFocus = document.activeElement && document.activeElement.id === 'fillIn';
    var val = keepFocus ? document.activeElement.value : null;
    render();
    if (keepFocus) {
      var el = document.getElementById('fillIn');
      if (el) { el.focus(); el.value = val; }
    }
  }

  document.addEventListener('click', function (event) {
    if (!location.hash.startsWith('#/teacher/mastery') || !graphData || graphError || !graphData.canEditGraph) return;
    var action = event.target.closest('[data-map-action]');
    if (!action) return;
    event.preventDefault();
    var candidates = action.dataset.mapAction === 'restorePoint' ? graphData.deletedPoints : graphData.points;
    var point = candidates.find(function (p) { return p.code === action.dataset.code; });
    editGraph(action.dataset.mapAction, document.querySelector('.mind-panel').dataset.chapter, point);
  });
  window.addEventListener('hashchange', function () { S.train.idx = 0; render(); });
  ExamBankPage.init({ esc: esc, render: rerender, kpName: function (code) { var point = graphData && graphData.points.find(function (p) { return p.code === code; }); return point ? point.name : D.kpName(code); },
    classPractice: function () { return S.role === 'teacher' && graphData?.classPractice; },
    syncClassResults: function () { return accountState.enabled && S.role === 'student'; }, toast: toast,
    hasPoint: function (code) { return graphData.points.some(function (p) { return p.code === code; }); },
    mapBase: graphBase, mapQuestions: function () { return graphData.questions; }, pointMapPath: function (code) {
      var point = graphData && graphData.points.find(function (k) { return k.code === code; });
      return point ? mapPointPath(point) : '#' + graphBase() + '/chapters';
    }, user: function () { return accountState.userId || "demo"; } });
  PhotoPage.init({ data: D, esc: esc, render: rerender, toast: toast, go: window.go, afterDelete: afterMistakeDelete });
  Promise.all([LocalAccount.ready, window.photoBackendReady]).then(function (results) {
    accountState = results[0];
    syncGraph();
    setInterval(function () { if (!document.hidden) syncGraph(); }, accountState.mode === 'cloud' ? 10000 : 2000);
    if (accountState.enabled || accountState.unavailable) {
      S.auth = Boolean(accountState.userId);
      S.role = S.auth ? accountState.role || 'student' : null;
    }
    D.mistakes = sampleMistakes.filter(function (item) { return LS.get(deletedMistakeKey(item.id)) !== '1'; })
      .concat(D.mistakes.filter(function (item) { return item.isLocalPhoto; }));
    render();
    if (accountState.mode === 'cloud' && S.auth) LocalAccount.openSecurity(toast, true);
  });

  window.addEventListener('focus', async function () {
    if (!accountState || !accountState.enabled) return;
    try {
      const current = await LocalAccount.current();
      if (current.userId !== accountState.userId || current.role !== accountState.role) location.reload();
    } catch (error) { /* Keep the current view while the local service reconnects. */ }
  });
})();


