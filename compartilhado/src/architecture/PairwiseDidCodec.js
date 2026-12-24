/* ================= compartilhado :: Camada de Infraestrutura :: PairwiseDidCodec (HKDF-SHA256) ================= */

/**
 * Derivação determinística de chaves Pairwise por serviço (anti-correlação entre apps Systekna).
 * Usa HKDF-SHA256 sobre a seed BIP-39 com info = "systekna:pairwise:v1:<serviceId>:<epoch>".
 */
class PairwiseDidCodec {
  static ValidarServiceId(serviceId) {
    const slug = String(serviceId || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
      throw new Error('serviceId inválido. Use apenas letras minúsculas, números e hífen (ex.: zion-agenda).');
    }
    return slug;
  }

  static async DerivarSementePairwise(seedBytes, serviceId, epoch = 1) {
    const slug = PairwiseDidCodec.ValidarServiceId(serviceId);
    const ep = Math.max(1, parseInt(epoch, 10) || 1);
    const ikm = await crypto.subtle.importKey('raw', seedBytes, 'HKDF', false, ['deriveBits']);
    const info = new TextEncoder().encode(`systekna:pairwise:v1:${slug}:${ep}`);
    const salt = new TextEncoder().encode('systekna-ssi-pairwise-salt-v1');
    const bits = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      ikm,
      256
    );
    return {
      serviceId: slug,
      epoch: ep,
      seed32: new Uint8Array(bits)
    };
  }

  /**
   * Deriva a identidade completa (par Ed25519 + did:key exclusivo) para um serviço específico
   * e zera o buffer intermediário da semente em memória (Zero-Trace).
   */
  static async DerivarIdentidadePairwise(seedBytes, serviceId, epoch = 1) {
    const { serviceId: slug, epoch: ep, seed32 } = await PairwiseDidCodec.DerivarSementePairwise(
      seedBytes,
      serviceId,
      epoch
    );
    try {
      if (typeof edFromSeed !== 'function' || typeof didFromEd !== 'function') {
        throw new Error('Funções criptográficas Ed25519 do núcleo não carregadas.');
      }
      const ed = await edFromSeed(seed32);
      const did = didFromEd(ed.pubRaw);
      return { serviceId: slug, epoch: ep, did, ed };
    } finally {
      if (typeof zeroizarBuffer === 'function') zeroizarBuffer(seed32);
      else seed32.fill(0);
    }
  }
}
