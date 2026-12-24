'use strict';
/* Painel do Guardian 2.0. Dado do servidor entra na página somente por textContent/value. */
(function () {
  var G = window.Guardian;
  var API = '/api/v2/admin';
  var HEARTBEAT_MS = 8000;          /* com 5 s de espera, a queda aparece em até 13 s */
  var HEARTBEAT_TIMEOUT_MS = 5000;
  /* Sem confirmação dentro deste prazo nada fica verde. */
  var CONFIRM_MS = HEARTBEAT_MS + HEARTBEAT_TIMEOUT_MS + 1000;
  var IDLE_LIMIT_MS = 30 * 60000;   /* igual à sessão parada do serviço */
  var HEX64 = /^[0-9a-f]{64}$/;
  var DID = /^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]{30,}$/;
  var VIEWS = ['visao', 'registros', 'registrar', 'clientes', 'acessos'];

  var state = {
    user: null, gen: 0, view: null, online: true, lastDataAt: null, status: null,
    lastAuthAt: 0, lastInputAt: 0, lastStatusAt: 0, cursors: [null], next: null,
    detail: null, revoking: null, pendingSeal: null, credSaved: false,
    health: null, shownConfirmed: false, verification: null, pendingRevocation: false
  };

  function $(id) { return document.getElementById(id); }

  /* Cada lista tem uma fila própria: só a resposta do pedido mais novo vai para a tela. */
  var requests = {};
  function latest(key) {
    var mine = requests[key] = (requests[key] || 0) + 1;
    return function () { return mine === requests[key]; };
  }

  /* O que o serviço disse por último sobre emitir, datado pelo início do pedido. */
  function confirm(ready, ledgerStatus, startedAt) {
    if (state.health && state.health.startedAt > startedAt) return;
    state.health = { ready: ready, ledger: ledgerStatus, startedAt: startedAt, at: Date.now() };
  }

  function confirmed() {
    return state.online && !!state.health && Date.now() - state.health.at < CONFIRM_MS;
  }

  function el(tag, text, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'i');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  function show(value) {
    if (value === null || value === undefined || value === '') return '-';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  function when(iso) {
    var d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? d.toLocaleString('pt-BR') : '-';
  }

  var TONE_ICON = { up: 'check', down: 'x', warn: 'alert', info: 'info' };

  /* Aviso com ícone e texto. Sem texto, limpa. */
  function note(id, text, tone) {
    var box = $(id);
    box.replaceChildren();
    if (!text) return;
    var n = el('div', undefined, 'notice tone-' + (tone || 'down'));
    n.append(icon(TONE_ICON[tone || 'down']), el('span', text));
    box.append(n);
  }

  function errorText(e) {
    if (e.network) return 'Sem conexão com o serviço. Nada foi confirmado; o que você digitou continua aqui.';
    if (e.status === 429) return 'Pedidos demais. Aguarde ' + (/^\d+$/.test(e.retryAfter || '') ? e.retryAfter + ' s' : 'um pouco') + ' e tente de novo.';
    if (e.status === 413) return 'O pedido passou do tamanho aceito pelo serviço.';
    var base = e.message || 'O serviço recusou o pedido.';
    return base + ' (código ' + e.status + (e.code ? ', ' + e.code : '') + ')';
  }

  /* ---------- Conexão ---------- */
  function setOnline(online) {
    var was = state.online;
    state.online = online;
    $('app').classList.toggle('is-stale', !online);
    if (online) {
      note('offline', '');
    } else if (was) {
      note('offline', 'Sem conexão. ' + (state.lastDataAt
        ? 'Último dado recebido às ' + state.lastDataAt.toLocaleTimeString('pt-BR') + '. O que está na tela é antigo.'
        : 'Nenhum dado foi recebido ainda.'), 'warn');
      $('offline').firstChild.firstChild.replaceWith(icon('wifi-off'));
    }
    if (online !== was) renderStatus();
    return !was && online;
  }

  /* Chamada autenticada: atualiza conexão, hora do último dado e trata 401. */
  async function call(method, path, options) {
    var gen = state.gen;
    try {
      var data = await G.request(method, API + path, options);
      if (gen !== state.gen) throw new G.ApiError(-1, 'stale', '');
      state.lastAuthAt = Date.now();
      state.lastDataAt = new Date();
      setOnline(true);
      return data;
    } catch (e) {
      if (gen !== state.gen) throw new G.ApiError(-1, 'stale', '');
      if (e.network) setOnline(false);
      else if (e.status === 401) { toLogin('Sua sessão terminou. Entre novamente.'); throw new G.ApiError(-1, 'stale', ''); }
      else setOnline(true);
      throw e;
    }
  }

  function ignore(e) { return e && e.status === -1; }

  /* Batimento pela rota pública de saúde, sem cookie: não prolonga a sessão. */
  async function heartbeat() {
    var startedAt = Date.now();
    try {
      var health;
      try {
        health = await G.request('GET', '/health/ready', { anonymous: true, timeout: HEARTBEAT_TIMEOUT_MS });
      } catch (e) {
        if (e.network) { setOnline(false); return; }
        health = null; /* respondeu (ex.: 429): está no ar, mas não confirma nada */
      }
      var back = setOnline(true);
      if (health && health.status) confirm(health.status === 'ready', health.ledger_status, startedAt);
      if (!state.user) { if (back && !$('login-view').hidden) resume(); return; }
      renderStatus();
      var s = state.status;
      if (back) load();
      else if (state.view === 'clientes' && state.pendingRevocation) loadClients();
      else if (state.view === 'visao' && state.health && (!s || !s.ledger ||
               state.health.ready !== s.issuing_enabled || state.health.ledger !== s.ledger.status)) loadStatus();
    } finally {
      setTimeout(heartbeat, HEARTBEAT_MS);
    }
  }

  /* A confirmação vence mesmo sem resposta nenhuma. */
  setInterval(function () {
    if (confirmed() !== state.shownConfirmed) renderStatus();
  }, 1000);

  setInterval(function () {
    if (!state.user) return;
    var now = Date.now();
    if (now - state.lastAuthAt > IDLE_LIMIT_MS) {
      G.request('DELETE', API + '/session').catch(function () {});
      toLogin('Sessão encerrada após 30 minutos sem uso. Entre novamente.');
    } else if (state.online && state.view === 'visao' && !document.hidden &&
               now - state.lastInputAt < 60000 && now - state.lastStatusAt > 30000) {
      loadStatus();
    }
  }, 5000);

  /* ---------- Sessão ---------- */
  function toLogin(message, explicit) {
    state.gen++;
    state.user = null; state.status = null; state.view = null; state.detail = null; state.revoking = null;
    state.cursors = [null]; state.next = null; state.lastDataAt = null; state.health = null;
    state.verification = null; state.pendingRevocation = false;
    G.setCsrf(null);
    wipeCredential();
    ['detail', 'revoke', 'cred'].forEach(function (id) { if ($(id).open) $(id).close(); });
    ['seals-body', 'history-body', 'clients-body', 'audit-body', 'detail-fields', 'seal-result'].forEach(function (id) { $(id).replaceChildren(); });
    ['global-msg', 'overview-msg', 'seals-msg', 'history-msg', 'clients-msg', 'audit-msg', 'search-msg', 'seal-msg', 'client-msg'].forEach(function (id) { note(id, ''); });
    $('seal-result').hidden = true;
    renderStatus();
    if (explicit) {
      ['search-form', 'seal-form', 'client-form', 'login-form', 'recover-form'].forEach(function (id) { $(id).reset(); });
      state.pendingSeal = null;
      $('file-msg').textContent = '';
    }
    $('words-banner').hidden = true; $('words-card').hidden = true;
    $('app').hidden = true;
    $('login-view').hidden = false;
    login.reset(message);
  }

  function enter(session) {
    state.gen++;
    state.user = session.username;
    state.lastAuthAt = state.lastInputAt = Date.now();
    G.setCsrf(session.csrf_token);
    $('who').textContent = show(session.username);
    note('login-msg', '');
    setWords(session.recovery_words === true);
    $('login-view').hidden = true;
    $('app').hidden = false;
    route(true);
    if (state.view !== 'visao') loadStatus();
  }

  async function resume() {
    var gen = state.gen;
    try {
      var session = await G.request('GET', API + '/session');
      if (gen === state.gen && !state.user) enter(session);
    } catch (e) {
      if (e.network) setOnline(false);
      else if (e.status !== 401) note('login-msg', errorText(e));
    }
  }

  function setWords(has) {
    $('words-banner').hidden = has;
    $('words-card').hidden = !has;
  }

  var login = window.GuardianLogin({
    $: $, el: el, icon: icon, note: note, busy: busy, call: call, enter: enter,
    errorText: errorText, setOnline: setOnline,
    user: function () { return state.user; },
    confirmed: function () {
      setWords(true);
      note('global-msg', 'Pronto: as 12 palavras estão ativas.', 'up');
    },
    discarded: function () { note('global-msg', 'Palavras novas descartadas. Nada mudou.', 'info'); }
  });
  document.querySelectorAll('[data-new-words]').forEach(function (b) {
    b.addEventListener('click', login.askNewWords);
  });

  $('logout').addEventListener('click', async function () {
    try {
      await call('DELETE', '/session');
      toLogin('Você saiu.', true);
    } catch (e) {
      if (!ignore(e)) note('global-msg', 'Não foi possível sair: a sessão continua aberta no serviço. ' + errorText(e));
    }
  });

  function busy(id, on) {
    var b = $(id);
    b.disabled = on;
    b.setAttribute('aria-busy', String(on));
  }

  /* ---------- Telas ---------- */
  function route(force) {
    if (!state.user) return;
    var name = location.hash.replace('#/', '');
    if (VIEWS.indexOf(name) < 0) name = 'visao';
    if (!force && name === state.view) return;
    state.view = name;
    document.querySelectorAll('[data-view]').forEach(function (s) { s.hidden = s.dataset.view !== name; });
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      if (a.dataset.nav === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    note('global-msg', '');
    $('h-' + name).focus({ preventScroll: true });
    window.scrollTo(0, 0);
    load();
  }

  function load() {
    if (state.view === 'visao') loadStatus();
    else if (state.view === 'registros') { loadSeals(); loadHistory(); }
    else if (state.view === 'clientes') loadClients();
    else if (state.view === 'acessos') loadAudit();
  }

  window.addEventListener('hashchange', function () { route(false); });
  $('skip').addEventListener('click', function (ev) {
    ev.preventDefault();
    if (state.user) $('content').focus(); else login.focus();
  });
  ['pointerdown', 'keydown', 'pointermove', 'wheel'].forEach(function (type) {
    document.addEventListener(type, function () { state.lastInputAt = Date.now(); }, { passive: true });
  });

  /* ---------- Visão geral ---------- */
  var LEDGER = {
    intact: ['up', 'check', 'Livro íntegro'],
    diverged: ['down', 'x', 'Livro divergente'],
    not_initialized: ['warn', 'alert', 'Livro não iniciado'],
    unavailable: ['down', 'alert', 'Livro indisponível']
  };
  var CHECKPOINT = {
    match: ['up', 'Confere'], behind: ['up', 'Atrás do livro (aceito)'], mismatch: ['down', 'Não confere'],
    missing: ['down', 'Ausente'], write_failed: ['down', 'Falha ao gravar'], not_configured: ['down', 'Não configurado']
  };
  var REASONS = { up: 'check', down: 'x', warn: 'alert' };

  function kpi(id, value, tone, sub) {
    var box = $(id);
    box.replaceChildren();
    box.className = 'kpi-value' + (tone && state.online ? ' tone-' + tone : '');
    if (tone) box.append(icon(REASONS[tone]));
    box.append(el('span', value));
    $(id + '-sub').textContent = sub || '';
  }

  function renderStatus() {
    var s = state.status || {};
    var l = s.ledger || {};
    var sure = confirmed();
    state.shownConfirmed = sure;
    var health = state.health;
    /* Entre o estado lido e a saúde vale o pior: basta um dizer que parou. */
    if (health && health.ledger && health.ledger !== 'intact' && (!l.status || l.status === 'intact')) l = { status: health.ledger };
    var stopped = s.issuing_enabled === false || (!!health && health.ready === false);
    var info = LEDGER[l.status] || ['info', 'help', '-'];
    var tone = info[0] === 'up' && (!sure || stopped) ? 'warn' : info[0];
    /* O resultado da última verificação também não fica verde sem confirmação. */
    var v = state.verification;
    if (v) {
      var vt = v.tone === 'up' && (!sure || stopped) ? 'warn' : v.tone;
      if (vt !== v.shown) { note('overview-msg', v.text, vt); v.shown = vt; }
    }
    var card = $('ledger-card');
    card.className = 'card state' + (state.online && tone !== 'info' ? ' tone-' + tone : '');
    var text = el('div');
    text.append(el('span', state.online ? 'Estado medido do livro' : 'Estado na última leitura (antigo)', 'small dim'));
    text.append(el('strong', l.status ? info[2] : '-'));
    if (l.message) text.append(el('p', l.message));
    if (l.status === 'diverged') {
      text.append(el('p', 'Primeiro registro divergente: ' + show(l.first_divergent_sequence)));
      text.append(el('p', 'Motivo: ' + show(l.reason_code)));
      text.append(el('p', 'A emissão está parada e a consulta continua. Ela só volta depois de reiniciar o serviço com o livro correto.'));
    }
    if (l.status === 'unavailable') text.append(el('p', 'A emissão está parada. Com o banco de volta, ela retorna depois que o livro inteiro for conferido.'));
    if (l.status === 'not_initialized') text.append(el('p', 'Sem o comando iniciar-livro o serviço não emite selos.'));
    text.append(el('p', 'Última verificação: ' + when(l.last_verified_at_utc) +
      (typeof l.duration_ms === 'number' ? ' (' + l.duration_ms + ' ms)' : ''), 'small dim'));
    card.replaceChildren(icon(tone === 'warn' && info[0] === 'up' ? 'alert' : info[1]), text);

    if (stopped) kpi('k-issuing', 'Parada', 'down');
    else if (s.issuing_enabled !== true) kpi('k-issuing', '-');
    else if (sure) kpi('k-issuing', 'Ligada', 'up');
    else kpi('k-issuing', 'Sem confirmação', 'warn');
    var c = CHECKPOINT[l.checkpoint_status];
    kpi('k-checkpoint', c ? c[1] : '-', c ? (c[0] === 'up' && (!sure || stopped) ? 'warn' : c[0]) : null,
      typeof l.checkpoint_sequence === 'number' ? 'Até o registro ' + l.checkpoint_sequence : '');
    kpi('k-records', show(l.records));
    kpi('k-head', show(s.head_hash));
    kpi('k-clients', show(s.clients_active));
    kpi('k-key', show(s.active_key_id));
    kpi('k-time', state.status && state.statusAt ? state.statusAt.toLocaleTimeString('pt-BR') : '-', null,
      s.server_time_utc ? 'Horário do Guardian: ' + when(s.server_time_utc) : '');
    var info = $('service-info');
    info.replaceChildren();
    if (state.status) info.append('Serviço ', el('span', show(s.service_id), 'mono'), ' | ',
      el('span', show(s.guardian_did), 'mono'), ' | versão ' + show(s.version));
  }

  async function loadStatus() {
    var startedAt = state.lastStatusAt = Date.now();
    var fresh = latest('status');
    try {
      var status = await call('GET', '/status', { timeout: 10000 });
      if (!fresh()) return;
      confirm(status.issuing_enabled === true, (status.ledger || {}).status, startedAt);
      state.status = status;
      state.statusAt = new Date();
      state.verification = null;
      note('overview-msg', '');
      renderStatus();
    } catch (e) {
      if (!fresh()) return;
      if (!ignore(e) && !e.network) {
        state.status = null;
        state.verification = null;
        renderStatus();
        note('overview-msg', 'Não foi possível ler o estado. ' + errorText(e));
      }
    }
  }

  $('refresh').addEventListener('click', loadStatus);

  $('verify-ledger').addEventListener('click', async function () {
    busy('verify-ledger', true);
    state.verification = null;
    note('overview-msg', 'Verificando o livro inteiro...', 'info');
    try {
      var result = await call('POST', '/ledger/verify', { timeout: 90000 });
      latest('status'); /* leituras pedidas antes da verificação ficaram velhas */
      if (state.status) state.status.ledger = result; else state.status = { ledger: result };
      renderStatus();
      await loadStatus();
      var info = LEDGER[result.status];
      state.verification = {
        text: 'Verificação concluída às ' + new Date().toLocaleTimeString('pt-BR') + ': ' +
          (info ? info[2].toLowerCase() : 'resultado desconhecido') + '.',
        tone: info ? info[0] : 'warn'
      };
      renderStatus();
    } catch (e) {
      if (!ignore(e)) note('overview-msg', 'A verificação não foi confirmada. ' + errorText(e));
    } finally {
      busy('verify-ledger', false);
    }
  });

  /* ---------- Tabelas ---------- */
  function row(body, labels, cells) {
    var tr = el('tr');
    cells.forEach(function (cell, i) {
      var td = el('td');
      td.dataset.label = labels[i];
      if (cell instanceof Node) td.append(cell); else td.textContent = show(cell);
      /* Só texto comprido pode quebrar no meio; palavra curta fica inteira. */
      if (!(cell instanceof Node) && td.textContent.length > 24) td.className = 'long';
      tr.append(td);
    });
    body.append(tr);
  }

  function emptyRow(body, text, span) {
    var tr = el('tr');
    var td = el('td', text, 'empty dim');
    td.colSpan = span;
    tr.append(td);
    body.replaceChildren(tr);
  }

  function action(label, iconName, handler, cls, name) {
    var b = el('button', undefined, 'btn ' + (cls || ''));
    b.type = 'button';
    b.append(icon(iconName), el('span', label));
    if (name) b.setAttribute('aria-label', label + ' ' + name);
    b.addEventListener('click', handler);
    return b;
  }

  function badge(tone, text) {
    var b = el('span', undefined, 'badge tone-' + tone);
    b.append(icon(TONE_ICON[tone]), el('span', text));
    return b;
  }

  /* ---------- Registros ---------- */
  var SEAL_COLS = ['Sequência', 'Protocolo', 'Horário do Guardian', 'Origem', 'Ações'];

  function origin(value) {
    return value === 'client' ? 'Cliente' : value === 'operator' ? 'Operador' : show(value);
  }

  async function loadSeals() {
    var fresh = latest('seals');
    var body = $('seals-body');
    var before = state.cursors[state.cursors.length - 1];
    note('seals-msg', '');
    $('older').disabled = true; $('newer').disabled = true;
    if (!body.children.length) emptyRow(body, 'Carregando...', 5);
    try {
      var data = await call('GET', '/seals?limit=20' + (before === null ? '' : '&before=' + encodeURIComponent(before)));
      if (!fresh()) return;
      var items = data.items || [];
      body.replaceChildren();
      items.forEach(function (seal) {
        var p = seal.payload || {};
        row(body, SEAL_COLS, [p.ledger_sequence, p.protocol_id, when(p.issued_at_utc), origin(p.origin),
          action('Ver', 'search', function () { openDetail(seal, false); }, '', show(p.protocol_id))]);
      });
      if (!items.length) emptyRow(body, 'Nenhum selo emitido.', 5);
      state.next = data.next_before === undefined ? null : data.next_before;
    } catch (e) {
      if (ignore(e) || !fresh()) return;
      if (!e.network) { body.replaceChildren(); note('seals-msg', 'Não foi possível listar os selos. ' + errorText(e)); }
      else note('seals-msg', 'Sem conexão: a lista não foi atualizada.', 'warn');
    }
    $('older').disabled = state.next === null;
    $('newer').disabled = state.cursors.length < 2;
  }

  $('older').addEventListener('click', function () {
    if (state.next === null) return;
    state.cursors.push(state.next); state.next = null;
    $('seals-body').replaceChildren();
    loadSeals();
  });
  $('newer').addEventListener('click', function () {
    if (state.cursors.length < 2) return;
    state.cursors.pop(); state.next = null;
    $('seals-body').replaceChildren();
    loadSeals();
  });

  /* Registro v1: o selo pode vir solto ou dentro de "seal"/"payload". */
  function v1Parts(record) {
    var seal = (record && (record.seal || record.payload)) || record || {};
    return { seal: record && record.seal ? record.seal : record, f: seal };
  }

  async function loadHistory() {
    var fresh = latest('history');
    var body = $('history-body');
    var cols = ['Sequência', 'Protocolo', 'Horário', 'Assinatura', 'Ações'];
    try {
      var data = await call('GET', '/history');
      if (!fresh()) return;
      var items = data.items || [];
      body.replaceChildren();
      items.forEach(function (record) {
        var f = v1Parts(record).f;
        row(body, cols, [f.ledger_sequence !== undefined ? f.ledger_sequence : record.sequence, f.protocol_id,
          when(f.issued_at_utc), badge('warn', 'Não verificável'),
          action('Ver', 'search', function () { openDetail(record, true); }, '', show(f.protocol_id))]);
      });
      if (!items.length) emptyRow(body, 'Não há registros da versão 1.', 5);
      var check = function (v) { return v === true ? 'confere' : v === false ? 'NÃO confere' : '-'; };
      note('history-msg', items.length
        ? 'Hash dos registros: ' + check(data.record_hash_ok) + '. Encadeamento: ' + check(data.chain_ok) +
          '. Assinatura não verificável: a chave pública desses registros não foi localizada.'
        : '', data.record_hash_ok === false || data.chain_ok === false ? 'down' : 'warn');
    } catch (e) {
      if (!ignore(e) && fresh()) note('history-msg', 'Não foi possível ler o histórico. ' + errorText(e), e.network ? 'warn' : 'down');
    }
  }

  $('search-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var id = $('protocol').value.trim().toUpperCase();
    if (!/^VG-\d{8}-[0-9A-F]{1,32}$/.test(id)) {
      $('protocol').setAttribute('aria-invalid', 'true');
      note('search-msg', 'Protocolo no formato VG-AAAAMMDD- seguido de letras de A a F e números.');
      return;
    }
    $('protocol').removeAttribute('aria-invalid');
    note('search-msg', '');
    var fresh = latest('search');
    try {
      var data = await call('GET', '/seals/' + encodeURIComponent(id));
      if (!fresh()) return;
      openDetail(data.legacy ? data.record : data, !!data.legacy);
    } catch (e) {
      if (!ignore(e) && fresh()) note('search-msg', e.status === 404 ? 'Nenhum selo com esse protocolo.' : errorText(e));
    }
  });

  /* ---------- Detalhe, download e verificação ---------- */
  function openDetail(data, legacy) {
    var fields = [];
    var target;
    if (legacy) {
      target = v1Parts(data).seal;
      Object.keys(data).forEach(function (k) {
        if (k === 'seal' || k === 'payload') Object.keys(data[k] || {}).forEach(function (j) { fields.push([j, data[k][j]]); });
        else fields.push([k, data[k]]);
      });
    } else {
      target = data;
      var p = data.payload || {};
      Object.keys(p).forEach(function (k) { fields.push([k, p[k]]); });
      fields.push(['record_hash', data.record_hash], ['signature_b64', data.signature_b64]);
    }
    state.detail = { json: data, verify: target, legacy: legacy, name: (legacy ? v1Parts(data).f : data.payload || {}).protocol_id };
    $('detail-title').textContent = legacy ? 'Registro da versão 1' : 'Selo';
    note('detail-note', legacy ? 'Assinatura não verificável: a chave pública deste registro não foi localizada.' : '', 'warn');
    note('detail-result', '');
    var dl = $('detail-fields');
    dl.replaceChildren();
    fields.forEach(function (f) { dl.append(el('dt', f[0]), el('dd', show(f[1]), /sha256|hash|signature|nonce|did|key|_id$/i.test(f[0]) ? 'mono' : undefined)); });
    $('detail').showModal();
    $('detail').scrollTop = 0;
  }

  $('detail-close').addEventListener('click', function () { $('detail').close(); });

  $('detail-download').addEventListener('click', function () {
    if (!state.detail) return;
    var url = URL.createObjectURL(new Blob([JSON.stringify(state.detail.json, null, 2)], { type: 'application/json' }));
    var a = el('a');
    a.href = url;
    a.download = 'selo-' + String(state.detail.name || 'sem-protocolo').replace(/[^A-Za-z0-9-]/g, '_').slice(0, 64) + '.json';
    $('detail').append(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  var CHECK_NAMES = { format: 'formato', record_hash: 'hash do registro', signature: 'assinatura', in_ledger: 'presença no livro' };
  var CHECK_VALUES = { pass: 'passou', fail: 'falhou', not_checked: 'não conferido' };

  $('detail-verify').addEventListener('click', async function () {
    var current = state.detail;
    if (!current) return;
    busy('detail-verify', true);
    note('detail-result', 'Verificando...', 'info');
    try {
      var r = await G.request('POST', '/api/v2/guardian/seals/verify', { body: current.verify, timeout: 30000 });
      if (state.detail !== current) return;
      var head = r.result === 'valid' ? ['up', 'Selo válido.'] : r.result === 'invalid' ? ['down', 'Selo inválido.']
        : r.result === 'not_verifiable' ? ['warn', 'Selo não verificável.'] : ['warn', 'Resultado desconhecido.'];
      var checks = Object.keys(r.checks || {}).map(function (k) {
        return (CHECK_NAMES[k] || k) + ': ' + (CHECK_VALUES[r.checks[k]] || show(r.checks[k]));
      }).join('; ');
      note('detail-result', head[1] + (checks ? ' ' + checks + '.' : '') + (r.message ? ' ' + r.message : ''), head[0]);
    } catch (e) {
      if (e.network) setOnline(false);
      if (state.detail === current) note('detail-result', 'A verificação não foi feita. ' + errorText(e));
    } finally {
      busy('detail-verify', false);
    }
  });

  /* ---------- Registrar hash ---------- */
  var MAX_FILE = 512 * 1024 * 1024;

  $('file').addEventListener('change', async function () {
    var file = this.files[0];
    var msg = $('file-msg');
    msg.textContent = '';
    if (!file) return;
    /* Um arquivo novo invalida o hash anterior, mesmo que o cálculo falhe. */
    $('h-env').value = '';
    if (file.size > MAX_FILE) { msg.textContent = 'Arquivo acima de 512 MB: calcule o hash fora do navegador e digite.'; return; }
    if (!window.crypto || !crypto.subtle) { msg.textContent = 'Este navegador só calcula o hash em conexão segura (https).'; return; }
    msg.textContent = 'Calculando...';
    busy('seal-submit', true);
    try {
      var digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      if ($('file').files[0] !== file) return;
      $('h-env').value = Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      msg.textContent = 'Hash calculado neste navegador. O arquivo não foi enviado.';
    } catch (e) {
      msg.textContent = 'Não foi possível ler o arquivo.';
    } finally {
      busy('seal-submit', false);
    }
  });

  function newNonce() {
    var bytes = crypto.getRandomValues(new Uint8Array(24));
    return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  $('seal-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var values = {};
    var bad = null;
    [['h-env', 'envelope_sha256', true], ['h-vc', 'vc_sha256', false], ['h-cert', 'certificate_sha256', false]].forEach(function (f) {
      var v = $(f[0]).value.trim().toLowerCase();
      var ok = v ? HEX64.test(v) : !f[2];
      if (ok) $(f[0]).removeAttribute('aria-invalid');
      else { $(f[0]).setAttribute('aria-invalid', 'true'); bad = bad || f[0]; }
      values[f[1]] = v || null;
    });
    $('seal-result').hidden = true;
    if (bad) { note('seal-msg', 'Hash inválido: são 64 caracteres hexadecimais (0 a 9, a a f).'); $(bad).focus(); return; }
    /* Repetir o mesmo pedido após falha usa o mesmo nonce: o serviço não emite em dobro. */
    var key = JSON.stringify(values);
    if (!state.pendingSeal || state.pendingSeal.key !== key) state.pendingSeal = { key: key, nonce: newNonce() };
    values.nonce = state.pendingSeal.nonce;
    busy('seal-submit', true);
    note('seal-msg', '');
    try {
      var seal = await call('POST', '/seals', { body: values, timeout: 20000 });
      var p = seal.payload || {};
      state.pendingSeal = null;
      var box = $('seal-result');
      box.replaceChildren(el('h2', 'Selo emitido'), el('p', show(p.protocol_id), 'mono break'),
        el('p', 'Registro ' + show(p.ledger_sequence) + ', horário do Guardian ' + when(p.issued_at_utc), 'small dim'),
        action('Ver, baixar e verificar', 'search', function () { openDetail(seal, false); }));
      box.hidden = false;
      $('seal-form').reset();
      $('file-msg').textContent = '';
      note('seal-msg', 'Selo emitido com o protocolo ' + show(p.protocol_id) + '.', 'up');
    } catch (e) {
      if (ignore(e)) return;
      var text = errorText(e);
      if (e.network) text = 'Sem resposta: não dá para saber se o selo foi emitido. Confira em Registros ou tente de novo (não emite em dobro).';
      else if (e.status === 409) text = 'Este pedido já tinha sido recebido. Confira em Registros. ' + text;
      else if (e.status === 503) text = 'Emissão parada: nada foi emitido. ' + text;
      note('seal-msg', text);
    } finally {
      busy('seal-submit', false);
    }
  });

  /* ---------- Clientes ---------- */
  async function loadClients() {
    var fresh = latest('clients');
    var body = $('clients-body');
    var cols = ['Nome', 'did:key', 'Situação', 'Criado em', 'Último uso', 'Ações'];
    try {
      var data = await call('GET', '/clients');
      if (!fresh()) return;
      var items = data.items || [];
      state.pendingRevocation = items.some(function (c) { return c.status === 'revocation_pending'; });
      body.replaceChildren();
      items.forEach(function (c) {
        var status = c.status === 'active' ? badge('up', 'Ativa')
          : c.status === 'revoked' ? badge('down', 'Revogada em ' + when(c.revoked_at_utc))
          : c.status === 'revocation_pending' ? badge('warn', 'Revogação pendente de gravação') : '-';
        var act = c.status === 'active' || c.status === 'revocation_pending' ? action('Revogar', 'ban', function () { askRevoke(c); }, 'btn-danger', show(c.name)) : '-';
        row(body, cols, [c.name, c.client_did, status, when(c.created_at_utc), when(c.last_used_at_utc), act]);
      });
      if (!items.length) emptyRow(body, 'Nenhum cliente cadastrado.', 6);
      note('clients-msg', '');
    } catch (e) {
      if (!ignore(e) && fresh()) note('clients-msg', 'Não foi possível listar os clientes. ' + errorText(e), e.network ? 'warn' : 'down');
    }
  }

  $('client-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var body = { name: $('c-name').value.trim(), client_did: $('c-did').value.trim() };
    var badName = !body.name, badDid = !DID.test(body.client_did);
    $('c-name').setAttribute('aria-invalid', String(badName));
    $('c-did').setAttribute('aria-invalid', String(badDid));
    if (badName || badDid) {
      note('client-msg', badName ? 'Informe o nome do cliente.' : 'did:key inválido: esperado did:key:z6Mk... (chave Ed25519).');
      $(badName ? 'c-name' : 'c-did').focus();
      return;
    }
    busy('client-submit', true);
    note('client-msg', '');
    try {
      var item = await call('POST', '/clients', { body: body });
      $('client-form').reset();
      $('c-name').removeAttribute('aria-invalid'); $('c-did').removeAttribute('aria-invalid');
      if (item.credential) {
        state.credSaved = false;
        $('cred-value').value = item.credential;
        note('cred-msg', '');
        $('cred').showModal();
        $('cred-copy').focus();
      } else {
        note('client-msg', 'Cliente cadastrado, mas o serviço não devolveu a credencial. Revogue e cadastre de novo.');
      }
      loadClients();
    } catch (e) {
      if (!ignore(e)) note('client-msg', (e.network ? 'Sem resposta: confira a lista antes de tentar de novo. ' : '') + errorText(e));
    } finally {
      busy('client-submit', false);
    }
  });

  function wipeCredential() {
    state.credSaved = true;
    $('cred-value').value = '';
  }

  $('cred-copy').addEventListener('click', async function () {
    try {
      await navigator.clipboard.writeText($('cred-value').value);
      note('cred-msg', 'Copiada. Cole em um local seguro antes de fechar.', 'up');
    } catch (e) {
      $('cred-value').select();
      note('cred-msg', 'Não foi possível copiar sozinho. O texto está selecionado: use Ctrl+C.', 'warn');
    }
  });
  $('cred-done').addEventListener('click', function () {
    wipeCredential();
    $('cred').close();
    $('c-name').focus();
  });
  /* Esc não descarta a credencial antes da confirmação. */
  $('cred').addEventListener('cancel', function (ev) { ev.preventDefault(); });
  $('cred').addEventListener('close', function () {
    if (!state.credSaved && state.user && $('cred-value').value) $('cred').showModal();
  });

  function askRevoke(client) {
    state.revoking = client;
    $('revoke-name').textContent = show(client.name);
    $('revoke-id').textContent = show(client.credential_id);
    note('revoke-msg', '');
    $('revoke').showModal();
    $('revoke-cancel').focus();
  }

  $('revoke-cancel').addEventListener('click', function () { $('revoke').close(); });
  $('revoke-ok').addEventListener('click', async function () {
    var client = state.revoking;
    if (!client) return;
    busy('revoke-ok', true);
    try {
      await call('POST', '/clients/' + encodeURIComponent(client.credential_id) + '/revoke');
      $('revoke').close();
      note('global-msg', 'Credencial de "' + show(client.name) + '" revogada.', 'up');
      $('h-clientes').focus();
      loadClients();
    } catch (e) {
      if (!ignore(e)) {
        note('revoke-msg', 'A revogação não foi confirmada. ' + errorText(e));
        loadClients(); /* a lista mostra o que ficou pendente */
      }
    } finally {
      busy('revoke-ok', false);
    }
  });

  /* ---------- Acessos ---------- */
  async function loadAudit() {
    var fresh = latest('audit');
    var body = $('audit-body');
    var cols = ['Quando', 'Quem', 'Ação', 'Alvo', 'Resultado', 'IP'];
    try {
      var data = await call('GET', '/audit?limit=' + encodeURIComponent($('limit').value));
      if (!fresh()) return;
      var items = data.items || [];
      body.replaceChildren();
      items.forEach(function (a) {
        row(body, cols, [when(a.at_utc), a.actor, a.action, a.target, a.result, a.remote_ip]);
      });
      if (!items.length) emptyRow(body, 'Nenhum acesso registrado.', 6);
      note('audit-msg', '');
    } catch (e) {
      if (!ignore(e) && fresh()) note('audit-msg', 'Não foi possível ler os acessos. ' + errorText(e), e.network ? 'warn' : 'down');
    }
  }
  $('limit').addEventListener('change', loadAudit);

  /* ---------- Tema ---------- */
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var root = document.documentElement;
      var dark = root.getAttribute('data-theme') !== 'dark';
      if (dark) root.setAttribute('data-theme', 'dark'); else root.removeAttribute('data-theme');
      document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#111a2c' : '#168a5b');
      try { localStorage.setItem('guardian-tema', dark ? 'dark' : 'light'); } catch (e) { /* sem armazenamento: vale só nesta aba */ }
    });
  });

  renderStatus();
  $('login-view').hidden = false;
  $('username').focus();
  resume();
  setTimeout(heartbeat, HEARTBEAT_MS);
})();
