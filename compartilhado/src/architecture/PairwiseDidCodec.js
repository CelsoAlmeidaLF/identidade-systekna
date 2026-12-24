/* ================= compartilhado :: Camada de Infraestrutura :: PairwiseDidCodec (HKDF-SHA256) ================= */

/**
 * Derivação determinística de chaves Pairwise por serviço (anti-correlação entre apps Systekna).
 * Usa HKDF-SHA256 sobre a seed BIP-39 com info = "systekna:pairwise:v1:<serviceId>:<epoch>".
 */
class PairwiseDidCodec {
  // Trade-off 2 (Recuperação BIP-39): catálogo canônico e imutável de serviceIds oficiais Systekna.
  static CATALOGO_SERVICOS = Object.freeze({
    'zion-agenda': 'ZION Agenda',
    'financ-app': 'FINANC',
    'fitness-app': 'Fitness',
    'escolinha-app': 'Escolinha'
  });

  static ValidarServiceId(serviceId) {
    const slug = String(serviceId || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
      throw new Error('serviceId inválido. Use apenas letras minúsculas, números e hífen (ex.: zion-agenda).');
    }
    return slug;
  }

  // Trade-off 3 (Rotação Isolada): lê e incrementa o epoch apenas do serviço alvo sem afetar os demais.
  static ObterEpoch(mapaEpochs = {}, serviceId) {
    const slug = PairwiseDidCodec.ValidarServiceId(serviceId);
    return Math.max(1, parseInt(mapaEpochs?.[slug], 10) || 1);
  }

  static RotacionarEpoch(mapaEpochs = {}, serviceId) {
    const slug = PairwiseDidCodec.ValidarServiceId(serviceId);
    const atual = PairwiseDidCodec.ObterEpoch(mapaEpochs, slug);
    return { ...mapaEpochs, [slug]: atual + 1 };
  }

  // Trade-off 4 (UX invisível) + Trade-off 1 (Escopo por serviço): resolve automaticamente a identidade
  // pairwise pelo serviceId lido do QR Code / desafio, sem expor complexidade ao usuário.
  static async ResolverParaServico(seedBytes, serviceId, mapaEpochs = {}) {
    const slug = PairwiseDidCodec.ValidarServiceId(serviceId);
    const epoch = PairwiseDidCodec.ObterEpoch(mapaEpochs, slug);
    const identidade = await PairwiseDidCodec.DerivarIdentidadePairwise(seedBytes, slug, epoch);
    return {
      ...identidade,
      nomeServico: PairwiseDidCodec.CATALOGO_SERVICOS[slug] || slug,
      oficialCatalogo: Object.prototype.hasOwnProperty.call(PairwiseDidCodec.CATALOGO_SERVICOS, slug)
    };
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
      if (typeof deriveIdentity === 'function') {
        const id = await deriveIdentity(seed32, `pairwise/${slug}/${ep}`);
        return { serviceId: slug, epoch: ep, did: id.did, ed: id.ed, x: id.x, xMb: id.xMb };
      }
      if (typeof edFromSeed === 'function' && typeof didFromEd === 'function') {
        const ed = await edFromSeed(seed32);
        const did = didFromEd(ed.pubRaw);
        return { serviceId: slug, epoch: ep, did, ed };
      }
      throw new Error('Funções criptográficas Ed25519 do núcleo não carregadas.');
    } finally {
      if (typeof zeroizarBuffer === 'function') zeroizarBuffer(seed32);
      else seed32.fill(0);
    }
  }
}
