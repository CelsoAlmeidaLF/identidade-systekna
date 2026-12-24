/* ================= stk-governanca :: Camada de Aplicação :: Casos de Uso Principais ================= */

/**
 * Caso de Uso: Carregar estado da Governança ou inicializar livro de registros.
 */
class CasoUsoCarregarGovernanca {
  constructor(repositorio, barramento) {
    this._Repositorio = repositorio;
    this._BarramentoEventos = barramento;
  }

  async Executar(registrarAbertura) {
    let estado = await this._Repositorio.carregar('state');
    if (!estado) {
      estado = EstadoGovernanca.CriarInicial();
      await registrarAbertura(estado);
    }

    this._BarramentoEventos.publicar(
      new DomainEvent(DOMAIN_EVENTS.SESSAO_CARREGADA, 'stk-governanca', {
        atos: estado.book.length,
        emitidas: estado.issued.length
      })
    );
    return estado;
  }

  async executar(registrarAbertura) {
    return this.Executar(registrarAbertura);
  }
}

/**
 * Caso de Uso: Validar integridade criptográfica do livro e importar backup da Governança.
 */
class CasoUsoImportarBackupGovernanca {
  constructor(criptografia, barramento) {
    this._ServicoCriptografia = criptografia;
    this._BarramentoEventos = barramento;
  }

  async Executar(dados, obterChaves, aplicarEstado) {
    if (!EstadoGovernanca.ValidarBackup(dados)) {
      return 'Backup sem livro de registros';
    }

    const verificacao = await this._ServicoCriptografia.verificarLivro(
      dados.book,
      obterChaves(dados)
    );
    if (!verificacao.ok) {
      return `Backup recusado: o livro se rompe no ato nº ${verificacao.at}. Nada foi alterado.`;
    }

    await aplicarEstado(dados);
    this._BarramentoEventos.publicar(
      new DomainEvent(DOMAIN_EVENTS.BACKUP_IMPORTADO, 'stk-governanca', {
        atos: dados.book.length
      })
    );
    return `Governança restaurada com ${dados.book.length} atos`;
  }

  async executar(dados, obterChaves, aplicarEstado) {
    return this.Executar(dados, obterChaves, aplicarEstado);
  }
}
