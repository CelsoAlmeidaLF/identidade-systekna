/* ================= stk-servicos :: Camada de Aplicação :: Casos de Uso Principais ================= */

/**
 * Caso de Uso: Carregar estado do Serviço, migrar registros legados e notificar abertura.
 */
class CasoUsoCarregarServico {
  constructor(repositorio, barramento) {
    this._Repositorio = repositorio;
    this._BarramentoEventos = barramento;
  }

  async Executar(governancaPadrao, registrarAbertura, salvarEstado) {
    let estado = await this._Repositorio.carregar('state');
    if (!estado) {
      estado = EstadoServico.CriarInicial(governancaPadrao);
      await registrarAbertura(estado);
    }
    if (EstadoServico.MigrarLegado(estado)) {
      await salvarEstado(estado);
    }

    this._BarramentoEventos.publicar(
      new DomainEvent(DOMAIN_EVENTS.SESSAO_CARREGADA, 'stk-servicos', {
        apps: estado.catalogo.length,
        emitidos: estado.issued.length
      })
    );
    return estado;
  }

  async executar(governancaPadrao, registrarAbertura, salvarEstado) {
    return this.Executar(governancaPadrao, registrarAbertura, salvarEstado);
  }
}

/**
 * Caso de Uso: Validar integridade criptográfica do livro e importar backup do Serviço.
 */
class CasoUsoImportarBackupServico {
  constructor(criptografia, barramento) {
    this._ServicoCriptografia = criptografia;
    this._BarramentoEventos = barramento;
  }

  async Executar(dados, obterChaves, aplicarEstado) {
    if (!EstadoServico.ValidarBackup(dados)) {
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
      new DomainEvent(DOMAIN_EVENTS.BACKUP_IMPORTADO, 'stk-servicos', {
        atos: dados.book.length
      })
    );
    return `Serviço restaurado com ${dados.book.length} atos`;
  }

  async executar(dados, obterChaves, aplicarEstado) {
    return this.Executar(dados, obterChaves, aplicarEstado);
  }
}
