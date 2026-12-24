/* ================= compartilhado :: Camada de Infraestrutura :: GuardianNotaryAdapter ================= */

/**
 * Adaptador opcional para notarização remota Zero-Knowledge via Systekna VPS Guardian.
 * Envia apenas hashes SHA-256, DID e nonce; nunca transmite chaves privadas nem dados abertos.
 */
class GuardianNotaryAdapter {
  constructor({ baseUrl = '', apiKey = '' } = {}) {
    this._baseUrl = (baseUrl || '').replace(/\/+$/, '');
    this._apiKey = apiKey || '';
  }

  EstaAtivo() {
    return Boolean(this._baseUrl);
  }

  _headers(comJson = false) {
    const h = { Accept: 'application/json' };
    if (comJson) h['Content-Type'] = 'application/json';
    if (this._apiKey) h['X-STK-API-Key'] = this._apiKey;
    return h;
  }

  async _requisitar(caminho, opcoes = {}) {
    if (!this.EstaAtivo()) {
      throw new Error('Guardian remoto não configurado (modo offline ativo).');
    }
    const resp = await fetch(`${this._baseUrl}${caminho}`, opcoes);
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(dados.error || `Falha no Guardian (HTTP ${resp.status}).`);
    }
    return dados;
  }

  async ObterMetadados() {
    return this._requisitar('/api/v1/guardian/metadata', {
      method: 'GET',
      headers: this._headers(false)
    });
  }

  async SelarHash({ envelopeSha256, clientDid, vcSha256 = '', certificateSha256 = '', nonce }) {
    const payload = {
      schema: 'stk.vps-guardian.seal-request.v1',
      envelopeSha256,
      clientDid,
      vcSha256,
      certificateSha256,
      nonce
    };
    return this._requisitar('/api/v1/guardian/seals', {
      method: 'POST',
      headers: this._headers(true),
      body: JSON.stringify(payload)
    });
  }

  async ConsultarSelo(protocolId) {
    return this._requisitar(`/api/v1/guardian/seals/${encodeURIComponent(protocolId)}`, {
      method: 'GET',
      headers: this._headers(false)
    });
  }

  async ConsultarUltimoLedger() {
    return this._requisitar('/api/v1/guardian/ledger/latest', {
      method: 'GET',
      headers: this._headers(false)
    });
  }

  async ConsultarCheckpoint() {
    try {
      return await this._requisitar('/api/v1/guardian/ledger/checkpoint', {
        method: 'GET',
        headers: this._headers(false)
      });
    } catch {
      const ultimo = await this.ConsultarUltimoLedger();
      return {
        schema: 'stk.guardian.checkpoint.v1',
        exportedAt: new Date().toISOString(),
        ledger: ultimo
      };
    }
  }

  async ExportarAncoraPublica() {
    const checkpoint = await this.ConsultarCheckpoint();
    const anchorSha256 = typeof CanonicalJsonCodec !== 'undefined'
      ? await CanonicalJsonCodec.HashCanonicSha256(checkpoint)
      : null;
    return { schema: 'stk.public.anchor.v1', anchorSha256, checkpoint };
  }
}
