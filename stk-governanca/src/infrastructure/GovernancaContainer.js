/* ================= stk-governanca :: Camada de Infraestrutura :: Composition Root (Factory Pattern) ================= */

/**
 * Container de Injeção de Dependências (Factory Pattern) da Governança.
 */
class ContainerGovernanca {
  static Criar() {
    const adaptadorCriptografia = new WebCryptoAdapter();
    const repositorioCofre = new IndexedDbVaultRepository(
      DB,
      adaptadorCriptografia,
      () => ses.vaultKey
    );
    const adaptadorFila = new FirestoreFilaAdapter();

    const carregarGovernanca = new CasoUsoCarregarGovernanca(repositorioCofre, eventBus);
    const importarBackup = new CasoUsoImportarBackupGovernanca(adaptadorCriptografia, eventBus);
    const conferirPedido = new ConferirPedidoGovernancaUseCase(eventBus);
    const emitirCredencial = new EmitirCredencialGovernancaUseCase(eventBus);
    const verificarApresentacao = new VerificarApresentacaoGovernancaUseCase();
    const consultarGuardian = new ConsultarGuardianUseCase(repositorioCofre);

    return Object.freeze({
      Criptografia: adaptadorCriptografia,
      Repositorio: repositorioCofre,
      Fila: adaptadorFila,
      BarramentoEventos: eventBus,
      CarregarGovernanca: carregarGovernanca,
      ImportarBackup: importarBackup,
      ConferirPedido: conferirPedido,
      EmitirCredencial: emitirCredencial,
      VerificarApresentacao: verificarApresentacao,
      ConsultarGuardian: consultarGuardian,
      crypto: adaptadorCriptografia,
      repo: repositorioCofre,
      fila: adaptadorFila,
      eventBus,
      carregarGovernanca,
      importarBackup,
      conferirPedido,
      emitirCredencial,
      verificarApresentacao,
      consultarGuardian
    });
  }
}

const governancaContainer = ContainerGovernanca.Criar();
