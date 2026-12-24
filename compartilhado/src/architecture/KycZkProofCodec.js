/* ================= compartilhado :: Camada de Infraestrutura :: KycZkProofCodec ================= */

/**
 * Gera e verifica provas de KYC Zero-Knowledge via commitment hash SHA-256(nome:cpf:did).
 * Nenhum dado pessoal (nome ou CPF) é armazenado ou transmitido em claro na prova.
 */
class KycZkProofCodec {
  static _normalizarNome(nome) {
    return String(nome || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  static _normalizarCpf(cpf) {
    const digitos = String(cpf || '').replace(/\D+/g, '');
    if (digitos.length !== 11) {
      throw new Error('CPF inválido: informe exatamente 11 dígitos.');
    }
    return digitos;
  }

  static async GerarProva({ nome, cpf, did }) {
    const n = KycZkProofCodec._normalizarNome(nome);
    const c = KycZkProofCodec._normalizarCpf(cpf);
    if (!n) throw new Error('Informe o nome completo para gerar o commitment KYC.');
    if (!did) throw new Error('DID do titular obrigatório.');

    const entrada = new TextEncoder().encode(`${n}:${c}:${did}`);
    try {
      const hashBuf = await crypto.subtle.digest('SHA-256', entrada);
      const commitmentSha256 = Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return {
        schema: 'stk.kyc.zk.v1',
        did,
        commitmentSha256,
        createdAt: new Date().toISOString()
      };
    } finally {
      entrada.fill(0);
    }
  }

  static async VerificarProva(prova, { nome, cpf, did }) {
    const esperada = await KycZkProofCodec.GerarProva({ nome, cpf, did: did || prova?.did });
    return Boolean(prova && prova.commitmentSha256 === esperada.commitmentSha256);
  }
}
