/* ================= Domain & Application Ports (SOLID - DIP / ISP) ================= */
/**
 * Contrato (Port) de Repositório Cifrado de Estado.
 * Implementações concretas ficam na camada de Infraestrutura (Adapters).
 */
class IRepositorioEstado {
  async carregar(_chave) { throw new Error('Método abstrato: carregar()'); }
  async salvar(_chave, _dados) { throw new Error('Método abstrato: salvar()'); }
}

/**
 * Contrato (Port) de Transporte de Filas Assíncronas.
 */
class IFilaTransporte {
  iniciar(_callbackSincronizacao) { throw new Error('Método abstrato: iniciar()'); }
  parar() { throw new Error('Método abstrato: parar()'); }
}

/**
 * Contrato (Port) de Criptografia e Derivação de Chaves.
 */
class IServicoCriptografia {
  async cifrar(_chave, _dados, _aad) { throw new Error('Método abstrato: cifrar()'); }
  async decifrar(_chave, _registro, _aad) { throw new Error('Método abstrato: decifrar()'); }
  async verificarLivro(_livro, _chaves) { throw new Error('Método abstrato: verificarLivro()'); }
}
