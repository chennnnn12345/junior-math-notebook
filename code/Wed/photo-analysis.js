(function () {
  'use strict';

  async function show(section, recommendations, mistakeId, id, request, esc, livePractice, sync, question) {
    section.innerHTML = '<p class="note" role="status">正在读取分析…</p>';
    try {
      var data = await request(id);
      render(data);
      await sync(data.analysis);
    } catch (error) {
      var status = section.querySelector('[role="status"]');
      if (status) status.textContent = error.message;
    }

    function render(data) {
      if (!section.isConnected) return;
      var result = data.analysis;
      var related = result ? result.related : [];
      var main = result && data.vocabulary.find(function (tag) { return tag.code === result.primary; });
      var relatedTags = data.vocabulary.filter(function (tag) { return related.includes(tag.code); });
      var ids = data.recommendations.map(function (item) { return item.id; });
      var practiceIds = livePractice ? (data.practiceQuestions || []).map(function (item) { return item.id; }) : [];
      var firstPractice = practiceIds[0];
      var canPractice = livePractice ? Boolean(firstPractice) : ids.length > 0;
      var practice = recommendations.closest('.card');
      practice.querySelector('.photo-practice-count').textContent = ids.length ? '推荐 ' + ids.length + ' 道' : '';
      [document.getElementById('mistakeStartTraining'), practice.querySelector('.photo-start-practice')].forEach(function (button) {
        button.disabled = !canPractice;
        button.onclick = canPractice ? function () {
          if (livePractice) go(PracticePage.path(id, firstPractice));
          else ExamBankPage.startPractice(mistakeId, ids);
        } : null;
      });
      function select(label, name, value, required) {
        var fieldId = 'photo-analysis-' + name;
        return '<div><label for="' + fieldId + '">' + label + '</label><select class="sel" id="' + fieldId +
          '" name="' + name + '"' + (required ? ' required' : '') +
          '><option value="">请选择</option>' + data.vocabulary.map(function (tag) {
            return '<option value="' + esc(tag.code) + '"' + (value === tag.code ? ' selected' : '') +
              '>' + esc(tag.topic + ' · ' + tag.name) + '</option>';
          }).join('') + '</select></div>';
      }
      var matches = data.recommendations.map(function (item) {
        var target = practiceIds.includes(item.id) ? PracticePage.path(id, item.id) : '/exams/' + item.id;
        return '<a class="vrow photo-exam-row" href="#' + esc(target) + '">' +
          '<span class="idx">' + (ids.indexOf(item.id) + 1) + '</span><div class="stem"><strong>' + esc(item.title) + '</strong><div class="note">' +
          esc((item.paper || item.year + ' 年浙江卷') + ' · 第 ' + item.number + ' 题') + '</div></div>' +
          (item.type ? '<span class="tag tag-line">' + esc(item.type) + '</span>' : '') +
          '<span class="photo-exam-arrow" aria-hidden="true">›</span></a>';
      }).join('');
      recommendations.innerHTML = matches || '<p class="note">' +
        (main ? '暂无匹配真题' : '待分类') + '</p>';
      if (livePractice && ids.length && !canPractice) {
        recommendations.insertAdjacentHTML('beforeend', '<p class="note mt8">' +
          (result && result.edited ? '暂无同知识点练习' : '主知识点待确认') + '</p>');
      }
      var work = PhotoPage.workFor(question, result);
      var needsCheck = question.separationNeedsReview && !result?.workConfirmed;
      function field(key, label, rows, max) {
        return '<label>' + label + '<textarea name="' + key + '" rows="' + rows + '" maxlength="' + max + '"' +
          (key === 'stem' ? ' required' : '') + '>' + esc(work[key]) + '</textarea></label>';
      }
      var form = '<form class="photo-analysis-run">' +
        field('answer', '我的作答（选填）', 2, 2000) + field('steps', '解题过程', 4, 8000) +
        field('teacherFeedback', '教师批改', 2, 2000) +
        '<details' + (needsCheck ? ' open' : '') + '><summary>核对原题</summary>' +
        field('stem', '原题', 5, 12000) + '</details>' +
        '<div class="row wrap">' +
        ((!question.rawText || needsCheck) && !result?.workConfirmed ?
          '<button type="button" class="btn btn-ghost btn-sm" data-extract>从原文提取作答</button>' : '') +
        (data.enabled ? '<button class="btn btn-primary btn-sm" title="向 DeepSeek 发送题干、作答、步骤、批改和知识点考法词表">' +
          (result?.analyzed || result?.mistakeReason ? '重新分析' : 'AI 分析') + '</button>' : '<span class="note">AI 分析未启用</span>') +
        '<button class="btn btn-ghost btn-sm" value="saveWork">保存作答</button></div></form>';
      var warning = needsCheck ? '<p class="photo-review-note">笔迹归属待核对</p>' : '';
      if (question.analysisError && !result) warning += '<p class="photo-review-note">' + esc(question.analysisError) + '</p>';
      section.innerHTML = (result ? '<dl class="kv photo-analysis-summary"><dt>知识点</dt><dd>' +
        (main ? '<b class="photo-analysis-primary">' + esc(main.name) + '</b><div class="note">' +
        esc(main.code + ' · ' + main.topic) + '</div>' +
        '<button class="btn btn-ghost btn-sm mt8" data-kp="' + esc(main.code) +
        '" onclick="ExamBankPage.related(this.dataset.kp)">找同知识点真题</button>' : '<span class="note">待确认</span>') +
        '</dd><dt>具体考法（四级）</dt><dd>' + (result.skill ? '<b>' + esc(result.skill) + '</b>' :
          '<span class="note">尚未确定</span>') +
        '</dd><dt>关联知识点</dt><dd>' + (relatedTags.length ? relatedTags.map(function (tag) {
          return '<span class="tag tag-line">' + esc(tag.name) + '</span>';
        }).join('') : '<span class="note">无</span>') + '</dd>' +
        '<dt>错误原因</dt><dd>' + (result.mistakeReason ? esc(result.mistakeReason) :
          '<span class="note">' + (work.answer || work.steps ? (result.analyzed ? '未定位到明确错误' : '待分析') : '未填写作答') + '</span>') + '</dd>' +
        '<dt>难度</dt><dd>' + (result.difficulty ? '<span class="dots" aria-label="难度 ' +
          esc(result.difficulty) + ' 星">' + '★'.repeat(result.difficulty) + '☆'.repeat(5 - result.difficulty) +
          '</span>' : '<span class="note">待评估</span>') + '</dd>' +
        (livePractice ? '' : '<dt>当前状态</dt><dd><span class="tag tag-orange tag-dot">未掌握</span></dd>') +
        '</dl><div class="divider"></div>' : '') +
        (result && result.correction ? '<div class="note"><b>纠正思路</b><br>' + esc(result.correction) + '</div>' : '') +
        (result && result.needsReview ? '<p class="note photo-review-note mt12">请对照原图核对题干和考点。</p>' : '') +
        warning + (result && !needsCheck ? '<details class="photo-analysis-disclosure mt12"><summary>核对作答与批改</summary>' +
          form + '</details>' : form) +
        '<details class="photo-analysis-disclosure mt12"' + (!data.enabled && !result ? ' open' : '') + '>' +
        '<summary>' + (result ? '修改标签' : '手动选择标签') + '</summary>' +
        '<form class="photo-analysis-tags"><div class="photo-analysis-selects">' +
        select('主知识点', 'primary', result && result.primary, true) +
        '<div><label for="photo-analysis-skill">具体考法（四级，选填）</label>' +
        '<select class="sel" id="photo-analysis-skill" name="skill"></select></div>' +
        select('关联知识点一（选填）', 'first', related[0], false) +
        select('关联知识点二（选填）', 'second', related[1], false) +
        '</div><button class="btn btn-ghost btn-sm mt8">保存标签</button></form></details>' +
        '<p class="note mt8" role="status"></p>';
      var run = section.querySelector('.photo-analysis-run');
      var extract = run.querySelector('[data-extract]');
      if (extract) extract.onclick = function () { save({action:'extractWork'}); };
      run.onsubmit = function (event) {
        event.preventDefault();
        var fields = Object.fromEntries(new FormData(run));
        fields.action = event.submitter?.value === 'saveWork' || !data.enabled ? 'saveWork' : 'analyze';
        fields.reanalyze = !!result;
        save(fields);
      };
      var tags = section.querySelector('.photo-analysis-tags');
      var skillSelect = tags.elements.skill;
      function updateSkills(value) {
        var parent = data.vocabulary.find(function (tag) { return tag.code === tags.elements.primary.value; });
        var skills = parent && parent.skills || [];
        skillSelect.replaceChildren(new Option(parent && !skills.length ? '题库暂无对应考法' : '尚未确定', ''));
        skills.forEach(function (skill) { skillSelect.add(new Option(skill, skill)); });
        skillSelect.value = skills.includes(value) ? value : '';
        skillSelect.disabled = !skills.length;
      }
      updateSkills(result && result.skill);
      tags.elements.primary.onchange = function () { updateSkills(null); };
      tags.onsubmit = function (event) {
        event.preventDefault();
        var values = new FormData(tags);
        save({action: 'edit', primary: values.get('primary'), skill: values.get('skill') || null,
              related: [values.get('first'), values.get('second')].filter(Boolean)});
      };
    }

    async function save(changes) {
      var buttons = section.querySelectorAll('form button, form textarea, form select:not(:disabled)');
      var status = section.querySelector('[role="status"]');
      buttons.forEach(function (button) { button.disabled = true; });
      status.textContent = changes.action === 'analyze' ? '正在分析…' :
        changes.action === 'extractWork' ? '正在提取作答…' : '正在保存…';
      try {
        var response = await request(id, changes);
        if (response.extracted) {
          var run = section.querySelector('.photo-analysis-run');
          var draft = PhotoPage.workFor(response.extracted);
          for (var key of Object.keys(draft)) {
            var field = run.elements[key];
            if (!field.value.trim() || (key === 'stem' && field.value === question.text)) field.value = draft[key];
          }
          run.querySelector('details').open = true;
          status.textContent = '已提取，请核对后保存或分析。';
          return;
        }
        render(response);
        status = section.querySelector('[role="status"]');
        await sync(response.analysis);
        status.textContent = changes.action === 'edit' ? '标签已保存。' :
          changes.action === 'saveWork' ? '作答已保存。' : '分析已完成。';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        buttons.forEach(function (button) { button.disabled = false; });
      }
    }
  }
  window.PhotoAnalysis = {show: show};
})();
