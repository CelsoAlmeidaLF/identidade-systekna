/* ================= stk-governanca :: Camada de Domínio :: Entidades e Políticas ================= */

/**
 * Entidade de Domínio: Estado da Governança (Raiz de Confiança).
 */
class EstadoGovernanca {
  static CriarInicial(nome) {
    return {
      name: nome || 'Governança Systekna',
      issued: [],
      trust: [],
      book: [],
      challenges: [],
      seq: 0,
      verifs: 0
    };
  }

  static ValidarBackup(dados) {
    return Boolean(dados) && Array.isArray(dados.book) && dados.book.length > 0;
  }

  static PedidoEstaVencido(item, agora) {
    return item.status === 'aguardando' && Boolean(item.exp) && item.exp < agora;
  }
}

const GovernancaEstado = EstadoGovernanca;
