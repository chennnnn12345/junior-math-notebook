/* Photo receipt UI. Production adapter contract is documented in PHOTO_TRANSFER_API.md. */
(function () {
  'use strict';
  var ctx, records=[], busy=false, error='', notice='', urls={};
  var ocrRequests = new Map(), stoppedOcr = new Set(), polling = false;
  function adapter(){return window.PhotoTransferAdapter || null;}
  function owner(){var a=adapter();return a && a.userId ? a.userId : 'demo-local';}
  function esc(s){return ctx.esc(s);}
  function size(n){return n<1024 ? n+' B' : n<1024*1024 ? Math.round(n/1024)+' KB' : (n/1024/1024).toFixed(1)+' MB';}
  function recordFor(id){return records.find(function(r){return id===r.id || id.startsWith(r.id + '-');});}
  function latestReceipt(record) { return record.receipts[record.receipts.length - 1]; }
  function questionId(id, number) { return number === 1 ? id : id + '-' + number; }
  function analysisPending(ocr) {
    return Boolean(ocr && ocr.questions && ocr.questions.some(function (q) { return q.analysisPending; }));
  }
  function workFor(question, analysis) {
    return {
      stem: analysis?.stem ?? question.text ?? '',
      answer: analysis?.answer ?? question.answer ?? '',
      steps: analysis?.steps ?? question.steps ?? '',
      teacherFeedback: analysis?.teacherFeedback ?? question.teacherFeedback ?? ''
    };
  }
  function visibleQuestions(record, ocr) {
    var questions = ocr && ocr.questions;
    if (!questions || !questions.length) {
      var line = ocr && ocr.text.trim().split(/\r?\n/, 1)[0].trim() || '';
      questions = [Object.assign({}, ocr, {number: 1, title: line ? line.slice(0, 30) +
        (line.length > 30 ? '…' : '') : '照片待识别'})];
    }
    return questions.filter(function (question) { return !(record.removedQuestions || []).includes(question.number); });
  }
  function imageUrl(r, answer) {
    var key = r.key + (answer ? ':answer' : '');
    if (!urls[key]) {
      var pair = r.pair;
      var blob = !pair ? r.blob : answer ? r.blob.slice(pair.split, r.size, pair.types[1]) :
        r.blob.slice(4, pair.split, pair.types[0]);
      urls[key] = URL.createObjectURL(blob);
    }
    return urls[key];
  }
  function actionButtons(){return (adapter()&&adapter().upload?'<button class="btn btn-primary" onclick="PhotoPage.uploadTest()" '+(busy?'disabled':'')+'>服务端上传测试</button>':'')+'<button class="btn btn-ghost" onclick="PhotoPage.exportBackup()" '+(busy||!records.length?'disabled':'')+'>导出原图备份</button><button class="btn btn-ghost" onclick="PhotoPage.chooseRestore()" '+(busy?'disabled':'')+'>从备份恢复</button>';}
  function syncMistakes(){
    ctx.data.mistakes=ctx.data.mistakes.filter(function(m){return !m.isLocalPhoto;});
    // Keep the original files in the vault without listing the same work three times.
    var paired = new Set(records.filter(function (r) { return r.pair && latestReceipt(r)?.ocr?.paired; })
      .flatMap(function (r) { return r.pair.hashes; }));
    records.slice().reverse().forEach(function (r) {
      var receipt = latestReceipt(r);
      if (paired.has(r.sha256) && visibleQuestions(r, receipt?.ocr).length === 1) return;
      var photos = visibleQuestions(r, receipt && receipt.ocr).map(function (question) {
        var analysis = savedAnalysis(receipt, question.number) || question.analysis;
        var work = workFor(question, analysis);
        return {
          id: questionId(r.id, question.number), title: question.title, date: r.receivedAt.slice(0,10), chapter: '照片录入',
          kp: analysis && analysis.primary || '', related: analysis && analysis.related || [],
          skill: analysis && analysis.skill || '',
          difficulty: analysis && analysis.difficulty || 0, status: 0,
          reasonTag: question.analysisPending ? '分析中' : analysis?.mistakeReason ? '已分析' :
            analysis?.needsReview || (!analysis && question.separationNeedsReview) ? '待核对' :
            analysis?.analyzed ? '未定位错误' : '待分析',
          reason: analysis?.mistakeReason || '', studentAnswer: work.answer, steps: work.steps,
          teacherFeedback: work.teacherFeedback, ocr: work.stem, analysis: analysis?.correction || '',
          variants: [], imageLocal: true, isLocalPhoto: true
        };
      });
      ctx.data.mistakes.unshift.apply(ctx.data.mistakes, photos);
    });
  }
  function savedAnalysis(receipt, number) {
    return receipt && (number === 1 ? receipt.analysis : (receipt.questionAnalyses || {})[number]);
  }
  async function refresh(){records=await PhotoVault.list(owner());syncMistakes();pollOcr();}

  async function loadOcr(record, receipt, retry) {
    if (!retry && receipt.ocr && (!adapter() || (receipt.state === 'deleted' && !analysisPending(receipt.ocr)))) {
      return {status: 'succeeded', transferState: 'deleted', result: receipt.ocr};
    }
    var id = receipt.transferId;
    if (!retry && ocrRequests.has(id)) return ocrRequests.get(id);
    var request = (async function () {
      try {
        var job = retry ? await adapter().retryOcr(id) : await adapter().ocr(id);
        var state = job.transferState === 'deleted' ? 'deleted' : receipt.state;
        if (state !== receipt.state || (job.result && (!receipt.ocr ||
            (analysisPending(receipt.ocr) && JSON.stringify(receipt.ocr) !== JSON.stringify(job.result))))) {
          await PhotoVault.setReceipt(record.key, id, state, job.result);
          var current = recordFor(record.id);
          [receipt, current && current.receipts.find(function (item) { return item.transferId === id; })]
            .filter(Boolean).forEach(function (item) {
              item.state = state;
              if (job.result) item.ocr = job.result;
            });
          syncMistakes();
          if (!busy && ['#/mistakes', '#/relay'].includes(location.hash)) ctx.render();
        }
        if (job.status === 'failed' || job.status === 'unavailable') stoppedOcr.add(id);
        else stoppedOcr.delete(id);
        return job;
      } catch (error) {
        if (error.status === 404 || error.status === 410) stoppedOcr.add(id);
        throw error;
      }
    })();
    ocrRequests.set(id, request);
    try { return await request; }
    finally { if (ocrRequests.get(id) === request) ocrRequests.delete(id); }
  }

  async function pollOcr() {
    if (polling || !adapter() || !adapter().ocr) return;
    function pending() {
      return records.filter(function (record) {
        var receipt = latestReceipt(record);
        return receipt && !stoppedOcr.has(receipt.transferId) &&
          (!receipt.ocr || receipt.state !== 'deleted' || analysisPending(receipt.ocr));
      });
    }
    polling = true;
    await Promise.allSettled(pending().map(function (record) { return loadOcr(record, latestReceipt(record)); }));
    if (pending().length) {
      setTimeout(function () { polling = false; pollOcr(); }, 1800);
    } else {
      polling = false;
    }
  }
  async function run(work){
    if(busy)return;
    busy=true;error='';notice='';ctx.render();
    try{await work();}catch(e){error=e.message||'操作未完成，请重试。';}
    finally{busy=false;try{await refresh();}catch(e){error=e.message;}ctx.render();}
  }
  function alertHtml(){return (error?'<p class="photo-feedback error" role="alert">'+esc(error)+'</p>':'')+(notice?'<p class="photo-feedback success" role="status">'+esc(notice)+'</p>':'')+(busy?'<p class="photo-feedback" role="status">正在处理，请勿关闭页面…</p>':'');}
  async function acknowledge(record, transferId){
    var a=adapter();
    if(!a || a.userId!==record.ownerId || typeof a.acknowledge!=='function') throw new Error('原图已保存在本机，确认待重试。请在原账号登录并连接服务器后重试。');
    await PhotoVault.verify(record);
    for(var receipt of record.receipts.filter(function(r){
      return r.state !== 'deleted' && (!transferId || r.transferId === transferId);
    })){
      var result=await a.acknowledge({transferId:receipt.transferId,sha256:record.sha256,byteLength:record.size});
      if(!result || ['deleted','waiting-processing'].indexOf(result.status)<0) throw new Error('原图已保存在本机，但未收到服务器删除确认，可安全重试。');
      await PhotoVault.setReceipt(record.key,receipt.transferId,result.status);
    }
  }
  async function receive(selectedCode){
    var el=document.getElementById('relayCode'), code=selectedCode || (el?el.value.trim():'');
    if(!(code && typeof code === 'object' && /^[a-f0-9]{64}$/.test(code.photoId)) && !/^\d{6}$/.test(code)){error='请输入完整的 6 位取件码。';ctx.render();return;}
    await run(async function(){
      var a=adapter();
      if(!a || !a.userId || typeof a.claim!=='function') throw new Error('手机接收服务尚未连接。可先选择下方的本地照片，测试保存和备份。');
      var packet=await a.claim(code);
      if(!packet || packet.ownerId!==a.userId || typeof packet.transferId!=='string' || !packet.transferId || !/^[a-f0-9]{64}$/.test(packet.sha256) || !Number.isInteger(packet.byteLength)) throw new Error('服务器返回的照片凭据不完整或账号不匹配，未确认删除。');
      var record=await PhotoVault.save(packet.blob,{name:packet.fileName,sha256:packet.sha256,byteLength:packet.byteLength,transferId:packet.transferId},a.userId);
      notice='原图已保存并通过回读校验。';
      await acknowledge(record);
      var updated=(await PhotoVault.list(a.userId)).find(function(r){return r.key===record.key;});
      notice=updated.receipts.every(function(r){return r.state==='deleted';})?'原图已可靠存入本机，服务器已确认删除临时副本。':'原图已可靠存入本机；服务器处理完成后才会删除临时副本，可稍后重试确认。';
    });
  }
  function chooseFile(accept,work,multiple){
    var input=document.createElement('input');
    input.type='file'; input.accept=accept; input.multiple=!!multiple;
    input.onchange=function(){
      if (multiple && input.files.length === 2) return pairDialog(Array.from(input.files));
      if (input.files.length > 2) return ctx.toast('一次请选择一张照片，或一张原题和一张答题纸。');
      if(input.files[0])run(function(){return work(input.files[0]);});
    };
    input.click();
  }
  function choosePhoto(){chooseFile('image/jpeg,image/png,image/webp',async function(file){await PhotoVault.save(file,{name:file.name},owner());notice='照片已保存在本机并通过回读校验。此次为本地导入，没有上传或删除服务器文件。';});}
  async function sendForOcr(record) {
    var a = adapter();
    if (!a || a.userId !== record.ownerId) throw new Error('请先登录原账号并连接电脑端的识别服务。');
    if (!record.pair && record.size > 20 * 1024 * 1024) throw new Error('请选择不超过 20 MB 的图片。');
    await PhotoVault.verify(record);
    var file = new File([record.blob], record.name, {type: record.mime});
    var upload = record.pair ? await a.uploadPair(record.blob) : await a.upload(file);
    var stored = await PhotoVault.save(record.blob, {sha256: record.sha256, transferId: upload.transferId}, a.userId);
    await acknowledge(stored, upload.transferId);
  }
  function pairDialog(files) {
    var selected = files || [null, null];
    var existing = records.filter(function (r) { return !r.pair; });
    var dialog = document.createElement('dialog');
    dialog.className = 'classroom-history photo-pair';
    dialog.setAttribute('aria-label', '原题与答题纸');
    dialog.innerHTML = '<h2>原题与答题纸</h2><div class="pair-pages">' +
      ['原题', '答题纸'].map(function (label) {
        return '<section><h3>' + label + '</h3><img hidden alt="' + label + '预览">' +
          '<button class="btn btn-ghost" type="button">选择' + label + '</button>' +
          '<input type="file" hidden accept="image/jpeg,image/png,image/webp" aria-label="' + label + '文件">' +
          (existing.length ? '<select class="sel" aria-label="从照片库选择' + label + '"><option value="">从本机原图选择</option>' +
            existing.map(function (r,i) { return '<option value="' + i + '">' + esc(r.name) + '</option>'; }).join('') + '</select>' : '') +
          '</section>';
      }).join('') + '</div><div class="row wrap mt16"><button class="btn btn-ghost" data-swap>交换位置</button>' +
      '<span class="right"></span><button class="btn btn-ghost" data-cancel>取消</button>' +
      '<button class="btn btn-primary" data-submit>合并识别</button></div>';
    var slots = dialog.querySelectorAll('section');
    var submit = dialog.querySelector('[data-submit]');
    var previews = [];
    function refreshPages() {
      previews.forEach(function (url) { URL.revokeObjectURL(url); });
      previews = [];
      slots.forEach(function (slot, i) {
        var image = slot.querySelector('img');
        image.hidden = !selected[i];
        if (selected[i]) {
          image.src = URL.createObjectURL(selected[i]);
          previews.push(image.src);
        }
        slot.querySelector('input').value = '';
        var select = slot.querySelector('select');
        if (select) select.value = '';
      });
      submit.disabled = !selected[0] || !selected[1];
    }
    slots.forEach(function (slot, i) {
      var input = slot.querySelector('input');
      slot.querySelector('button').onclick = function () { input.click(); };
      input.onchange = function () { if (input.files[0]) { selected[i] = input.files[0]; refreshPages(); } };
      var select = slot.querySelector('select');
      if (select) select.onchange = function () {
        if (!select.value) return;
        var r = existing[Number(select.value)];
        selected[i] = new File([r.blob], r.name, {type:r.mime});
        refreshPages();
      };
    });
    dialog.querySelector('[data-swap]').onclick = function () { selected.reverse(); refreshPages(); };
    dialog.querySelector('[data-cancel]').onclick = function () { dialog.close(); };
    dialog.onclose = function () {
      previews.forEach(function (url) { URL.revokeObjectURL(url); });
      dialog.remove();
    };
    submit.onclick = function () {
      dialog.close();
      run(async function () {
        var record = await PhotoVault.savePair(selected[0], selected[1], owner());
        if (!record.receipts.length) await sendForOcr(record);
        ctx.go('/mistake/' + record.id);
      });
    };
    document.body.appendChild(dialog);
    refreshPages();
    dialog.showModal();
  }
  function choosePhotoForOcr() {
    chooseFile('image/jpeg,image/png,image/webp', async function (file) {
      if (file.size > 20 * 1024 * 1024) throw new Error('请选择不超过 20 MB 的图片。');
      var record = await PhotoVault.save(file, {name: file.name}, owner());
      if (!record.receipts.length) await sendForOcr(record);
      var receipt = latestReceipt(record);
      var first = visibleQuestions(record, receipt && receipt.ocr)[0];
      ctx.go('/mistake/' + questionId(record.id, first.number));
    }, !!adapter()?.uploadPair);
  }
  function recognize(id) {
    var record = recordFor(id);
    if (record) return run(function () { return sendForOcr(record); });
  }
  function recognizeButton(id) {
    return '<button class="btn btn-primary btn-sm" data-id="' + esc(id) +
      '" onclick="PhotoPage.recognize(this.dataset.id)"' + (busy ? ' disabled' : '') + '>识别这张照片</button>';
  }
  function uploadTest(){chooseFile('image/jpeg,image/png,image/webp',async function(file){if(file.size>20*1024*1024)throw new Error('图片不能超过 20 MB。');var result=await adapter().upload(file);notice='已上传服务器临时区。取件码：'+result.code+'；到期时间：'+new Date(result.expiresAt*1000).toLocaleString()+'。可从待接收列表保存，也可手动输入取件码。';});}
  function chooseRestore(){chooseFile('.json,application/json',async function(file){var result=await PhotoVault.restore(file,owner());notice='恢复完成：新增 '+result.added+' 张，跳过 '+result.duplicates+' 张重复照片。现有照片未覆盖；恢复不会触发服务器删除。';});}
  async function exportBackup(id){await run(async function(){
    var blob=await PhotoVault.backup(owner(),id),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download='数学错题原图备份-'+new Date().toISOString().slice(0,10)+(id?'-'+id.slice(-8):'')+'.json';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url);},30000);
    notice='备份下载已发起，请确认文件已保存到电脑。备份包含原图，可在另一台电脑通过“从备份恢复”导入。';
  });}
  function status(r){if(!r.receipts.length)return '本机已校验 · 本地导入';if(r.receipts.every(function(x){return x.state==='deleted';}))return '本机已校验 · 临时副本已删除';if(r.receipts.some(function(x){return x.state==='waiting-processing';}))return '本机已校验 · 等待服务器处理';return '本机已校验 · 删除确认待重试';}
  function renderRelay(shell){
    var a=adapter(),ready=!!(a&&a.userId&&a.claim&&a.acknowledge);
    var items = records.map(function (r) {
      var receipt = latestReceipt(r);
      var questions = visibleQuestions(r, receipt && receipt.ocr);
      var link = '#/mistake/' + questionId(r.id, questions[0].number);
      return '<article class="photo-item"><a href="' + link + '"><img src="' + imageUrl(r) + '" alt="' + esc(r.name) +
        '"></a><div class="photo-item-info"><a href="' + link + '"><strong>' + esc(r.name) + '</strong></a><div class="note">' +
        esc(new Date(r.receivedAt).toLocaleString()) + ' · ' + size(r.size) + '</div><div class="note">' + esc(status(r)) +
        (receipt && receipt.ocr ? ' · 已识别 ' + questions.length + ' 道题' : '') + '</div></div>' +
        '<button class="btn btn-ghost btn-sm" onclick="PhotoPage.exportBackup(\'' + r.id + '\')" ' +
        (busy ? 'disabled' : '') + '>备份此图</button>' + (r.receipts.some(function (x) { return x.state !== 'deleted'; }) ?
        '<button class="btn btn-ghost btn-sm" onclick="PhotoPage.retry(\'' + r.id + '\')" ' +
        (busy ? 'disabled' : '') + '>重试确认</button>' : '') + '</article>';
    }).join('');
    return shell('/relay','照片接收与本地备份','<div class="page-hd"><h1>照片接收与本地备份</h1><div class="acts">'+actionButtons()+'</div></div>'+alertHtml()+
      (ready && a.inbox ? '<section class="card inbox-card"><div class="card-hd"><h2>待接收照片</h2></div><div class="card-bd" id="photoInbox">正在读取…</div></section>' : '')+
      '<div class="split"><section class="card"><div class="card-hd"><h2>接收手机照片</h2><span class="tag '+(ready?'tag-green':'tag-orange')+'">'+(ready?'已连接接收服务':'接收服务待接入')+'</span></div>'+
      '<div class="card-bd"><label for="relayCode">手机上的 6 位取件码</label><div class="row mt12"><input id="relayCode" class="ipt" inputmode="numeric" maxlength="6" placeholder="请输入取件码" '+(!ready||busy?'disabled':'')+'>'+
      '<button class="btn btn-primary" onclick="PhotoPage.receive()" '+(!ready||busy?'disabled':'')+'>接收并保存</button></div>'+
      '<div class="divider"></div><h3 class="photo-subtitle">导入电脑上的照片</h3><div class="row wrap mt12">'+
      (ready ? '<button class="btn btn-primary" title="已启用 DeepSeek 时，识别文字和版面标记将用于自动分题" onclick="PhotoPage.choosePhotoForOcr()" '+(busy?'disabled':'')+'>选择照片并识别</button>' : '')+
      (ready && a.uploadPair ? '<button class="btn btn-teal" onclick="PhotoPage.pairDialog()" '+(busy?'disabled':'')+'>原题＋答题纸</button>' : '')+
      '<button class="btn btn-ghost" title="仅保存原图" onclick="PhotoPage.choosePhoto()" '+(busy?'disabled':'')+'>选择本地照片</button></div></div></section>' +
      '<section class="card"><div class="card-hd"><h2>原图如何安全保存</h2></div><div class="card-bd"><ol class="photo-steps"><li>手机上传到服务器临时区，等待指定电脑接收。</li><li>网页下载原图，检查文件大小与校验值。</li><li>写入本机照片库，再次读取并校验原图。</li><li>网页确认接收；服务器完成识别等任务后，才删除临时副本。</li></ol></div></section></div>'+
      '<section class="card mt16"><div class="card-hd"><h2>本机原图</h2><span class="sub">'+records.length+' 张 · '+size(records.reduce(function(n,r){return n+r.size;},0))+'</span></div><div class="card-bd">'+(items||'<div class="empty">本机暂无原图</div>')+'</div></section>');
  }
  async function cropFigures(original, result, forPrint) {
    var types = forPrint ? ['image', 'figure', 'chart'] : ['image', 'figure', 'chart', 'table'];
    var regions = (result.blocks || []).filter(function (block) {
      return Array.isArray(block.bbox) && block.bbox.length === 4 && block.bbox.every(Number.isFinite);
    });
    var blocks = regions.filter(function (block) { return types.includes(block.type); });
    if (!blocks.length || !(result.width > 0 && result.height > 0)) return [];
    var textRegions = forPrint ? regions.filter(function (block) {
      return !types.includes(block.type) && block.text && block.text.trim();
    }) : [];
    try { await original.decode(); } catch (error) { return []; }
    var scaleX = original.naturalWidth / result.width;
    var scaleY = original.naturalHeight / result.height;
    var figures = [];
    blocks.forEach(function (block) {
      var [left, top, right, bottom] = block.bbox;
      if (left >= right || top >= bottom) return;
      // OCR sometimes stops at a diagram's outline and leaves out adjacent labels.
      var margin = Math.max(12, Math.min(right - left, bottom - top) * (forPrint ? 0.14 : 0.08));
      var cropLeft = left - margin, cropTop = top - margin;
      var cropRight = right + margin, cropBottom = bottom + margin;
      textRegions.forEach(function (region) {
        var [x1, y1, x2, y2] = region.bbox;
        if (y1 < bottom && y2 > top) {
          if (x2 <= left) cropLeft = Math.max(cropLeft, x2);
          if (x1 >= right) cropRight = Math.min(cropRight, x1);
        }
        // A paragraph box can contain empty space beside its last line and overlap a corner label.
        var textCenter = (x1 + x2) / 2;
        if (x1 < right && x2 > left && (y2 - y1 <= 2 * margin || (textCenter >= left && textCenter <= right))) {
          if (y2 <= top) cropTop = Math.max(cropTop, y2);
          if (y1 >= bottom) cropBottom = Math.min(cropBottom, y1);
        }
      });
      var x = Math.max(0, cropLeft * scaleX);
      var y = Math.max(0, cropTop * scaleY);
      var width = Math.min(original.naturalWidth, cropRight * scaleX) - x;
      var height = Math.min(original.naturalHeight, cropBottom * scaleY) - y;
      if (width < 1 || height < 1) return;
      // A layout detection can label the entire upload as an image.
      if (forPrint && width >= original.naturalWidth * 0.95 && height >= original.naturalHeight * 0.95) return;
      var canvas = document.createElement('canvas');
      var ratio = Math.min(1, 1200 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      var drawing = canvas.getContext('2d');
      if (!drawing) return;
      drawing.drawImage(original, x, y, width, height, 0, 0, canvas.width, canvas.height);
      figures.push(canvas);
    });
    return figures;
  }

  function hasFigure(result) {
    return result.hasFigure || /如图|如[上下]图|见图/.test(result.text);
  }

  async function showFigures(panel, result) {
    var figures = await cropFigures(panel.closest('.paper').querySelector('.photo-original'), result, false);
    if (!panel.isConnected) return;
    figures.forEach(function (canvas, index) {
      canvas.className = 'photo-ocr-figure';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', '题目附图 ' + (index + 1));
      panel.appendChild(canvas);
    });
    if (!figures.length && hasFigure(result)) {
      var note = document.createElement('p');
      note.className = 'note mt12';
      note.textContent = '附图未提取';
      panel.appendChild(note);
    }
  }

  function renderMath(text) {
    if (typeof window.renderMathInElement !== 'function') return;
    window.renderMathInElement(text, {
      delimiters: [
        {left: '$$', right: '$$', display: true},
        {left: '\\[', right: '\\]', display: true},
        {left: '\\(', right: '\\)', display: false},
        {left: '$', right: '$', display: false}
      ],
      output: 'mathml',
      trust: false,
      maxExpand: 200,
      maxSize: 30,
      errorCallback: function () { text.title = '部分公式无法排版，请对照原图核对。'; }
    });
  }
  async function showOcr(panel, record, receipt, retry) {
    if (!panel.isConnected) return;
    try {
      var job = await loadOcr(record, receipt, retry);
      if (!panel.isConnected) return;
      document.getElementById('photoReceiptStatus').textContent = status(record) + ' · ' + size(record.size);
      if (job.status === 'queued' || job.status === 'running' || job.status === 'organizing') {
        panel.textContent = {
          queued: '已排队，等待识别…', running: '正在识别题干与公式…', organizing: '正在区分原题、作答和批改…'
        }[job.status];
        if (retry) pollOcr();
        setTimeout(function () { showOcr(panel, record, receipt, false); }, 1800);
      } else if (job.status === 'succeeded') {
        var questions = visibleQuestions(record, job.result);
        var question = questions.find(function (item) { return questionId(record.id, item.number) === panel.dataset.id; });
        if (!question) { panel.textContent = '题目已删除。'; return; }
        var paper = panel.closest('.paper');
        paper.querySelector('.qno').textContent = question.title;
        panel.innerHTML = (questions.length > 1 ? '<div class="row wrap photo-question-links" aria-label="同一张照片中的题目">' +
          questions.map(function (item) {
            return '<a class="btn btn-sm ' + (item === question ? 'btn-primary' : 'btn-ghost') +
              '" href="#/mistake/' + questionId(record.id, item.number) +
              '"' + (item === question ? ' aria-current="page"' : '') + '>' + esc(item.title) + '</a>';
          }).join('') + '</div>' : '') +
          (job.result.questionRecognition === 'fallback' ?
            '<p class="note">AI 分题暂不可用，已按 OCR 题号整理，请对照原图核对。</p>' : '') +
          '<div class="qtext photo-ocr-text"></div>';
        function displayWork(result) {
          if (!paper.isConnected) return;
          var work = workFor(question, result);
          var text = panel.querySelector('.photo-ocr-text');
          text.textContent = work.stem || '原题待核对';
          renderMath(text);
          var answer = paper.querySelector('.photo-student-answer');
          answer.textContent = work.answer || (work.steps ? '未识别到最终答案' : '尚未填写');
          renderMath(answer);
          for (const key of ['steps', 'teacherFeedback', 'uncertainText', 'referenceText']) {
            var field = paper.querySelector('[data-work="' + key + '"]');
            var value = work[key] ?? question[key];
            field.hidden = !value || (key === 'uncertainText' && result?.workConfirmed);
            field.lastElementChild.textContent = value || '';
            renderMath(field.lastElementChild);
          }
        }
        displayWork(savedAnalysis(receipt, question.number) || question.analysis);
        paper.querySelector('.photo-ocr-raw').textContent = question.rawText || question.text;
        paper.querySelector('.photo-ocr-source').hidden = false;
        await showFigures(panel, Object.assign({}, job.result, question));
        if (question.analysisPending && panel.isConnected) {
          paper.closest('.split').querySelector('.photo-analysis').textContent = '正在分析解题过程与错因…';
          setTimeout(function () { if (panel.isConnected) showOcr(panel, record, receipt, false); }, 1800);
          return;
        }
        if (panel.isConnected && adapter() && adapter().analysis) {
          var analysis = document.querySelector('#mistakeAnalysisBody .photo-analysis');
          var recommendations = document.querySelector('.photo-recommendations');
          var livePractice = adapter().mode === 'local-accounts';
          var sourceId = questionId(receipt.transferId, question.number);
          PhotoAnalysis.show(analysis, recommendations, panel.dataset.id, sourceId, adapter().analysis, esc, livePractice, async function (result) {
            displayWork(result);
            if (!result || JSON.stringify(savedAnalysis(receipt, question.number)) === JSON.stringify(result)) return;
            try {
              await PhotoVault.setReceipt(record.key, receipt.transferId, receipt.state, null, result, question.number);
              var current = recordFor(record.id);
              var savedReceipt = current && current.receipts.find(function (item) { return item.transferId === receipt.transferId; });
              new Set([receipt, savedReceipt].filter(Boolean)).forEach(function (item) {
                if (question.number === 1) item.analysis = result;
                else (item.questionAnalyses || (item.questionAnalyses = {}))[question.number] = result;
              });
              syncMistakes();
              if (location.hash === '#/mistakes') ctx.render();
            } catch (error) {
              if (analysis.isConnected) throw new Error('标签已保存到服务端，本机错题列表未更新。');
            }
          }, question);
        }
      } else if (job.status === 'failed') {
        panel.textContent = job.error + ' ';
        addButton('重试识别', true);
      } else {
        panel.textContent = '此照片没有服务器识别记录。';
        panel.insertAdjacentHTML('beforeend', ' ' + recognizeButton(record.id));
      }
    } catch (e) {
      if (!panel.isConnected) return;
      panel.textContent = e.message + ' ';
      if (e.status === 404 || e.status === 410) {
        panel.insertAdjacentHTML('beforeend', recognizeButton(record.id));
      } else {
        addButton('刷新识别状态', false);
      }
    }
    function addButton(label, retryJob) {
      var button = document.createElement('button');
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = label;
      button.onclick = function () { button.disabled = true; showOcr(panel, record, receipt, retryJob); };
      panel.appendChild(button);
    }
  }
  async function remove(id) {
    var record = recordFor(id);
    if (busy || !record) return;
    var receipt = latestReceipt(record);
    var questions = visibleQuestions(record, receipt && receipt.ocr);
    var question = questions.find(function (item) { return questionId(record.id, item.number) === id; });
    if (!question) return;
    var last = questions.length === 1;
    var prompt = record.pair ? '删除这组错题及本组的原题和答题纸？' :
        last ? '删除这道错题及此浏览器保存的原图？' : '确定从错题本删除这道错题？';
    if (receipt && adapter()?.mode === 'local-accounts') {
      prompt += '\n今日复习和下次分享的摘要将移除这道题。已分享的摘要需到“我的班级”更新。';
    }
    if (!window.confirm(prompt)) return;
    await run(async function () {
      if (receipt) {
        if (!adapter()?.removeMistake || adapter().userId !== record.ownerId) {
          throw new Error('请连接电脑服务并登录原账号，再删除这道错题。');
        }
        await adapter().removeMistake(id, last, receipt.transferId);
      }
      var removedPhoto = await PhotoVault.removeQuestion(record.key, question.number);
      if (removedPhoto) {
        records = records.filter(function (item) { return item.key !== record.key; });
        [record.key, record.key + ':answer'].forEach(function (key) {
          if (urls[key]) URL.revokeObjectURL(urls[key]);
          delete urls[key];
        });
      }
      ctx.afterDelete(id);
    });
  }
  // Older clients only deleted the local copy. Missing files can also mean
  // another browser, so let the student decide before retiring the record.
  function missingDetail(id, shell, message) {
    var cleanup = adapter()?.mode === 'local-accounts' ?
      '<p class="note mt12">如果已删除这道题，可以从今日复习和下次分享的摘要中移除它。</p>' +
      '<button class="btn btn-ghost mt12" data-id="' + esc(id) +
      '" onclick="PhotoPage.removeMissing(this)">从复习和摘要中移除</button>' : '';
    return shell('/mistakes', '错题详情', '<div class="card empty">' + message + cleanup + '</div>');
  }
  async function removeMissing(button) {
    if (!window.confirm('从当前账号的今日复习和下次分享的摘要中移除这道题？已分享的摘要需到“我的班级”更新。')) return;
    button.disabled = true;
    try {
      await adapter().removeMistake(button.dataset.id, false);
      ctx.toast('已从复习和下次分享的摘要中移除');
      ctx.go('/review');
    } catch (e) {
      button.disabled = false;
      ctx.toast(e.message || '未能同步删除，请重试。');
    }
  }
  function renderDetail(id, shell, layout) {
    var r = recordFor(id);
    if (!r) return missingDetail(id, shell, '此浏览器没有原图，可从备份恢复后再查看。');
    var receipt = latestReceipt(r);
    var question = visibleQuestions(r, receipt && receipt.ocr).find(function (item) { return questionId(r.id, item.number) === id; });
    if (!question) return missingDetail(id, shell, '题目不存在');
    var connected = receipt && (receipt.ocr || (adapter() && adapter().ocr));
    if (connected) {
      setTimeout(function () {
        var panel = document.getElementById('photoOcr');
        if (panel && panel.dataset.id === id && !panel.dataset.started) {
          panel.dataset.started = '1';
          showOcr(panel, r, receipt, false);
        }
      }, 0);
    }
    var analysis = savedAnalysis(receipt, question.number);
    return layout({
      id: id,
      title: question.title,
      subtitle: '照片录入 · 录入于 ' + r.receivedAt.slice(0, 10),
      notice: alertHtml(),
      remove: '<button class="btn btn-danger" data-id="' + esc(id) +
        '" onclick="PhotoPage.remove(this.dataset.id)"' + (busy ? ' disabled' : '') + '>删除错题</button>',
      question: '<div id="photoOcr" data-id="' + esc(id) + '">' +
        (connected ? '<p class="note mt8">正在读取识别状态…</p>' :
          (adapter() && adapter().upload ? recognizeButton(id) : '<p class="note mt8">识别服务未连接</p>')) + '</div>' +
        '<div class="hand"><b>我的作答</b><div class="photo-student-answer">' +
        esc(analysis?.answer || '尚未填写') + '</div>' +
        '<div data-work="steps" hidden><b>解题过程</b><div></div></div></div>' +
        '<div class="hand teacher-mark" data-work="teacherFeedback" hidden><b>教师批改</b><div></div></div>' +
        '<div class="hand" data-work="uncertainText" hidden><b>待核对笔迹</b><div></div></div>' +
        '<div class="hand" data-work="referenceText" hidden><b>参考答案与解析</b><div></div></div>' +
        '<details class="ocr photo-ocr-source" hidden><summary>OCR 原文</summary><div class="photo-ocr-raw"></div></details>' +
        '<details class="photo-source mt12"' + (connected ? '' : ' open') + '><summary>查看原图</summary>' +
        '<p id="photoReceiptStatus" class="note mt8">' + esc(status(r)) + ' · ' + size(r.size) + '</p>' +
        '<img class="photo-original mt12" src="' + imageUrl(r) + '" alt="错题原始照片"></details>' +
        (r.pair ? '<details class="photo-source mt12"><summary>查看答题纸</summary><img class="photo-original mt12" src="' +
          imageUrl(r, true) + '" alt="答题纸原图"></details>' : ''),
      practice: '<section class="card mt16"><div class="card-hd"><h2>同类真题</h2><span class="sub photo-practice-count"></span>' +
        '<div class="acts"><button class="btn btn-teal btn-sm photo-start-practice" disabled>逐题训练</button></div></div>' +
        '<div class="card-bd photo-recommendations"><p class="note">' +
        (connected ? '待分类' : '待识别') + '</p></div></section>',
      analysis: '<div class="photo-analysis"><p class="note">待识别</p></div>',
      actions: '<button class="btn btn-ghost btn-sm" onclick="go(\'/relay\')">返回照片库</button>'
    });
  }
  window.PhotoPage={init:async function(options){ctx=options;try{if(window.photoBackendReady)await window.photoBackendReady;await refresh();}catch(e){error=e.message;}ctx.render();},renderRelay:renderRelay,renderDetail:renderDetail,receive:receive,choosePhoto:choosePhoto,chooseRestore:chooseRestore,exportBackup:exportBackup,uploadTest:uploadTest,retry:async function(id){await run(async function(){var r=recordFor(id);if(!r)throw new Error('本机原图不存在，请先恢复备份。');await acknowledge(r);notice='已重新提交接收确认，请查看原图状态。';});}};
  window.PhotoPage.remove = remove;
  window.PhotoPage.removeMissing = removeMissing;
  window.PhotoPage.pairDialog = pairDialog;
  window.PhotoPage.choosePhotoForOcr = choosePhotoForOcr;
  window.PhotoPage.recognize = recognize;
  window.PhotoPage.mountInbox = function(root) {
    let previous;
    async function poll() {
      if (!root.isConnected) return;
      try {
        if (!busy && !document.hidden) {
          const a = adapter(), result = await a.inbox();
          if (!root.isConnected) return;
          if (result.ownerId !== a.userId) { location.reload(); return; }
          const signature = JSON.stringify([result.photos, result.cloudError]);
          if (signature !== previous) {
            root.replaceChildren();
            if (!result.photos.length) root.textContent = '暂无待接收照片';
            if (result.cloudError) {
              const warning = document.createElement('p');
              warning.textContent = '云端题图暂未同步：' + result.cloudError;
              root.append(warning);
            }
            for (const photo of result.photos) {
              const row = document.createElement('div'), label = document.createElement('span'), button = document.createElement('button');
              row.className = 'inbox-row';
              label.textContent = photo.name + ' · ' + size(photo.size);
              button.className = 'btn btn-primary btn-sm';
              button.textContent = '接收到错题本';
              button.onclick = () => receive(photo.photoId ? {photoId:photo.photoId} : photo.code);
              row.append(label, button); root.append(row);
            }
            previous = signature;
          }
        }
      } catch (err) { previous = undefined; root.textContent = err.message || '读取失败，稍后重试。'; }
      if (root.isConnected) setTimeout(poll, 6000);
    }
    poll();
  };
  window.PhotoPage.renderMath = renderMath;
  window.PhotoPage.workFor = workFor;
  window.PhotoPage.printContent = async function (id) {
    var photo = recordFor(id);
    var receipt = photo && latestReceipt(photo);
    var result = receipt && receipt.ocr;
    if (!result && receipt && adapter() && adapter().ocr) {
      var job = await adapter().ocr(receipt.transferId).catch(function () { return null; });
      if (job && job.status === 'succeeded') result = job.result;
    }
    if (!result) return { text: '', blocks: [], figures: [], missingFigure: false };
    var question = visibleQuestions(photo, result).find(function (item) { return questionId(photo.id, item.number) === id; });
    if (!question) return { text: '', blocks: [], figures: [], missingFigure: false };
    result = Object.assign({}, result, question);
    var original = new Image();
    original.src = imageUrl(photo);
    var figures = await cropFigures(original, result, true);
    return {
      text: workFor(question, savedAnalysis(receipt, question.number) || question.analysis).stem,
      blocks: result.blocks || [], figures: figures,
      missingFigure: !figures.length && hasFigure(result) && !(result.blocks || []).some(function (block) {
        return block.type === 'table' && block.text;
      })
    };
  };
})();
