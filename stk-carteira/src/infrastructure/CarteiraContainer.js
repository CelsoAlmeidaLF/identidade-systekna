/* ================= stk-carteira :: Camada de Infraestrutura :: Composition Root (Factory Pattern) ================= */

/**
 * Container de Injeção de Dependências (Factory Pattern) da Carteira.
 */
class ContainerCarteira {
  static Criar() {
    const adaptadorCriptografia = new WebCryptoAdapter();
    const repositorioCofre = new IndexedDbVaultRepository(
      DB,
      adaptadorCriptografia,
      () => ses.vaultKey
    );
    const adaptadorFila = new FirestoreFilaAdapter();
    const salvarItemCarteira = new CasoUsoSalvarItemCarteira(
      repositorioCofre,
      adaptadorCriptografia,
      eventBus
    );
    const servicoIdentidades = new ServicoIdentidadesCarteira(salvarItemCarteira);
    const sincronizarFilas = new CasoUsoSincronizarFilas(
      servicoIdentidades,
      salvarItemCarteira,
      repositorioCofre
    );

    return Object.freeze({
      Criptografia: adaptadorCriptografia,
      Repositorio: repositorioCofre,
      Fila: adaptadorFila,
      BarramentoEventos: eventBus,
      CarregarCarteira: new CasoUsoCarregarCarteira(repositorioCofre, eventBus),
      SalvarItemCarteira: salvarItemCarteira,
      SolicitarIdentidade: new CasoUsoSolicitarIdentidade(eventBus),
      ValidarCartaoServico: new CasoUsoValidarCartaoServico(),
      ServicoIdentidades: servicoIdentidades,
      SincronizarFilas: sincronizarFilas,
      EnvelopeEnvc: new EnvelopeEnvcUseCase()
    });
  }
}

const ContainerPrincipalCarteira = ContainerCarteira.Criar();
