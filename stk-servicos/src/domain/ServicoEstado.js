/* ================= stk-servicos :: Camada de Domínio :: Entidades e Políticas ================= */

/**
 * Entidade de Domínio: Estado e Catálogo do Serviço Emissor de Crachás.
 */
class EstadoServico {
  static TiposFuncionalidade = Object.freeze(['Módulo', 'Micro-serviço', 'Ferramenta']);
  static TIPOS_FUNCIONALIDADE = EstadoServico.TiposFuncionalidade;

  static CriarInicial(governancaPadrao) {
    const governanca =
      governancaPadrao && governancaPadrao.did
        ? { name: governancaPadrao.name, dids: [governancaPadrao.did] }
        : null;

    return {
      name: '',
      catalogo: [],
      gov: governanca,
      aprovacoes: [],
      pendentes: [],
      issued: [],
      book: [],
      challenges: [],
      seq: 0,
      verifs: 0,
      acessos: []
    };
  }

  static MigrarLegado(estado) {
    let alterado = false;
    if (!estado.aprovacoes) {
      estado.aprovacoes = estado.cred ? [estado.cred] : [];
      delete estado.cred;
      alterado = true;
    }
    if (!estado.pendentes) {
      estado.pendentes = [];
    }
    if (!estado.catalogo) {
      const nomes = [
        ...new Set([
          ...(estado.apps || []),
          ...estado.aprovacoes.flatMap((aprovacao) => aprovacao.apps || [])
        ])
      ];
      estado.catalogo = nomes.map((nome) => ({ nome, funcoes: [], grupos: [] }));
      delete estado.apps;
      estado.pendentes = estado.pendentes.map(({ nonce, at }) => ({ nonce, at }));
      alterado = true;
    }
    estado.catalogo.forEach((aplicativo) => {
      if (!aplicativo.grupos) aplicativo.grupos = [];
    });
    return alterado;
  }

  static AprovacaoEstaValida(aprovacao, agora) {
    return !aprovacao.exp || aprovacao.exp > agora;
  }

  static ObterAprovacaoMaisLonga(lista) {
    return lista.slice().sort((primeira, segunda) => (segunda.exp || Infinity) - (primeira.exp || Infinity))[0];
  }

  static ValidarBackup(dados) {
    return Boolean(dados) && Array.isArray(dados.book) && dados.book.length > 0;
  }

  static criarInicial(governancaPadrao) { return EstadoServico.CriarInicial(governancaPadrao); }
  static migrarLegado(estado) { return EstadoServico.MigrarLegado(estado); }
  static aprovacaoValida(aprovacao, agora) { return EstadoServico.AprovacaoEstaValida(aprovacao, agora); }
  static aprovacaoMaisLonga(lista) { return EstadoServico.ObterAprovacaoMaisLonga(lista); }
  static validarBackup(dados) { return EstadoServico.ValidarBackup(dados); }
}

const ServicoEstado = EstadoServico;
