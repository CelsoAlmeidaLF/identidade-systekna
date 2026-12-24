/* ================= stk-carteira :: Camada de Aplicação :: EnvelopeEnvcUseCase ================= */

/**
 * Caso de uso para criar, selar (Ed25519 + SHA-256 + selo Guardian opcional)
 * e verificar envelopes criptografados no formato .envc.
 */
class EnvelopeEnvcUseCase {
  async _sha256Hex(texto) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async SelarDocumento({ titulo, conteudoMarkdown, destinatarioEmail = '', guardianUrl = '', guardianKey = '' }) {
    if (!ses || !ses.ed || !ses.did) {
      throw new Error('Desbloqueie a carteira antes de selar um envelope.');
    }
    const corpo = (conteudoMarkdown || '').trim();
    if (!corpo) throw new Error('Escreva o conteúdo do documento em Markdown antes de selar.');

    const criadoEm = new Date().toISOString();
    const contentSha256 = await this._sha256Hex(corpo);
    const recipientHash = destinatarioEmail.trim()
      ? await this._sha256Hex(destinatarioEmail.trim().toLowerCase())
      : null;

    const payload = {
      schema: 'stk.envelope.envc.v1',
      title: (titulo || 'Documento sem título').trim(),
      format: 'markdown',
      createdAt: criadoEm,
      issuerDid: ses.did,
      contentSha256,
      recipientPiiHash: recipientHash,
      content: corpo
    };

    const jwt = await signJwt(
      { alg: 'EdDSA', typ: 'stk.envc+jwt', kid: ses.did },
      payload,
      ses.ed.privateKey
    );

    const envelope = {
      schema: 'stk.envelope.envc.v1',
      jwt,
      contentSha256,
      issuerDid: ses.did,
      createdAt: criadoEm,
      guardianSeal: null
    };

    if (guardianUrl && guardianUrl.trim()) {
      const adapter = new GuardianNotaryAdapter({ baseUrl: guardianUrl.trim(), apiKey: guardianKey.trim() });
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      envelope.guardianSeal = await adapter.SelarHash({
        envelopeSha256: await this._sha256Hex(jwt),
        clientDid: ses.did,
        nonce
      });
    }

    return envelope;
  }

  async AbrirEVerificar(jsonTexto) {
    let env;
    try {
      env = JSON.parse(jsonTexto);
    } catch {
      throw new Error('Arquivo .envc inválido (JSON malformado).');
    }
    if (!env || !env.jwt) throw new Error('Envelope .envc sem token JWT assinado.');

    const verificado = await verifyJwt(env.jwt, 'stk.envc+jwt');
    const payload = verificado.payload || {};
    const hashCalculado = await this._sha256Hex(payload.content || '');
    if (hashCalculado !== payload.contentSha256) {
      throw new Error('Integridade violada: o hash SHA-256 do conteúdo não confere.');
    }

    return {
      valido: true,
      title: payload.title || 'Sem título',
      issuerDid: payload.issuerDid || verificado.did,
      createdAt: payload.createdAt || '',
      contentSha256: payload.contentSha256,
      recipientPiiHash: payload.recipientPiiHash || null,
      content: payload.content || '',
      guardianSeal: env.guardianSeal || null
    };
  }
}
