(function () {
  'use strict';
  window.photoBackendReady = (async function () {
    if (location.protocol === 'file:') return;
    try {
      var response = await fetch('/api/session', { credentials: 'same-origin' });
      if (!response.ok) return;
      var session = await response.json();
      if (!['local-demo', 'local-accounts'].includes(session.mode) || !session.userId) return;
      async function post(path, data, headers) {
        var result = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: Object.assign({'X-Math-Request':'1'}, headers), body: data });
        var json = await result.json();
        if (!result.ok) throw new Error(json.error || '服务器请求失败。');
        return json;
      }
      window.PhotoTransferAdapter = {
        userId: session.userId,
        inbox: () => post('/api/transfers/inbox', '{}', {'Content-Type':'application/json'}),
        mode: session.mode,
        removeMistake: async function (mistakeId, wholePhoto, transferId) {
          try {
            var result = await post('/api/mistakes/remove',
              JSON.stringify({ownerId: session.userId, mistakeId, wholePhoto, transferId}), {'Content-Type':'application/json'});
            if (!result.removed) throw new Error('未能同步删除，请重试。');
          } catch (error) {
            if (error instanceof TypeError) throw new Error('未收到删除确认，请检查电脑服务后重试。');
            throw error;
          }
        },
        analysis: async function (id, changes) {
          var path = '/api/photos/' + encodeURIComponent(id) + '/analysis';
          if (changes) return post(path, JSON.stringify(changes), {'Content-Type':'application/json'});
          var response = await fetch(path, {credentials:'same-origin'});
          var result = await response.json();
          if (!response.ok) throw new Error(result.error || '无法读取分析结果。');
          return result;
        },
        ocr: async function (id) {
          var response = await fetch('/api/photos/' + encodeURIComponent(id) + '/ocr', {credentials:'same-origin'});
          var result = await response.json();
          if (!response.ok) throw Object.assign(new Error(result.error || '无法读取识别结果。'), {status: response.status});
          return result;
        },
        retryOcr: function (id) {
          return post('/api/photos/' + encodeURIComponent(id) + '/ocr/retry', '{}', {'Content-Type':'application/json'});
        },
        upload: function (file) { return post('/api/photos', file, {'Content-Type':file.type || 'application/octet-stream','X-File-Name':encodeURIComponent(file.name)}); },
        uploadPair: function (blob) { return post('/api/photos/pair', blob, {'Content-Type':blob.type}); },
        claim: async function (code) {
          var packet = await post('/api/transfers/claim', JSON.stringify(typeof code === 'object' ? code : {code:code}), {'Content-Type':'application/json'});
          packet.blob = new Blob([Uint8Array.from(atob(packet.base64),function(c){return c.charCodeAt(0);})]);
          delete packet.base64;
          return packet;
        },
        acknowledge: function (receipt) { return post('/api/transfers/acknowledge',JSON.stringify(receipt),{'Content-Type':'application/json'}); }
      };
    } catch (e) { /* Static-only preview keeps local import and backup available. */ }
  })();
})();
