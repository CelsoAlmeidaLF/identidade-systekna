/* ================= stk-servicos :: Camada de Infraestrutura :: Composition Root (Factory Pattern) ================= */

/**
 * Container de Injeção de Dependências (Factory Pattern) do Serviço Emissor.
 */
class ContainerServico {
  static Criar() {
    const adaptadorCriptografia = new WebCryptoAdapter();
    const repositorioCofre = new IndexedDbVaultRepository(
      DB,
      adaptadorCriptografia,
      () => ses.vaultKey
    );
    const adaptadorFila = new FirestoreFilaAdapter();

    const carregarServico = new CasoUsoCarregarServico(repositorioCofre, eventBus);
    const importarBackup = new CasoUsoImportarBackupServico(adaptadorCriptografia, eventBus);

    return Object.freeze({
      Criptografia: adaptadorCriptografia,
      Repositorio: repositorioCofre,
      Fila: adaptadorFila,
      BarramentoEventos: eventBus,
      CarregarServico: carregarServico,
      ImportarBackup: importarBackup,
      crypto: adaptadorCriptografia,
      repo: repositorioCofre,
      fila: adaptadorFila,
      eventBus,
      carregarServico,
      importarBackup
    });
  }
}

const servicoContainer = ContainerServico.Criar();
