/* ================= compartilhado :: Camada de Infraestrutura :: SdJwtCodec (IETF SD-JWT) ================= */

/**
 * Implementação canônica de SD-JWT (Selective Disclosure JWT) usando apenas WebCrypto SHA-256.
 * Permite ao titular revelar somente os campos exigidos sem expor os demais atributos da credencial.
 */
class SdJwtCodec {
  static _b64uEnc(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  static _b64uDec(str) {
    const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  static async _digestB64u(texto) {
    const bytes = new TextEncoder().encode(texto);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return SdJwtCodec._b64uEnc(new Uint8Array(hash));
  }

  static _gerarSalt() {
    const raw = crypto.getRandomValues(new Uint8Array(16));
    const salt = SdJwtCodec._b64uEnc(raw);
    raw.fill(0);
    return salt;
  }

  /**
   * Transforma um objeto de atributos em {_sd, _sd_alg} + lista de disclosures individuais.
   */
  static async CriarSdClaims(atributos = {}) {
    const disclosures = [];
    const digests = [];
    for (const [chave, valor] of Object.entries(atributos)) {
      const salt = SdJwtCodec._gerarSalt();
      const discJson = JSON.stringify([salt, chave, valor]);
      const discB64 = SdJwtCodec._b64uEnc(new TextEncoder().encode(discJson));
      const digest = await SdJwtCodec._digestB64u(discB64);
      disclosures.push({ key: chave, encoded: discB64, digest });
      digests.push(digest);
    }
    return {
      _sd_alg: 'sha-256',
      _sd: digests,
      disclosures
    };
  }

  /**
   * Monta apresentação compacta SD-JWT (<jwt>~<disc1>~...~) revelando apenas `camposPermitidos`.
   */
  static MontarApresentacao(jwt, disclosures = [], camposPermitidos = []) {
    const permitidos = new Set(camposPermitidos);
    const selecionadas = disclosures
      .filter((d) => permitidos.has(d.key))
      .map((d) => d.encoded);
    return [jwt, ...selecionadas, ''].join('~');
  }

  /**
   * Reconstrói e valida os atributos revelados contra os hashes `_sd` presentes no payload do JWT.
   */
  static async VerificarDisclosures(sdJwtCompact, payloadJwt) {
    const partes = String(sdJwtCompact || '').split('~');
    const jwt = partes[0];
    const discEncs = partes.slice(1).filter(Boolean);
    const sdSet = new Set(Array.isArray(payloadJwt?._sd) ? payloadJwt._sd : []);
    const revelados = {};

    for (const enc of discEncs) {
      const digest = await SdJwtCodec._digestB64u(enc);
      if (!sdSet.has(digest)) {
        throw new Error('Disclosure rejeitada: hash SHA-256 não pertence ao JWT assinado.');
      }
      const arr = JSON.parse(new TextDecoder().decode(SdJwtCodec._b64uDec(enc)));
      if (!Array.isArray(arr) || arr.length !== 3) {
        throw new Error('Formato de disclosure SD-JWT inválido.');
      }
      const [, chave, valor] = arr;
      revelados[chave] = valor;
    }

    return { jwt, revelados };
  }
}
