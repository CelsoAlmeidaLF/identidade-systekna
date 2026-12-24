/* ================= stk-governanca :: Camada de Aplicação :: ConsultarGuardianUseCase ================= */

/**
 * Caso de uso para configurar e consultar o Cartório Remoto (Systekna VPS Guardian).
 * Mantém a configuração cifrada no cofre local (IndexedDB) e opera em modo offline caso não configurado.
 */
class ConsultarGuardianUseCase {
  constructor(repositorioCofre) {
    this._repo = repositorioCofre;
    this._chave = 'guardianCfg';
  }

  async CarregarConfig() {
    try {
      const cfg = await this._repo.Carregar(this._chave);
      if (cfg && typeof cfg === 'object') {
        return { baseUrl: cfg.baseUrl || '', apiKey: cfg.apiKey || '' };
      }
    } catch (_) {}
    return { baseUrl: '', apiKey: '' };
  }

  async SalvarConfig({ baseUrl, apiKey }) {
    const limpa = {
      baseUrl: (baseUrl || '').trim().replace(/\/+$/, ''),
      apiKey: (apiKey || '').trim()
    };
    if (limpa.baseUrl && !/^https?:\/\/.+/.test(limpa.baseUrl)) {
      throw new Error('Informe uma URL válida começando com http:// ou https://.');
    }
    await this._repo.Salvar(this._chave, limpa);
    return limpa;
  }

  _criarAdapter(cfg) {
    return new GuardianNotaryAdapter(cfg);
  }

  async ConsultarEstado(cfg) {
    const adapter = this._criarAdapter(cfg);
    if (!adapter.EstaAtivo()) {
      return { ativo: false };
    }
    const [metadados, ledger] = await Promise.all([
      adapter.ObterMetadados(),
      adapter.ConsultarUltimoLedger().catch(() => null)
    ]);
    return { ativo: true, metadados, ledger };
  }

  async ConsultarSelo(cfg, protocolId) {
    const id = (protocolId || '').trim();
    if (!id) throw new Error('Informe o código do protocolo (ex.: VG-20261224-XXXXXXXX).');
    const adapter = this._criarAdapter(cfg);
    return adapter.ConsultarSelo(id);
  }
}
