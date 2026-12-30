(function () {
  'use strict';

  function path(transfer, question) {
    return '/practice/' + transfer + '/' + question;
  }

  async function request(url, data) {
    var response = await fetch(url, data ? {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Math-Request': '1'},
      body: JSON.stringify(data)
    } : {});
    var result = await response.json();
    if (!response.ok) throw new Error(result.error || '练习服务暂不可用。');
    return result;
  }

  function mountReview(root, esc) {
    function group(title, items, action) {
      if (!items.length) return '';
      return '<section class="mt16"><h2>' + title + '</h2>' +
        items.map(function (item) {
          var question = item.question;
          var state = item.dueDate ? (item.streak === 2 ? '已掌握 · 复检' : '连续答对 ' + item.streak + ' 次') +
            ' · ' + item.dueDate + ' 到期' : '';
          var source = item.mistakeId ? '<a class="note" href="#/mistake/' + esc(item.mistakeId) +
            '">原错题 · ' + esc(item.photoName) + (item.automatic ? '（AI 推荐）' : '') + '</a>' : '';
          return '<article class="card card-bd mt12"><div class="row wrap"><h3>' + esc(item.point) +
            '</h3><span class="note">' + esc(state) + '</span><a class="btn btn-sm ' +
            (item.dueDate && item.dueDate > today ? 'btn-ghost' : 'btn-primary') +
            '" href="#' + esc(path(item.transferId, question.id)) + '">' + action + '</a></div>' +
            '<p class="mt8">' + esc(question.title) + '</p><p class="note">' +
            esc(question.paper) + ' · 第 ' + question.number + ' 题</p>' + source + '</article>';
        }).join('') + '</section>';
    }

    var today;
    async function load() {
      root.innerHTML = '<p role="status">正在读取复习安排…</p>';
      try {
        var data = await request('/api/review');
        if (!root.isConnected) return;
        today = data.today;
        var due = data.items.filter(function (item) { return item.dueDate <= data.today; });
        var upcoming = data.items.filter(function (item) { return item.dueDate > data.today; });
        var blocked = (data.blocked || []).map(function (item) {
          return '<p class="mt8"><a href="#/mistake/' + esc(item.mistakeId) + '">' + esc(item.photoName) +
            '</a> · ' + esc(item.reason) + '</p>';
        }).join('');
        var tasks = group('已提交，待核对', data.pending || [], '继续核对') +
          group('今日到期', due, '开始复习') +
          group('错题首次练习', data.initial || [], '开始练习') +
          group('今日选练', data.suggestions || [], '开始练习') +
          group('接下来的安排', upcoming, '提前练习');
        root.innerHTML = '<div class="row wrap"><p class="note">' + esc(today) + ' · 今日到期 ' + due.length +
          ' 个知识点 · 首次练习 ' + (data.initial || []).length + ' 个知识点</p>' +
          '<button class="btn btn-ghost btn-sm">刷新</button></div>' +
          (tasks || '<p class="card card-bd mt12">暂时没有可练习的题目。可前往<a href="#/mistakes">错题本</a>补充错题或核对知识点。</p>') +
          (blocked ? '<section class="card card-bd mt16"><h3>暂未匹配的错题</h3>' + blocked + '</section>' : '');
        root.querySelector('button').onclick = load;
      } catch (error) {
        root.innerHTML = '<p role="status">' + esc(error.message) + '</p><button class="btn">重试</button>';
        root.querySelector('button').onclick = load;
      }
    }
    load();
  }

  function mountPractice(root, transfer, question, esc) {
    var url = '/api' + path(transfer, question);
    var busy = false;

    function render(data, writingAgain) {
      if (!root.isConnected) return;
      var item = data.question;
      var attempt = data.attempt;
      var writing = !attempt || writingAgain;
      var checked = attempt && attempt.correct !== null;
      var status = data.streak === 2 ? '已掌握' : data.dueDate ? '复习中' : '未掌握';
      var links = data.questions.filter(function (q) { return q.id !== question; }).map(function (q) {
        return '<a class="btn btn-ghost btn-sm" href="#' + esc(path(transfer, q.id)) + '">' + esc(q.title) + '</a>';
      }).join('');
      var controls = writing ? '<form><label for="practice-answer">我的作答</label>' +
        '<textarea class="sel" id="practice-answer" name="answer" rows="4" maxlength="300" required></textarea>' +
        '<button class="btn btn-primary mt8">提交并查看答案</button></form>' :
        '<p><b>我的作答</b></p><p class="practice-answer">' + esc(attempt.answer) + '</p>' +
        '<div class="divider"></div><h3>参考答案</h3><div class="exam-content">' + item.answer + '</div>' +
        '<details class="mt12"><summary>查看解析</summary><div class="exam-content">' + item.explanation +
        (item.sourceNote ? '<p class="note">原卷勘误 · ' + esc(item.sourceNote) + '</p>' : '') + '</div></details>' +
        (checked ? '<p class="mt12">本次记录 · ' + (attempt.correct ? '答对' : '做错') + '</p>' +
          '<button class="btn btn-ghost mt8" data-again>重新作答</button>' +
          (data.classPractice === 'unavailable' ? '<p class="note mt8">班级统计暂未同步。</p><button class="btn btn-ghost mt8" data-sync>重试同步</button>' : '') :
          '<div class="acts mt8" title="加入班级后，结果计入本班统计">' +
          '<button class="btn btn-primary" data-correct="true">答对了</button>' +
          '<button class="btn btn-ghost" data-correct="false">做错了</button></div>');
      root.innerHTML = '<div class="page-hd"><div><h1>' + esc(item.title) + '</h1><p>' +
        esc(item.paper + ' · 第 ' + item.number + ' 题 · ' + data.point) + '</p></div><div class="acts">' +
        (data.mistakeId ? '<a class="btn btn-ghost" href="#/mistake/' + esc(data.mistakeId) + '">返回错题</a>' : '') +
        '<a class="btn btn-ghost" href="#/review">今日复习</a></div></div>' +
        '<div class="card card-bd">' +
        '<div class="exam-content">' + item.stem + '</div></div>' +
        '<div class="card card-bd mt16">' + controls + '<p class="note mt8" role="status"></p></div>' +
        '<div class="card card-bd mt16"><p><b>' + status + '</b> · 连续答对 ' + data.streak + ' 次' +
        (data.dueDate ? ' · 下次复习 ' + esc(data.dueDate) : '') + '</p>' +
        (links ? '<div class="acts mt8">' + links + '</div>' : '') + '</div>';
      var form = root.querySelector('form');
      if (form) {
        var requestId = crypto.randomUUID();
        form.onsubmit = function (event) {
          event.preventDefault();
          save({action: 'submit', answer: form.elements.answer.value, requestId: requestId});
        };
      }
      var again = root.querySelector('[data-again]');
      if (again) again.onclick = function () {
        render(data, true);
        root.querySelector('textarea').focus();
      };
      root.querySelectorAll('[data-correct]').forEach(function (button) {
        button.onclick = function () {
          save({action: 'check', attemptId: attempt.id, correct: button.dataset.correct === 'true'});
        };
      });
      var retry = root.querySelector('[data-sync]');
      if (retry) retry.onclick = function () {
        save({action: 'check', attemptId: attempt.id, correct: Boolean(attempt.correct)});
      };
    }

    async function save(data) {
      if (busy) return;
      busy = true;
      var status = root.querySelector('[role="status"]');
      var buttons = root.querySelectorAll('button');
      buttons.forEach(function (button) { button.disabled = true; });
      status.textContent = '正在保存…';
      try { render(await request(url, data)); }
      catch (error) { status.textContent = error.message; }
      finally {
        busy = false;
        buttons.forEach(function (button) { button.disabled = false; });
      }
    }

    request(url).then(function (data) {
      render(data, data.attempt && data.attempt.correct !== null);
    }).catch(function (error) {
      root.innerHTML = '<div class="card empty" role="status">' + esc(error.message) +
        ' <a class="btn btn-ghost" href="#/review">返回今日复习</a></div>';
    });
  }

  window.PracticePage = {path: path, mountPractice: mountPractice, mountReview: mountReview};
})();
