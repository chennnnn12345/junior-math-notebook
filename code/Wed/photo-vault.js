/* Local original-photo store. No network calls and no server-delete side effects. */
(function () {
  'use strict';
  var MAX_IMAGE = 20 * 1024 * 1024, MAX_BACKUP = 100 * 1024 * 1024;
  var PAIR = 'application/x-math-photo-pair';
  var database;
  function fail(message) { throw new Error(message); }
  function open() {
    if (database) return database;
    database = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('此浏览器无法保存本地照片，请使用 Chrome 或 Edge 的普通窗口。')); return; }
      var req = indexedDB.open('math-original-photos-v1', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('photos', { keyPath: 'key' }); };
      req.onsuccess = function () {
        req.result.onversionchange = function () { req.result.close(); database = null; };
        resolve(req.result);
      };
      req.onerror = function () { database = null; reject(new Error('无法打开本地照片库。请检查浏览器存储权限。')); };
      req.onblocked = function () { reject(new Error('照片库正在被其他页面使用，请关闭旧页面后重试。')); };
    });
    return database;
  }
  async function transaction(mode, run) {
    var db = await open();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('photos', mode), result;
      tx.oncomplete = function () { resolve(result); };
      tx.onerror = tx.onabort = function () {
        reject(new Error(tx.error && tx.error.name === 'QuotaExceededError' ? '本地空间不足，照片未保存。请释放空间后重试；尚未确认服务器删除。' : '本地保存未完成，请重试；尚未确认服务器删除。'));
      };
      try { run(tx.objectStore('photos'), function (value) { result = value; }); }
      catch (e) { tx.abort(); reject(e); }
    });
  }
  async function digest(blob) {
    if (!window.crypto || !crypto.subtle) fail('当前地址不支持照片校验，请使用 localhost 或 HTTPS 打开网页。');
    var bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function imageType(blob) {
    if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_IMAGE) fail('请选择不超过 20 MB 的 JPG、PNG 或 WebP 照片。');
    var b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
    if ([137,80,78,71,13,10,26,10].every(function (n,i) { return b[i] === n; })) return 'image/png';
    if (String.fromCharCode.apply(null,b.slice(0,4)) === 'RIFF' && String.fromCharCode.apply(null,b.slice(8,12)) === 'WEBP') return 'image/webp';
    fail('文件内容不是支持的 JPG、PNG 或 WebP 图片。');
  }
  function ownerKey(owner) {
    if (typeof owner !== 'string' || !owner || owner.length > 200) fail('缺少当前账号，无法确定照片归属。');
    return owner;
  }
  function get(key) {
    return transaction('readonly', function (store, done) {
      var req = store.get(key); req.onsuccess = function () { done(req.result); };
    });
  }
  async function list(owner) {
    ownerKey(owner);
    var all = await transaction('readonly', function (store, done) {
      var req = store.getAll(); req.onsuccess = function () { done(req.result); };
    });
    return all.filter(function (r) { return r.ownerId === owner; }).sort(function (a,b) { return b.receivedAt.localeCompare(a.receivedAt); });
  }
  async function verify(record) {
    if (!record || record.blob.size !== record.size || await digest(record.blob) !== record.sha256) fail('本地原图校验失败，未向服务器确认删除。请重新接收或从备份恢复。');
    return record;
  }
  // The four-byte big-endian boundary and both originals share a checksum and receipt.
  async function pairInfo(blob) {
    if (blob.size < 6 || blob.size > 4 + 2 * MAX_IMAGE) fail('双图文件大小无效。');
    var split = 4 + new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0);
    var first = blob.slice(4, split), second = blob.slice(split);
    var types = await Promise.all([imageType(first), imageType(second)]);
    var hashes = await Promise.all([digest(first), digest(second)]);
    if (hashes[0] === hashes[1]) fail('原题和答题纸不能是同一张图片。');
    return {split:split, types:types, hashes:hashes};
  }
  async function savePair(first, second, owner) {
    await Promise.all([imageType(first), imageType(second)]);
    var length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, first.size);
    var blob = new Blob([length, first, second], {type:PAIR});
    return save(blob, {name:first.name + ' · 答题纸'}, owner);
  }
  async function save(blob, meta, owner) {
    ownerKey(owner);
    var pair = blob.type === PAIR ? await pairInfo(blob) : null;
    var mime = pair ? PAIR : await imageType(blob), hash = await digest(blob);
    if (meta.sha256 && meta.sha256 !== hash) fail('下载照片的校验值不一致，未保存、未确认删除，请重新下载。');
    if (meta.byteLength != null && meta.byteLength !== blob.size) fail('下载照片不完整，未保存、未确认删除，请重新下载。');
    var key = owner + ':' + hash;
    await transaction('readwrite', function (store) {
      var req = store.get(key);
      req.onsuccess = function () {
        var record = req.result || {
          key: key, id: 'local-' + hash, ownerId: owner, sha256: hash, size: blob.size,
          mime: mime, pair: pair, name: String(meta.name || '错题照片').slice(0,200),
          receivedAt: new Date().toISOString(), blob: blob.slice(0,blob.size,mime), receipts: []
        };
        if (meta.transferId && !record.receipts.some(function (r) { return r.transferId === meta.transferId; })) {
          record.receipts.push({ transferId: meta.transferId, state: 'pending', updatedAt: new Date().toISOString() });
        }
        store.put(record);
      };
    });
    // A committed transaction is followed by a fresh read and byte-level checksum.
    return verify(await get(key));
  }
  async function setReceipt(key, transferId, state, ocr, analysis, questionNumber = 1) {
    return transaction('readwrite', function (store) {
      var req=store.get(key); req.onsuccess=function () {
        var r=req.result;
        if (!r) { store.transaction.abort(); return; }
        r.receipts.forEach(function (item) {
          if (item.transferId !== transferId) return;
          if (item.state !== 'deleted') item.state = state;
          if (ocr) item.ocr = ocr;
          if (analysis && questionNumber === 1) item.analysis = analysis;
          else if (analysis) (item.questionAnalyses || (item.questionAnalyses = {}))[questionNumber] = analysis;
          item.updatedAt = new Date().toISOString();
        });
        store.put(r);
      };
    });
  }
  function removeQuestion(key, number) {
    return transaction('readwrite', function (store, done) {
      var request = store.get(key);
      request.onsuccess = function () {
        var record = request.result;
        if (!record) { done(true); return; }
        var receipt = record.receipts[record.receipts.length - 1];
        var questions = receipt && receipt.ocr && receipt.ocr.questions || [{number: 1}];
        var removed = new Set(record.removedQuestions || []);
        removed.add(number);
        var last = questions.every(function (question) { return removed.has(question.number); });
        if (last) store.delete(key);
        else {
          record.removedQuestions = Array.from(removed);
          store.put(record);
        }
        done(last);
      };
    });
  }
  function remove(owner, sha256) {
    var key = ownerKey(owner) + ':' + sha256;
    return transaction('readwrite', function (store) {
      store.delete(key);
    });
  }
  function asDataUrl(blob) {
    return new Promise(function (resolve,reject) { var reader=new FileReader(); reader.onload=function(){resolve(reader.result);}; reader.onerror=function(){reject(new Error('读取照片失败。'));}; reader.readAsDataURL(blob); });
  }
  async function backup(owner, id) {
    var records=(await list(owner)).filter(function(r){return !id || r.id===id;}), total=records.reduce(function(n,r){return n+r.size;},0);
    if(!records.length) fail('本机还没有可备份的原图。');
    if(total > 70*1024*1024) fail('原图总量超过 70 MB，请使用每张照片旁的“备份此图”分别导出。当前照片仍保留在本机。');
    var photos=[];
    for(var record of records) {
      await verify(record);
      photos.push({name:record.name,receivedAt:record.receivedAt,sha256:record.sha256,byteLength:record.size,dataUrl:await asDataUrl(record.blob)});
    }
    return new Blob([JSON.stringify({format:'math-original-photo-backup',version:1,createdAt:new Date().toISOString(),photos:photos})],{type:'application/json'});
  }
  async function restore(file, owner) {
    ownerKey(owner);
    if(!file || file.size>MAX_BACKUP) fail('备份文件不能超过 100 MB。');
    var pack;
    try { pack=JSON.parse(await file.text()); } catch(e) { fail('无法读取备份：文件不是有效的 JSON 备份包。'); }
    if(!pack || pack.format!=='math-original-photo-backup' || pack.version!==1 || !Array.isArray(pack.photos) || !pack.photos.length || pack.photos.length>500) fail('备份格式或版本不受支持，现有照片未改变。');
    var staged=[], seen=new Set();
    // Validate every image before the single atomic write; never trust backup IDs or receipts.
    for(var p of pack.photos) {
      if(!p || !/^[a-f0-9]{64}$/.test(p.sha256) || typeof p.name!=='string' || p.name.length>200 || !Number.isInteger(p.byteLength) || p.byteLength<1 || p.byteLength>2*MAX_IMAGE+4 || typeof p.dataUrl!=='string' || !/^data:(image\/(png|jpeg|webp)|application\/x-math-photo-pair);base64,[A-Za-z0-9+/]*={0,2}$/.test(p.dataUrl)) fail('备份内有无效图片记录，现有照片未改变。');
      var raw;
      try { raw=atob(p.dataUrl.split(',')[1]); } catch(e) { fail('备份内图片无法解码，现有照片未改变。'); }
      var blob=new Blob([Uint8Array.from(raw,function(c){return c.charCodeAt(0);})]);
      var pair=p.dataUrl.startsWith('data:'+PAIR+';') ? await pairInfo(blob) : null;
      var mime=pair ? PAIR : await imageType(blob), hash=await digest(blob);
      if(hash!==p.sha256 || blob.size!==p.byteLength) fail('备份内图片校验失败，现有照片未改变。');
      if(seen.has(hash)) continue;
      seen.add(hash);
      staged.push({key:owner+':'+hash,id:'local-'+hash,ownerId:owner,sha256:hash,size:blob.size,mime:mime,pair:pair,name:p.name,receivedAt:typeof p.receivedAt==='string' && !isNaN(Date.parse(p.receivedAt))?new Date(p.receivedAt).toISOString():new Date().toISOString(),blob:blob.slice(0,blob.size,mime),receipts:[]});
    }
    var added=0, duplicates=0;
    await transaction('readwrite',function(store) {
      staged.forEach(function(record) {var req=store.get(record.key); req.onsuccess=function(){if(req.result){duplicates++;}else{store.put(record);added++;}};});
    });
    for(var record of staged) await verify(await get(record.key));
    return {added:added,duplicates:duplicates};
  }
  window.PhotoVault={list:list,save:save,savePair:savePair,verify:verify,setReceipt:setReceipt,backup:backup,restore:restore,remove:remove,removeQuestion:removeQuestion};
})();
