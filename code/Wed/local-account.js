(function () {
  'use strict';

  async function request(path, body) {
    const options = { credentials: 'same-origin' };
    if (body) {
      options.method = 'POST';
      options.headers = { 'X-Math-Request': '1', 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch('/api/account' + path, options);
    if (!path && response.status === 404) return { enabled: false };
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || '账号服务暂不可用。'), { status: response.status });
    return result;
  }

  const ready = location.protocol === 'file:'
    ? Promise.resolve({ enabled: false })
    : request('').catch(() => ({ enabled: false, unavailable: true }));

  let view, challenge, timer, wechatRequest;
  let loginGeneration = 0;
  let waiting = false;
  let starting = false;
  let message = '';

  function update() {
    if (!view?.isConnected) return;
    const code = waiting ? challenge?.code || '' : '';
    const setup = view.querySelector('#lanSetup');
    setup.hidden = !challenge?.phoneSetup;
    setup.querySelector('input').value = challenge?.phoneSetup || '';
    view.querySelector('#accountLoginStatus').textContent = message;
    view.querySelector('#accountLoginCode').value = code;
    view.querySelector('#accountCopy').disabled = !code;
    view.querySelector('#accountRefresh').disabled = starting;
    if (challenge?.phoneSetup) view.querySelector('#accountLoginMode').textContent = '小程序连接方式 · 局域网电脑';
  }

  async function poll() {
    const current = challenge;
    try {
      const result = await (wechatRequest = request('/web/redeem', { code: current.code }));
      if (current !== challenge) return;
      if (result.status === 'authenticated') {
        location.reload();
        return;
      }
      timer = setTimeout(poll, current.cloudDebug ? 2000 : 1200);
    } catch (error) {
      if (current !== challenge) return;
      message = error.message;
      waiting = false;
      update();
    }
  }

  async function start() {
    if (starting) return;
    const generation = ++loginGeneration;
    clearTimeout(timer);
    challenge = null;
    waiting = true;
    starting = true;
    message = '正在获取一次性登录码…';
    update();
    try {
      const result = await (wechatRequest = request('/web/begin', {}));
      if (generation !== loginGeneration) return;
      challenge = result;
      message = '登录码有效期 2 分钟';
      timer = setTimeout(poll, 500);
    } catch (error) {
      if (generation !== loginGeneration) return;
      message = error.message;
      waiting = false;
    } finally {
      if (generation === loginGeneration) starting = false;
    }
    update();
  }

  function mount(root, autoStart = true) {
    view = root;
    root.querySelector('#accountRefresh').addEventListener('click', start);
    root.querySelector('#setupCopy').addEventListener('click', async () => {
      const input = root.querySelector('#lanSetup input');
      try { await navigator.clipboard.writeText(input.value); }
      catch { input.focus(); input.select(); }
    });
    root.querySelector('#accountCopy').addEventListener('click', async () => {
      const input = root.querySelector('#accountLoginCode');
      if (!input.value) return;
      try {
        await navigator.clipboard.writeText(input.value);
      } catch {
        input.focus();
        input.select();
      }
    });
    if (autoStart && !message) start();
    else update();
  }

  function credentialFields(creating) {
    return '<label>账号名<input name="username" required maxlength="24" autocomplete="username" autocapitalize="none" spellcheck="false"' +
      (creating ? ' placeholder="4–24 位字母、数字或下划线"' : '') + '></label>' +
      '<label>密码<input name="password" type="password" required maxlength="128"' +
      (creating ? ' placeholder="至少 12 位"' : '') + ' autocomplete="' +
      (creating ? 'new-password' : 'current-password') + '"></label>' +
      (creating ? '<label>确认密码<input name="confirmation" type="password" required maxlength="128" autocomplete="new-password"></label>' : '');
  }

  function readCredentials(form) {
    const data = new FormData(form);
    const username = data.get('username').trim();
    const password = data.get('password');
    if (data.has('confirmation') && data.get('confirmation') !== password) throw new Error('两次输入的密码不一致。');
    return { username, password };
  }

  function mountMethods(root) {
    const password = root.querySelector('[data-password-panel]');
    const wechat = root.querySelector('#localAccountLogin');
    const buttons = root.querySelectorAll('[data-login-method]');
    const form = password.querySelector('form');
    const fields = form.querySelector('[data-credential-fields]');
    const submit = form.querySelector('[type="submit"]');
    const switchMode = password.querySelector('[data-register-toggle]');
    const status = password.querySelector('[role="status"]');
    let registering = false;

    mount(wechat, false);
    function showPasswordForm() {
      const username = fields.querySelector('[name="username"]')?.value || '';
      fields.innerHTML = credentialFields(registering);
      fields.querySelector('[name="username"]').value = username;
      submit.textContent = registering ? '创建账号并登录' : '登录';
      switchMode.textContent = registering ? '返回账号密码登录' : '创建账号';
      status.textContent = '';
    }
    showPasswordForm();
    switchMode.addEventListener('click', () => {
      registering = !registering;
      showPasswordForm();
      fields.querySelector('[name="username"]').focus();
    });
    buttons.forEach(button => button.addEventListener('click', () => {
      const useWechat = button.dataset.loginMethod === 'wechat';
      if (useWechat === !wechat.hidden) return;
      password.hidden = useWechat;
      wechat.hidden = !useWechat;
      buttons.forEach(option => option.setAttribute('aria-pressed', option === button));
      if (useWechat) {
        form.querySelectorAll('input[type="password"]').forEach(input => { input.value = ''; });
        start();
      } else {
        clearTimeout(timer);
        loginGeneration++;
        challenge = null;
        waiting = starting = false;
      }
    }));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const role = form.elements.role.value;
      const controls = [...form.elements, switchMode, ...buttons];
      try {
        const login = readCredentials(form);
        controls.forEach(control => { control.disabled = true; });
        status.textContent = '正在登录…';
        // Wait for any login-cookie updates from the previous method before starting a password session.
        await Promise.allSettled([wechatRequest]);
        await request(registering ? '/web/register' : '/web/password-login', { ...login, role });
        location.reload();
      } catch (error) {
        status.textContent = error.message;
        controls.forEach(control => { control.disabled = false; });
      }
    });
  }

  let securityDialog;
  let loadingSecurity;

  async function openSecurity(notify, automatic = false) {
    if (securityDialog?.open) return;
    loadingSecurity ||= request('/web/details', {}).finally(() => { loadingSecurity = null; });
    try {
      const details = await loadingSecurity;
      if (!securityDialog?.open && (!automatic || details.prompt)) showSecurity(details, automatic, notify);
    } catch (error) {
      if (!automatic) notify(error.message);
    }
  }

  function showSecurity(details, automatic, notify) {
    const dialog = document.createElement('dialog');
    securityDialog = dialog;
    dialog.className = 'account-security';
    dialog.setAttribute('aria-labelledby', 'accountSecurityTitle');
    const settingPassword = !details.username;
    const binding = !details.wechatBound;
    const title = settingPassword ? '设置账号名和密码' : binding ? '绑定微信' : '账号安全';
    dialog.innerHTML = '<h2 id="accountSecurityTitle">' + title + '</h2>' +
      (settingPassword ? '<form class="credential-form">' + credentialFields(true) +
        '<button class="btn btn-primary" type="submit">保存账号名和密码</button></form>' : '') +
      (binding ? '<button class="btn btn-primary" data-bind-start>获取微信绑定码</button>' +
        '<section data-bind-code hidden><p>将绑定码发到手机，在小程序「登录网页版」选择「云端微信」，粘贴并确认绑定。</p>' +
        '<div class="binding-code"><input readonly aria-label="微信绑定码"><button class="btn btn-ghost" data-bind-copy>复制</button></div></section>' : '') +
      (!binding && !settingPassword ? '<p data-account-name></p><p>微信已绑定</p>' : '') +
      '<p class="account-feedback" role="status"></p>' +
      '<button class="btn btn-ghost" data-close>' + (automatic ? '稍后' : '关闭') + '</button>';

    const status = dialog.querySelector('[role="status"]');
    const close = dialog.querySelector('[data-close]');
    const name = dialog.querySelector('[data-account-name]');
    if (name) name.textContent = '账号名：' + details.username;
    let bindTimer;
    let busy = false;
    dialog.addEventListener('close', () => {
      clearTimeout(bindTimer);
      if (securityDialog === dialog) securityDialog = null;
      dialog.remove();
    });
    async function dismiss() {
      if (busy) return;
      if (!automatic) { dialog.close(); return; }
      busy = close.disabled = true;
      try {
        await request('/web/dismiss-prompt', {});
        dialog.close();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = close.disabled = false;
      }
    }
    close.addEventListener('click', dismiss);
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });

    const form = dialog.querySelector('form');
    if (form) form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      const submit = form.querySelector('[type="submit"]');
      try {
        const login = readCredentials(form);
        busy = close.disabled = submit.disabled = true;
        await request('/web/set-password', login);
        dialog.close();
        notify('已设置账号名和密码');
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = close.disabled = submit.disabled = false;
      }
    });

    const startBinding = dialog.querySelector('[data-bind-start]');
    if (startBinding) {
      const section = dialog.querySelector('[data-bind-code]');
      const input = section.querySelector('input');
      section.querySelector('[data-bind-copy]').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(input.value); }
        catch { input.focus(); input.select(); }
      });
      async function checkBinding(code) {
        if (!dialog.open || busy) {
          if (dialog.open) bindTimer = setTimeout(() => checkBinding(code), 1500);
          return;
        }
        try {
          const result = await request('/web/bind/finish', { code });
          if (!dialog.open) return;
          if (result.status === 'bound') {
            dialog.close();
            notify('微信已绑定');
          } else {
            bindTimer = setTimeout(() => checkBinding(code), 1500);
          }
        } catch (error) {
          if (!dialog.open) return;
          status.textContent = error.message;
          startBinding.disabled = false;
          section.hidden = true;
        }
      }
      startBinding.addEventListener('click', async () => {
        startBinding.disabled = true;
        try {
          const result = await request('/web/bind/begin', {});
          if (!dialog.open) return;
          input.value = result.code;
          section.hidden = false;
          status.textContent = '绑定码 2 分钟内有效。';
          checkBinding(result.code);
        } catch (error) {
          status.textContent = error.message;
          startBinding.disabled = false;
        }
      });
    }
    document.body.append(dialog);
    dialog.showModal();
  }

  function mountDemo(root) {
    const buttons = root.querySelectorAll('button[data-profile]');
    const status = root.querySelector('[role="status"]');
    buttons.forEach(button => button.addEventListener('click', async () => {
      buttons.forEach(option => { option.disabled = true; });
      status.textContent = '正在进入班级演示…';
      try {
        const result = await request('/web/demo-login', { profile: button.dataset.profile });
        location.replace(result.role === 'teacher' ? '#/teacher' : '#/classroom');
        location.reload();
      } catch (error) {
        status.textContent = error.message;
        buttons.forEach(option => { option.disabled = false; });
      }
    }));
  }

  window.LocalAccount = { ready, mount, mountDemo, mountMethods, openSecurity, current: () => request(''), logout: () => request('/web/logout', {}),
    classroom: packet => request('/web/classroom', packet) };
})();
