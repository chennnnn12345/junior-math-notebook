/* The locally imported exam bank is separate from student attempt records. */
(function () {
  'use strict';
  var options, index, indexError, fetching = false;
  var details = new Map(), pending = new Set(), errors = new Set();
  var marking = new Set();
  var filters = { year: '', paper: '', type: '', domain: '', topic: '', skill: '', kp: '' };

  function esc(value) { return options.esc(value); }
  function refresh() {
    if (/^#\/(exams|mastery)(?:\/|$)/.test(location.hash)) options.render();
  }
  async function read(path) {
    var response = await fetch(path);
    if (!response.ok) throw new Error('题库请求失败');
    return response.json();
  }
  async function loadIndex() {
    if (index || indexError || fetching) return;
    fetching = true;
    try { index = (await read('/api/exams')).questions; }
    catch (error) { indexError = '暂时无法读取题库，请确认已启动本机服务。'; }
    finally { fetching = false; refresh(); }
  }
  async function loadDetail(id) {
    if (details.has(id) || pending.has(id) || errors.has(id)) return;
    pending.add(id);
    try { details.set(id, await read('/api/exams/' + id)); }
    catch (error) { errors.add(id); }
    finally { pending.delete(id); refresh(); }
  }
  function select(label, key, values) {
    return '<label>' + label + '<select class="sel" aria-label="' + esc(label) + '" onchange="ExamBankPage.filter(\'' + key + '\',this.value)">' +
      '<option value="">全部</option>' + values.map(function (pair) {
        return '<option value="' + esc(pair[0]) + '"' + (String(pair[0]) === filters[key] ? ' selected' : '') + '>' + esc(pair[1]) + '</option>';
      }).join('') + '</select></label>';
  }
  function tags(question) {
    var levels = [question.domain, question.topic, question.primary.name, question.skill].filter(Boolean);
    return '<div class="exam-tags"><span class="exam-tag-path" aria-label="考点层级">' +
      levels.map(function (text, i) {
        return '<span class="tag ' + (i === levels.length - 1 ? 'tag-blue' : 'tag-line') + '">' + esc(text) + '</span>';
      }).join('<span aria-hidden="true"> › </span>') + '</span>' +
      question.related.map(function (tag) {
        return '<span class="tag tag-line">关联 · ' + esc(tag.name) + '</span>';
      }).join('') + '</div>';
  }
  function list(shell) {
    loadIndex();
    var intro = '<div class="page-hd"><div><h1>真题例题</h1><p>2023–2026 年浙江中考数学</p></div></div>';
    if (indexError) return shell('/exams', '真题例题', intro + '<div class="card empty" role="status">' + esc(indexError) + ' <button class="btn btn-ghost" onclick="ExamBankPage.retry()">重试</button></div>');
    if (!index) return shell('/exams', '真题例题', intro + '<div class="card empty" role="status">正在加载题库…</div>');
    var years = [...new Set(index.map(function (q) { return q.year; }))].sort().reverse();
    function choices(key) {
      return [...new Set(index.map(function (q) { return q[key]; }).filter(Boolean))].sort();
    }
    var topics = [...new Set(index.map(function (q) { return q.topic; }))];
    var knowledge = new Map();
    index.forEach(function (q) {
      [q.primary].concat(q.related).forEach(function (tag) { knowledge.set(tag.code || tag.name, tag.name); });
    });
    if (filters.kp && !knowledge.has(filters.kp)) {
      knowledge.set(filters.kp, options.kpName(filters.kp));
    }
    var visible = index.filter(function (q) {
      return (!filters.year || String(q.year) === filters.year) &&
        (!filters.paper || q.paper === filters.paper) &&
        (!filters.domain || q.domain === filters.domain) &&
        (!filters.skill || q.skill === filters.skill) &&
        (!filters.type || q.type === filters.type) &&
        (!filters.topic || q.topic === filters.topic) &&
        (!filters.kp || [q.primary].concat(q.related).some(function (t) { return (t.code || t.name) === filters.kp; }));
    }).sort(function (a, b) { return b.year - a.year || a.paper.localeCompare(b.paper, 'zh-CN') || a.number - b.number; });
    function pairs(values) { return values.map(function (value) { return [value, value]; }); }
    var controls = '<div class="card exam-filters">' + select('年份', 'year', pairs(years)) +
      select('试卷', 'paper', pairs(choices('paper'))) + select('领域', 'domain', pairs(choices('domain'))) +
      select('题型', 'type', pairs(['选择题', '填空题', '解答题'])) + select('主题', 'topic', pairs(topics)) +
      select('知识点', 'kp', [...knowledge.entries()].sort()) + select('具体考法', 'skill', pairs(choices('skill'))) +
      '<button class="btn btn-ghost" onclick="ExamBankPage.reset()">清除筛选</button></div>';
    var rows = visible.map(function (q) {
      return '<a class="exam-row card" href="#/exams/' + esc(q.id) + '"><div><div class="note">' + esc(q.paper) + ' · 第 ' + q.number + ' 题 · ' + esc(q.type) + '</div>' +
        '<h3>' + esc(q.title) + '</h3>' + tags(q) + '</div><span class="exam-arrow" aria-hidden="true">›</span></a>';
    }).join('');
    return shell('/exams', '真题例题', intro + controls + '<p class="exam-count note">共 ' + visible.length + ' / ' + index.length + ' 道题</p>' +
      '<div class="exam-list">' + (rows || '<div class="card empty">没有符合当前条件的真题。</div>') + '</div>');
  }
  function resultKey(id) {
    return 'kp_exam_result:' + options.user() + ':' + id;
  }
  function questionsForPoint(questions, code, name, skill) {
    return questions.filter(function (question) {
      if (skill) return question.primary.code === code && question.skill === skill;
      return [question.primary].concat(question.related).some(function (tag) {
        return tag.code === code || (!tag.code && tag.name === name);
      });
    });
  }
  function pointFrequency() {
    var questions = options.mapQuestions();
    return {
      total: questions.length,
      years: Array.from(new Set(questions.map(function (q) { return q.year; }))).sort().join('、'),
      count: function (code) { return questionsForPoint(questions, code, options.kpName(code)).length; }
    };
  }
  function skillsForPoint(code) {
    var skills = new Map();
    options.mapQuestions().forEach(function (question) {
      if (question.primary.code === code && question.skill) {
        skills.set(question.skill, (skills.get(question.skill) || 0) + 1);
      }
    });
    return [...skills].sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'); });
  }
  function pointPath(code, skill) {
    return '#/exams/kp/' + code + (skill ? '/skill/' + encodeURIComponent(skill) : '');
  }
  function classCounts(group, key) {
    var stats = options.classPractice();
    if (!stats) return null;
    var counts = stats[group][key] || { right: 0, wrong: 0 };
    var answered = counts.right + counts.wrong;
    var heat = !answered ? 0 : !counts.wrong ? 1 : counts.wrong * 2 < answered ? 2 : 3;
    return { right: counts.right, wrong: counts.wrong, missing: stats.total - answered, heat: heat };
  }
  function classCountsText(counts) {
    return '答对 ' + counts.right + ' 人 · 做错 ' + counts.wrong + ' 人 · 未记录 ' + counts.missing + ' 人';
  }
  function classBadge(counts) {
    return '<span class="class-practice-badge" data-class-heat="' + counts.heat + '">' + classCountsText(counts) + '</span>';
  }
  function byPoint(shell, code, id, skillKey) {
    var map = options.mapBase();
    var active = map === '/teacher/mastery' ? '/exams' : map;
    if (!options.hasPoint(code)) {
      return shell(active, '知识导图', '<div class="card empty"><p>当前导图中没有这个知识点。</p>' +
        '<a class="btn btn-ghost mt12" href="#' + map + '/chapters">返回知识导图</a></div>');
    }
    var name = options.kpName(code);
    var skill = skillKey && skillsForPoint(code).find(function (entry) { return encodeURIComponent(entry[0]) === skillKey; });
    var label = skill ? skill[0] : name;
    var path = pointPath(code, skill && skill[0]);
    var graphBack = '<a class="btn btn-ghost" href="' + esc(options.pointMapPath(code)) + '">返回思维导图</a>';
    if (skillKey && !skill) {
      return shell(active, name, '<div class="card empty"><p>这个知识点下找不到该具体考法。</p>' + graphBack + '</div>');
    }
    var questions = questionsForPoint(options.mapQuestions(), code, name, skill && skill[0]);
    if (id) {
      var question = questions.find(function (q) { return q.id === id; });
      var back = '<a class="btn btn-ghost" href="' + esc(path) + '">' + (skill ? '返回考法例题' : '返回知识点例题') + '</a>';
      if (skill && !question) return shell(active, label, '<div class="card empty"><p>这道题不属于该考法。</p>' + back + '</div>');
      var current = localStorage.getItem(resultKey(id));
      var counts = classCounts('questions', id);
      var buttons = counts ? '' : ['已掌握', '做错'].map(function (label) {
        var selected = current === label;
        return '<button class="btn ' + (selected ? 'btn-primary' : 'btn-ghost') +
          '" aria-pressed="' + selected + '"' + (marking.has(id) ? ' disabled' : '') +
          (options.syncClassResults() ? ' title="加入班级后，结果计入本班统计"' : '') +
          ' onclick="ExamBankPage.mark(\'' + id + '\',\'' + label + '\')">' +
          (selected ? '✓ ' : '') + label + '</button>';
      }).join('');
      return detail(shell, id, { label: label, actions: buttons + back, tags: question, counts: counts });
    }
    var body = '<div class="page-hd"><div><h1>' + esc(label) + '</h1>' +
      (skill ? '<p>' + esc(name) + '</p>' : '') + '</div>' + graphBack + '</div>';
    var mastered = 0, wrong = 0;
    var rows = questions.map(function (q) {
      var result = localStorage.getItem(resultKey(q.id));
      var counts = classCounts('questions', q.id);
      if (result === '已掌握') mastered++;
      if (result === '做错') wrong++;
      return '<a class="exam-row card" href="' + esc(path + '/' + q.id) + '"><div><p class="note">' +
        esc(q.paper) + ' · 第 ' + q.number + ' 题</p><h3>' + esc(q.title) + '</h3></div>' +
        (counts ? classBadge(counts) : '<span>' + esc(result || '未记录') + ' ›</span>') + '</a>';
    }).join('');
    var totals = skill ? classCounts('skills', JSON.stringify([code, skill[0]])) : classCounts('points', code);
    var summary = totals ? classBadge(totals) + ' <span class="note">共 ' + questions.length + ' 道例题</span>' :
      '<b>已掌握 ' + mastered + ' 题　/　做错 ' + wrong + ' 题　/　总数 ' + questions.length + ' 题</b>';
    return shell(active, label, body + '<div class="card card-bd">' + summary + '</div><div class="exam-list mt16">' +
      (rows || '<div class="card empty">题库中暂时没有这个知识点的例题。</div>') + '</div>');
  }
  function practicePath(mistakeId, ids, step) {
    return '/exams/practice/' + mistakeId + '/' + ids.join(',') + '/' + step;
  }
  function practice(shell, mistakeId, encodedIds, step) {
    var ids = encodedIds.split(',');
    step = Number(step);
    var back = '<a class="btn btn-ghost" href="#/mistake/' + esc(mistakeId) + '">返回错题</a>';
    if (!ids[step]) return shell('/exams', '真题训练', back);
    var previous = step > 0 ? '<a class="btn btn-ghost" href="#' +
      esc(practicePath(mistakeId, ids, step - 1)) + '">上一题</a>' : '';
    var next = step < ids.length - 1 ? '<a class="btn btn-primary" href="#' +
      esc(practicePath(mistakeId, ids, step + 1)) + '">下一题</a>' : '';
    return detail(shell, ids[step], {label:'真题训练 · ' + (step + 1) + ' / ' + ids.length,
      actions:previous + back + next});
  }
  function detail(shell, id, training) {
    loadDetail(id);
    var q = details.get(id);
    var back = training ? training.actions : '<a class="btn btn-ghost" href="#/exams">返回题库</a>';
    var label = training ? training.label : '真题例题';
    if (!q) {
      var message = errors.has(id) ? '无法读取这道题。' : '正在加载真题…';
      return shell('/exams', label, '<div class="card empty" role="status">' + esc(message) + ' ' + back + '</div>');
    }
    // The HTML fragments come only from the local DOCX importer, which escapes text
    // and emits presentation MathML, tables and allowlisted image URLs.
    return shell('/exams', label + ' / 第 ' + q.number + ' 题',
      '<div class="page-hd"><div><h1>' + esc(q.title) + '</h1><p>' + esc(q.paper) + ' · 第 ' + q.number + ' 题 · ' + esc(q.type) + '</p></div><div class="acts">' + back + '</div></div>' +
      '<div class="card exam-detail"><div class="card-bd">' + tags(training && training.tags || q) +
      (training?.counts ? '<p class="mt8">' + classBadge(training.counts) + '</p>' : '') +
      '<div class="exam-content">' + q.stem + '</div></div></div>' +
      '<details class="card exam-solution"><summary>查看答案</summary><div class="exam-content">' + q.answer + '</div></details>' +
      '<details class="card exam-solution"><summary>查看解析</summary><div class="exam-content">' + q.explanation +
      (q.sourceNote ? '<p class="note"><b>原卷勘误</b> · ' + esc(q.sourceNote) + '</p>' : '') + '</div></details>' +
      '<p class="note mt16">来源 · ' + esc(q.source) + '</p>');
  }
  window.ExamBankPage = {
    init: function (config) { options = config; }, byPoint: byPoint, pointFrequency: pointFrequency,
    skillsForPoint: skillsForPoint, pointPath: pointPath, classCounts: classCounts, classCountsText: classCountsText,
    mark: async function (id, result) {
      if (marking.has(id)) return;
      localStorage.setItem(resultKey(id), result);
      if (options.syncClassResults()) marking.add(id);
      refresh();
      if (!marking.has(id)) return;
      try {
        const response = await fetch('/api/exam-results', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Math-Request': '1' },
          body: JSON.stringify({ questionId: id, correct: result === '已掌握' }) });
        if (!response.ok || (await response.json()).classPractice === 'unavailable') throw new Error();
      } catch {
        options.toast('结果已保存在本浏览器，班级统计暂未同步。可重新标记后重试。');
      } finally {
        marking.delete(id);
        refresh();
      }
    },
    list: list, detail: detail, practice: practice,
    startPractice: function (mistakeId, ids) { location.hash = practicePath(mistakeId, ids, 0); },
    related: function (code) {
      filters = { year: '', paper: '', type: '', domain: '', topic: '', skill: '', kp: code };
      location.hash = '/exams';
    },
    filter: function (key, value) {
      if (!Object.hasOwn(filters, key)) return;
      filters[key] = value;
      if (location.hash !== '#/exams') location.hash = '/exams';
      else refresh();
    },
    reset: function () {
      filters = { year: '', paper: '', type: '', domain: '', topic: '', skill: '', kp: '' };
      if (location.hash !== '#/exams') location.hash = '/exams';
      else refresh();
    },
    retry: function () { indexError = ''; refresh(); },
  };
})();
