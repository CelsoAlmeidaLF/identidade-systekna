/* ================= compartilhado :: Camada de Infraestrutura :: CanonicalJsonCodec (JCS) ================= */

/**
 * Serialização JSON Canônica determinística (alinhada à RFC 8785 / JCS) e parser estrito.
 * Garante que o mesmo objeto produza sempre o mesmo hash SHA-256 e bloqueia prototype pollution.
 */
class CanonicalJsonCodec {
  static _chavesProibidas = new Set(['__proto__', 'constructor', 'prototype']);

  static Canonicalizar(valor) {
    if (valor === null || typeof valor !== 'object') {
      return JSON.stringify(valor);
    }
    if (Array.isArray(valor)) {
      return '[' + valor.map((v) => CanonicalJsonCodec.Canonicalizar(v)).join(',') + ']';
    }
    const chaves = Object.keys(valor).sort();
    const partes = [];
    for (const k of chaves) {
      if (CanonicalJsonCodec._chavesProibidas.has(k)) {
        throw new Error(`Chave JSON proibida detectada: ${k}`);
      }
      if (valor[k] === undefined) continue;
      partes.push(JSON.stringify(k) + ':' + CanonicalJsonCodec.Canonicalizar(valor[k]));
    }
    return '{' + partes.join(',') + '}';
  }

  static ParseEstrito(texto) {
    const obj = JSON.parse(texto, (chave, val) => {
      if (CanonicalJsonCodec._chavesProibidas.has(chave)) {
        throw new Error(`Chave JSON proibida detectada: ${chave}`);
      }
      return val;
    });
    return obj;
  }

  static async HashCanonicSha256(valor) {
    const canonico = CanonicalJsonCodec.Canonicalizar(valor);
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonico));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
}
