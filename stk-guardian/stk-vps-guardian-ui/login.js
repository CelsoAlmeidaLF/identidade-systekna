'use strict';
/* Entrada em duas etapas, cadastro do MFA, recuperação e as 12 palavras. Senhas, códigos, chave do MFA e
   palavras ficam só na memória desta página e são apagados ao sair de cada etapa. */
window.GuardianLogin = function (ui) {
  var G = window.Guardian, Kit = window.GuardianKit, API = '/api/v2/admin';
  var $ = ui.$, note = ui.note, busy = ui.busy;
  var step = 'password', words = null, positions = [], inPanel = false;
  var STEPS = {
    password: ['Entrar', 'Acesso dos operadores da Systekna.', 'username'],
    mfa: ['Código do autenticador', 'Digite os 6 números que o aplicativo mostra agora.', 'totp'],
    enroll: ['Cadastrar o autenticador', 'Esta conta ainda não tem o segundo fator. São três passos.', 'enroll-code'],
    lost: ['Perdi o celular', 'Sua senha já foi conferida. Digite as 12 palavras para cadastrar um autenticador novo.', 'lost-words'],
    recover: ['Esqueci a senha', 'Precisa das 12 palavras e do código do aplicativo autenticador.', 'rec-username']
  };
  var SECRETS = ['password', 'totp', 'enroll-code', 'lost-words', 'rec-words', 'rec-code', 'rec-password', 'rec-repeat'];

  function setEye(button, visible) {
    $(button.getAttribute('aria-controls')).type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    button.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
    button.replaceChildren(ui.icon(visible ? 'eye-off' : 'eye'));
  }
  var eyes = Array.from(document.querySelectorAll('[data-eye]'));
  eyes.forEach(function (button) {
    button.addEventListener('click', function () { setEye(button, button.getAttribute('aria-pressed') !== 'true'); });
  });

  function wipeEnroll() {
    $('enroll-key').textContent = '';
    var canvas = $('enroll-qr');
    canvas.width = canvas.width; /* limpa o desenho */
  }

  function show(name, message, tone) {
    step = name;
    document.querySelectorAll('[data-step]').forEach(function (form) { form.hidden = form.dataset.step !== name; });
    $('h-login').textContent = STEPS[name][0];
    $('login-sub').textContent = STEPS[name][1];
    SECRETS.forEach(function (id) { $(id).value = ''; });
    eyes.forEach(function (button) { setEye(button, false); });
    if (name !== 'enroll') wipeEnroll();
    note('login-msg', message || '', tone);
    if (name === 'password') ($('username').value ? $('password') : $('username')).focus();
    else $(STEPS[name][2]).focus();
  }

  /* Envia e mostra o erro na própria etapa. Devolve null se não deu certo. */
  async function send(button, path, body, method) {
    var current = step;
    busy(button, true);
    note('login-msg', '');
    try {
      var data = await G.request(method || 'POST', API + path, { body: body, timeout: 20000 });
      ui.setOnline(true);
      return current === step ? (data || {}) : null;
    } catch (e) {
      if (e.network) ui.setOnline(false);
      if (current !== step) return null;
      if (e.code === 'login_expired' || e.code === 'wrong_step') show('password', e.message, 'warn');
      else note('login-msg', e.status === 401 || e.status === 400 ? e.message : ui.errorText(e));
      return null;
    } finally {
      busy(button, false);
    }
  }

  function submit(form, handler) {
    $(form).addEventListener('submit', function (ev) { ev.preventDefault(); handler(); });
  }

  function code(id) {
    var value = $(id).value.replace(/\s/g, '');
    if (/^\d{6}$/.test(value)) return value;
    note('login-msg', 'Digite o código de 6 dígitos.');
    $(id).focus();
    return null;
  }

  /* Segunda etapa que o servidor pediu. */
  function next(pending) {
    if (pending.next === 'enroll') {
      show('enroll');
      $('enroll-key').textContent = pending.secret.match(/.{1,4}/g).join(' ');
      Kit.drawQr($('enroll-qr'), pending.otpauth_uri);
    } else {
      show('mfa');
    }
  }

  function signedIn(session) {
    var fresh = session.words;
    delete session.words;
    show('password');
    ui.enter(session);
    if (fresh) openWords(fresh, false);
  }

  submit('login-form', async function () {
    var username = $('username').value.trim(), password = $('password').value;
    if (!username || !password) { note('login-msg', 'Preencha usuário e senha.'); return; }
    var pending = await send('login-submit', '/session', { username: username, password: password });
    if (pending) next(pending);
  });

  submit('mfa-form', async function () {
    var value = code('totp');
    if (!value) return;
    var session = await send('mfa-submit', '/session/mfa', { totp_code: value });
    if (session) signedIn(session); else $('totp').select();
  });

  submit('enroll-form', async function () {
    var value = code('enroll-code');
    if (!value) return;
    var session = await send('enroll-submit', '/session/enroll', { totp_code: value });
    if (session) signedIn(session); else $('enroll-code').select();
  });

  function phrase(id) {
    var list = $(id).value.toLowerCase().split(/\s+/).filter(Boolean);
    if (list.length === 12) return list.join(' ');
    note('login-msg', 'São 12 palavras. Você digitou ' + list.length + '.');
    $(id).focus();
    return null;
  }

  submit('lost-form', async function () {
    var text = phrase('lost-words');
    if (!text) return;
    var pending = await send('lost-submit', '/session/lost-phone', { words: text });
    if (pending) next(pending);
  });

  submit('recover-form', async function () {
    var username = $('rec-username').value.trim();
    if (!username) { note('login-msg', 'Preencha o usuário.'); $('rec-username').focus(); return; }
    var text = phrase('rec-words');
    var value = text && code('rec-code');
    if (!value) return;
    var password = $('rec-password').value;
    if (password.length < 12) { note('login-msg', 'A senha nova precisa de pelo menos 12 caracteres.'); $('rec-password').focus(); return; }
    if (password !== $('rec-repeat').value) { note('login-msg', 'As duas senhas novas não são iguais.'); $('rec-repeat').focus(); return; }
    var session = await send('recover-submit', '/session/recover',
      { username: username, words: text, totp_code: value, new_password: password });
    if (session) signedIn(session);
  });

  $('forgot').addEventListener('click', function () {
    var username = $('username').value.trim();
    show('recover');
    $('rec-username').value = username;
    if (username) $('rec-words').focus();
  });
  $('lost').addEventListener('click', function () { show('lost'); });
  document.querySelectorAll('[data-back]').forEach(function (button) {
    button.addEventListener('click', function () {
      var target = button.dataset.back;
      if (target === 'password' && step !== 'recover') {
        G.request('DELETE', API + '/session/pending').catch(function () { /* o pendente vence sozinho */ });
      }
      show(target);
    });
  });

  /* ---------- As 12 palavras ---------- */
  function wordsPhase(name) {
    $('words-ask').hidden = name !== 'ask';
    $('words-show').hidden = name !== 'show';
  }

  function openWords(list, panel) {
    words = list;
    inPanel = panel;
    $('words-list').replaceChildren.apply($('words-list'),
      list.map(function (word) { return ui.el('li', word); }));
    var random = crypto.getRandomValues(new Uint32Array(3));
    var pool = list.map(function (_, i) { return i; });
    positions = Array.from(random, function (n) { return pool.splice(n % pool.length, 1)[0]; })
      .sort(function (a, b) { return a - b; });
    positions.forEach(function (position, i) {
      $('check-label-' + i).textContent = 'Palavra número ' + (position + 1);
      $('check-' + i).value = '';
    });
    $('words-discard').hidden = !panel;
    note('words-msg', '');
    wordsPhase('show');
    if (!$('words').open) $('words').showModal();
    $('words-title').focus();
  }

  function closeWords() {
    words = null;
    inPanel = false;
    $('words-list').replaceChildren();
    ['check-0', 'check-1', 'check-2', 'words-code'].forEach(function (id) { $(id).value = ''; });
    note('words-msg', '');
    if ($('words').open) $('words').close();
  }

  function askNewWords() {
    words = null;
    inPanel = true;
    note('words-msg', '');
    $('words-code').value = '';
    wordsPhase('ask');
    $('words').showModal();
    $('words-code').focus();
  }

  submit('words-ask', async function () {
    var value = $('words-code').value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) { note('words-msg', 'Digite o código de 6 dígitos.'); return; }
    busy('words-generate', true);
    note('words-msg', '');
    try {
      var data = await ui.call('POST', '/recovery-words', { body: { totp_code: value }, timeout: 20000 });
      openWords(data.words, true);
    } catch (e) {
      if (e.status !== -1) note('words-msg', e.code === 'invalid_code' ? e.message : ui.errorText(e));
    } finally {
      busy('words-generate', false);
    }
  });

  $('words-pdf').addEventListener('click', async function () {
    if (!words) return;
    try {
      await Kit.downloadSheet(ui.user(), words);
      note('words-msg', 'PDF baixado. Imprima, guarde e apague o arquivo.', 'up');
    } catch (e) {
      note('words-msg', 'Não foi possível gerar o PDF. Anote as palavras no papel.');
    }
  });

  submit('words-show', async function () {
    if (!words) return;
    var wrong = positions.findIndex(function (position, i) {
      return $('check-' + i).value.trim().toLowerCase() !== words[position];
    });
    if (wrong >= 0) {
      note('words-msg', 'A palavra número ' + (positions[wrong] + 1) + ' não confere com a lista acima.');
      $('check-' + wrong).focus();
      return;
    }
    busy('words-confirm', true);
    try {
      await ui.call('POST', '/recovery-words/confirm', { body: {} });
      closeWords();
      ui.confirmed();
    } catch (e) {
      if (e.status !== -1) note('words-msg', 'As palavras ainda não foram ativadas. ' + ui.errorText(e));
    } finally {
      busy('words-confirm', false);
    }
  });

  $('words-discard').addEventListener('click', function () {
    closeWords();
    ui.discarded();
  });
  $('words-cancel').addEventListener('click', closeWords);
  /* Esc não descarta palavras que ainda não foram confirmadas. */
  $('words').addEventListener('cancel', function (ev) { if (words) ev.preventDefault(); });
  $('words').addEventListener('close', function () {
    if (words && ui.user()) $('words').showModal();
  });
  window.addEventListener('beforeunload', function (ev) {
    if (words) { ev.preventDefault(); ev.returnValue = ''; }
  });

  return {
    reset: function (message) {
      closeWords();
      show('password', message, 'warn');
    },
    askNewWords: askNewWords,
    focus: function () { $(STEPS[step][2]).focus(); }
  };
};
