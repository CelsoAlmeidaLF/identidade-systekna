/* ================= stk-carteira :: Camada de Aplicação :: Serviço de Identidades ================= */

/**
 * Serviço de Aplicação responsável pelo ciclo de vida das identidades e perfis do titular.
 */
class ServicoIdentidadesCarteira {
  constructor(salvarItem) {
    this._SalvarItem = salvarItem;
  }

  ObterRegistrosPerfil() {
    return ses.items.filter((registro) => registro.data.type === 'perfil');
  }

  ObterDadosPerfilPorNumero(numero) {
    const encontrado = this.ObterRegistrosPerfil().find((registro) => registro.data.n === numero);
    return encontrado ? encontrado.data : undefined;
  }

  async DerivarPerfil(numero) {
    const palavras = await entropyToWords(ses.ent, ses.lang);
    const semente = await wordsToSeed(palavras);
    try {
      return await deriveIdentity(semente, `perfil/${numero}`);
    } finally {
      semente.fill(0);
    }
  }

  ObterSujeitoCredencial(credencial) {
    return credencial.sub || decodeJWT(credencial.jwt).payload.sub;
  }

  ObterCredenciais() {
    return ses.items
      .filter((registro) => registro.data.type === 'cred')
      .sort((primeiro, segundo) => segundo.data.created - primeiro.data.created);
  }

  ObterAprovacaoPorDid(did) {
    return this.ObterCredenciais().find(
      (registro) =>
        registro.data.vtype === 'IdentityCredential' &&
        this.ObterSujeitoCredencial(registro.data) === did
    );
  }

  NormalizarPerfil(dados, numero, did) {
    const aprovacao = did ? this.ObterAprovacaoPorDid(did) : null;
    const nomeAprovacao = aprovacao
      ? PoliticaCredencial.ExtrairTituloPrincipal(aprovacao.data)
      : '';
    return IdentidadePerfil.NormalizarDadosLegado(dados, numero, nomeAprovacao);
  }

  ObterIdentidades() {
    const principal = this.NormalizarPerfil(this.ObterDadosPerfilPorNumero(0), 0, ses.did);
    const lista = [
      new IdentidadePerfil(0, ses, principal.Nome, principal.Perfil, principal.Rotulo)
    ];

    for (const registro of this.ObterRegistrosPerfil()) {
      const dados = registro.data;
      if (dados.n > 0 && ses.ids && ses.ids[dados.n]) {
        const identidadeCrypto = ses.ids[dados.n];
        const normalizado = this.NormalizarPerfil(dados, dados.n, identidadeCrypto.did);
        lista.push(
          new IdentidadePerfil(
            dados.n,
            identidadeCrypto,
            normalizado.Nome,
            normalizado.Perfil,
            normalizado.Rotulo
          )
        );
      }
    }

    return lista.sort((primeira, segunda) => primeira.Numero - segunda.Numero);
  }

  ObterIdentidadePorDid(did) {
    return this.ObterIdentidades().find(
      (identidade) => identidade.IdentidadeCriptografica.did === did
    );
  }

  ObterIdentidadesAprovadas() {
    return this.ObterIdentidades()
      .map((identidade) => ({
        Identidade: identidade,
        Credencial: this.ObterAprovacaoPorDid(identidade.IdentidadeCriptografica.did)
      }))
      .filter(
        (item) =>
          item.Credencial && PoliticaCredencial.AvaliarEstado(item.Credencial.data).Codigo !== 'no'
      );
  }

  AvaliarEstadoIdentidade(identidade) {
    const aprovacao = this.ObterAprovacaoPorDid(identidade.IdentidadeCriptografica.did);
    const codigoEstado = aprovacao ? PoliticaCredencial.AvaliarEstado(aprovacao.data).Codigo : null;
    const dadosPerfil = this.ObterDadosPerfilPorNumero(identidade.Numero);
    const pedido = dadosPerfil ? dadosPerfil.pedido : null;

    if (aprovacao && codigoEstado === 'ok') return 'aprovada';
    if (PoliticaCredencial.PedidoEstaAberto(pedido)) return 'aguardando';
    if (aprovacao && codigoEstado === 'warn') return 'aprovação perto de vencer';
    if (pedido && pedido.recusa) return `reprovada: ${pedido.recusa}`;
    if (aprovacao) return 'aprovação vencida';
    if (pedido && !pedido.respondido) return 'pedido vencido';
    return 'sem aprovação';
  }

  PodeSolicitarAprovacao(identidade) {
    const estado = this.AvaliarEstadoIdentidade(identidade);
    return estado === 'sem aprovação' || estado === 'pedido vencido';
  }

  ObterPedidosIdentidadePendentes() {
    return this.ObterIdentidades().filter((identidade) => {
      const dadosPerfil = this.ObterDadosPerfilPorNumero(identidade.Numero);
      const pedido = dadosPerfil ? dadosPerfil.pedido : null;
      const estado = this.AvaliarEstadoIdentidade(identidade);
      const emEstadoPendente =
        estado === 'aguardando' || estado === 'pedido vencido' || estado.startsWith('reprovada');
      return Boolean(pedido) && !pedido.respondido && !pedido.dispensado && emEstadoPendente;
    });
  }

  async GuardarPerfil(numero, alteracoes) {
    const registroExistente = this.ObterRegistrosPerfil().find((item) => item.data.n === numero);
    const instanteAtual = Date.now();
    const dadosBase = registroExistente
      ? registroExistente.data
      : { type: 'perfil', n: numero, pedido: null, created: instanteAtual };

    await this._SalvarItem.Executar(
      ses,
      { ...dadosBase, ...alteracoes, updated: instanteAtual },
      registroExistente ? registroExistente.rec.id : undefined
    );
  }

  ConstruirDocumentoDid() {
    const didPrincipal = ses.did;
    return {
      '@context': [
        'https://www.w3.org/ns/did/v1',
        'https://w3id.org/security/suites/ed25519-2020/v1',
        'https://w3id.org/security/suites/x25519-2020/v1'
      ],
      id: didPrincipal,
      verificationMethod: [
        {
          id: `${didPrincipal}#${ses.edMb}`,
          type: 'Ed25519VerificationKey2020',
          controller: didPrincipal,
          publicKeyMultibase: ses.edMb
        }
      ],
      authentication: [`${didPrincipal}#${ses.edMb}`],
      assertionMethod: [`${didPrincipal}#${ses.edMb}`],
      keyAgreement: [
        {
          id: `${didPrincipal}#${ses.xMb}`,
          type: 'X25519KeyAgreementKey2020',
          controller: didPrincipal,
          publicKeyMultibase: ses.xMb
        }
      ]
    };
  }
}
