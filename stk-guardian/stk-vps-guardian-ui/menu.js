'use strict';
/* Menu como na STK Wallet SSI: no computador o botão de três linhas recolhe o menu para ícones;
   até 960px abre uma gaveta com as mesmas telas, e a barra inferior continua no lugar. */
(function () {
  function $(id) { return document.getElementById(id); }
  var app = $('app'), toggle = $('menu-toggle'), sidebar = $('sidebar'), drawer = $('drawer'), overlay = $('sidebar-overlay'), content = $('content');
  var narrow = window.matchMedia('(max-width: 960px)');
  var open = false, collapsed = false;

  drawer.prepend(sidebar.querySelector('nav').cloneNode(true));

  function draw() {
    var mobile = narrow.matches;
    open = open && mobile;
    sidebar.parentNode.classList.toggle('sidebar-collapsed', collapsed);
    sidebar.querySelectorAll('.nav-item').forEach(function (a) {
      if (collapsed && !mobile) a.title = a.textContent.trim(); else a.removeAttribute('title');
    });
    drawer.classList.toggle('mobile-open', open);
    overlay.hidden = !open;
    content.inert = open;
    toggle.setAttribute('aria-expanded', String(mobile ? open : !collapsed));
    toggle.setAttribute('aria-controls', mobile ? 'drawer' : 'sidebar');
    toggle.querySelector('use').setAttribute('href', mobile ? (open ? '#i-close' : '#i-menu') : (collapsed ? '#i-indent' : '#i-menu'));
  }

  function close() { open = false; draw(); }

  toggle.addEventListener('click', function () {
    if (!narrow.matches) { collapsed = !collapsed; draw(); return; }
    open = !open;
    draw();
    if (open) (drawer.querySelector('[aria-current]') || drawer.querySelector('a')).focus();
  });
  drawer.addEventListener('click', function (ev) {
    var link = ev.target.closest('a');
    if (!link) return;
    close();
    /* Tela já aberta: não há troca de rota para levar o foco. */
    if (link.getAttribute('aria-current')) toggle.focus();
  });
  $('drawer-theme').addEventListener('click', function () { app.querySelector('.header [data-theme-toggle]').click(); });
  overlay.addEventListener('click', function () { close(); toggle.focus(); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || !open) return;
    ev.preventDefault();
    close();
    toggle.focus();
  });
  window.addEventListener('hashchange', close);
  narrow.addEventListener('change', draw);
  /* Sessão encerrada com a gaveta aberta: ela não volta aberta no próximo acesso. */
  new MutationObserver(function () { if (app.hidden) close(); }).observe(app, { attributes: true, attributeFilter: ['hidden'] });
  draw();
})();
