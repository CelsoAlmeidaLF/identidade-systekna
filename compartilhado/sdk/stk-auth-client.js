/* ================= Systekna Auth Client SDK (Entrar com Carteira Systekna) ================= */

/**
 * SDK leve (Zero-Dependency) para aplicativos Systekna (ZION, FINANC, Fitness, Escolinha)
 * gerarem desafios de login sem senha compatíveis com a Carteira Systekna SSI (QR Code / systekna://).
 */
class StkAuthClient {
  constructor({ serviceId, serviceName, callbackUrl = '' }) {
    if (!serviceId) throw new Error('StkAuthClient requer serviceId.');
    this.serviceId = serviceId;
    this.serviceName = serviceName || serviceId;
    this.callbackUrl = callbackUrl;
  }

  _nonceHex(bytes = 16) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  CriarDesafio({ finalidade = 'Login sem senha', camposExigidos = ['papel'], ttlSegundos = 600 } = {}) {
    const agora = Math.floor(Date.now() / 1000);
    const desafio = {
      schema: 'stk.auth.challenge.v1',
      serviceId: this.serviceId,
      serviceName: this.serviceName,
      purpose: finalidade,
      requiredClaims: camposExigidos,
      nonce: this._nonceHex(16),
      iat: agora,
      exp: agora + ttlSegundos,
      callbackUrl: this.callbackUrl || undefined
    };
    const json = JSON.stringify(desafio);
    const encoded = btoa(unescape(encodeURIComponent(json)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return {
      desafio,
      deepLink: `systekna://auth?challenge=${encoded}`,
      qrPayload: `SYSTEKNA:AUTH:${encoded}`
    };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { StkAuthClient };
}
