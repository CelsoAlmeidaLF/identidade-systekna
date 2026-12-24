'use strict';
/* O painel abre no tema claro original. Aqui só se reaplica, antes do desenho, o escuro escolhido
   no botão de tema. Único uso de localStorage no painel. */
(function () {
  try {
    if (localStorage.getItem('guardian-tema') !== 'dark') return;
    document.documentElement.setAttribute('data-theme', 'dark');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#111a2c');
  } catch (e) { /* armazenamento bloqueado: segue no claro */ }
})();
