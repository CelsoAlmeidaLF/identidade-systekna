/* ================= stk-carteira :: Program (Bootstrap) ================= */

/**
 * Classe de inicialização (Composition Root / Bootstrap) da Carteira (MVVM).
 */
class ProgramaCarteira {
  Iniciar() {
    ApresentadorPrincipalCarteira.Cofre.RegistrarEventos();

    const viewModels = [
      new CredenciaisViewModel(ApresentadorPrincipalCarteira),
      new MensagensCifradasViewModel()
    ];

    viewModels.forEach((viewModel) => viewModel.VincularEventos());
    boot();
  }
}

const ProgramaPrincipalCarteira = new ProgramaCarteira();
ProgramaPrincipalCarteira.Iniciar();
