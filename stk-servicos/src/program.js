/* ================= stk-servicos :: Program (Bootstrap) ================= */

/**
 * Classe de inicialização (Composition Root / Bootstrap) do módulo Serviços (MVVM).
 */
class ProgramaServico {
  Iniciar() {
    const viewModels = [
      new PainelServicoViewModel(),
      new CrachasViewModel(),
      new PortaoAcessoViewModel(),
      new GuardianServicoViewModel()
    ];

    viewModels.forEach((viewModel) => viewModel.VincularEventos());
    boot();
  }
}

const ProgramaPrincipalServico = new ProgramaServico();
ProgramaPrincipalServico.Iniciar();
