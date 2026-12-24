/* ================= stk-governanca :: Program (Bootstrap) ================= */

/**
 * Classe de inicialização (Composition Root / Bootstrap) da Governança (MVVM).
 */
class ProgramaGovernanca {
  Iniciar() {
    const viewModels = [
      new FilaViewModel(ApresentadorPrincipalGovernanca),
      new VerificacaoViewModel(ApresentadorPrincipalGovernanca, governancaContainer),
      new RotacaoChaveViewModel(ApresentadorPrincipalGovernanca),
      new EmissoresConfiaveisViewModel(ApresentadorPrincipalGovernanca),
      new GuardianViewModel(governancaContainer)
    ];

    viewModels.forEach((viewModel) => viewModel.VincularEventos());
    boot();
  }
}

const ProgramaPrincipalGovernanca = new ProgramaGovernanca();
ProgramaPrincipalGovernanca.Iniciar();
