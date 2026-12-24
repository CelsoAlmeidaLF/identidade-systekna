/* ================= stk-carteira :: Camada de Apresentação :: CredenciaisViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelos comandos da aba Credenciais e barra de ações principal.
 */
class CredenciaisViewModel {
  constructor(apresentador) {
    this._Apresentador = apresentador;
  }

  VincularEventos() {
    $('#dockAdd').onclick = () => this.botaoAdicionar_click();
    $('#dockShow').onclick = () => this.botaoApresentar_click();
    $('#cList').onclick = (evento) => this.listaCredenciais_click(evento);
    $('#cList').addEventListener('keydown', (evento) => this.listaCredenciais_keydown(evento));
  }

  botaoAdicionar_click() {
    this._Apresentador.AbrirMenuAcoes();
  }

  botaoApresentar_click() {
    this._Apresentador.AbrirApresentacaoCredencial(null);
  }

  listaCredenciais_click(evento) {
    if (this._Apresentador.CopiarDidDoCartao(evento)) return;

    const botaoCancelar = evento.target.closest('[data-idcancel]');
    if (botaoCancelar) {
      this._Apresentador.CancelarPedidoIdentidade(Number(botaoCancelar.dataset.idcancel));
      return;
    }

    const botaoCredencial = evento.target.closest('[data-cid]');
    if (botaoCredencial) {
      this._Apresentador.VisualizarCredencial(botaoCredencial.dataset.cid);
    }
  }

  listaCredenciais_keydown(evento) {
    if (evento.target.closest('[data-copydid]')) {
      this._Apresentador.CopiarDidDoCartao(evento);
    }
  }
}
