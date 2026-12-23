/* ================= stk-carteira :: Camada de Aplicação :: Operações da Carteira ================= */

/**
 * Caso de Uso: Solicitar aprovação de uma identidade soberana à Governança.
 */
class CasoUsoSolicitarIdentidade {
  constructor(barramento) {
    this._BarramentoEventos = barramento;
  }

  async Executar(solicitacao) {
    const problemaPrivacidade = piiProblem({
      nome: solicitacao.nome,
      perfil: solicitacao.rotulo
    });
    if (problemaPrivacidade) {
      throw new Error(problemaPrivacidade);
    }

    let numeroIdentidade = solicitacao.selecao;
    if (numeroIdentidade === 'novo') {
      const numerosExistentes = solicitacao.obterPerfis().map((registro) => registro.data.n);
      numeroIdentidade = Math.max(0, ...numerosExistentes) + 1;
      solicitacao.sessao.ids[numeroIdentidade] = await solicitacao.derivarPerfil(numeroIdentidade);
      this._BarramentoEventos.publicar(
        new DomainEvent(DOMAIN_EVENTS.IDENTIDADE_DERIVADA, 'stk-carteira', {
          numero: numeroIdentidade
        })
      );
    }

    const identidadeAtiva = numeroIdentidade === 0
      ? solicitacao.sessao
      : solicitacao.sessao.ids[numeroIdentidade];

    const instanteAtual = now();
    const numeroUnico = b64u.enc(rnd(16));
    const entidadePerfil = new IdentidadePerfil(
      numeroIdentidade,
      identidadeAtiva,
      solicitacao.nome,
      solicitacao.perfil,
      solicitacao.rotulo
    );
    const descricaoPerfil = entidadePerfil.ObterDescricaoPerfil();

    const tokenPedido = await signJWT(
      'pedido+jwt',
      {
        iss: identidadeAtiva.did,
        sub: identidadeAtiva.did,
        aud: solicitacao.governanca.did,
        name: solicitacao.nome,
        perfil: solicitacao.perfil,
        perfilNome: solicitacao.rotulo,
        apelido: descricaoPerfil,
        wanted: 'IdentityCredential',
        note: solicitacao.observacao,
        x: identidadeAtiva.xMb,
        nonce: numeroUnico,
        iat: instanteAtual,
        exp: instanteAtual + 7 * 86400
      },
      identidadeAtiva
    );

    await enviarSolicitacao(solicitacao.governanca, tokenPedido, numeroUnico);
    await solicitacao.guardarPerfil(numeroIdentidade, {
      nome: solicitacao.nome,
      perfil: solicitacao.perfil,
      rotulo: solicitacao.rotulo,
      apelido: undefined,
      pedido: {
        at: Date.now(),
        nome: solicitacao.nome,
        nonce: numeroUnico,
        gov: solicitacao.governanca.did
      }
    });

    return { Numero: numeroIdentidade, Nonce: numeroUnico };
  }
}

/**
 * Caso de Uso: Validar o cartão assinado de um serviço e conferir sua aprovação pela Governança.
 */
class CasoUsoValidarCartaoServico {
  async Executar(servico, aprovadas) {
    if (!aprovadas.length) {
      throw new Error('Você ainda não tem identidade aprovada. Use + › Solicitar aprovação de identidade.');
    }

    const resultadoVerificacao = await verifyJWT(servico.payload.cartao, 'cartao+jwt', {
      strictSignature: false,
      ignoreExp: true
    });

    if (!resultadoVerificacao.ok) {
      throw new Error('A assinatura do cartão não confere: ele foi alterado.');
    }
    if (resultadoVerificacao.did !== servico.did) {
      throw new Error('O cartão não é deste serviço.');
    }

    const cartao = resultadoVerificacao.payload;
    const instanteAtual = now();
    const governancasAprovadoras = new Set(aprovadas.map((item) => item.Credencial.data.issuerDid));
    const aplicativoUnico = typeof cartao.app === 'string' ? cartao.app : '';
    const listaAplicativos = [
      ...new Set((Array.isArray(cartao.apps) ? cartao.apps : []).map(String))
    ].filter((nomeAplicativo) => !aplicativoUnico || nomeAplicativo === aplicativoUnico);

    let servicoAprovado = false;
    const aprovacoesRecebidas = Array.isArray(cartao.aprovacoes) ? cartao.aprovacoes : [];

    for (const tokenAprovacao of aprovacoesRecebidas) {
      try {
        const verificacaoAprovacao = await verifyJWT(tokenAprovacao, 'vc+jwt', {
          strictSignature: false,
          ignoreExp: true
        });
        const payloadAprovacao = verificacaoAprovacao.payload;
        const tipoValido = vcType(payloadAprovacao) === 'ServiceAccreditationCredential';
        const sujeitoCorreto = payloadAprovacao.sub === resultadoVerificacao.did;
        const governancaConfiavel = governancasAprovadoras.has(verificacaoAprovacao.did);
        const naoVencida = !(payloadAprovacao.exp && payloadAprovacao.exp <= instanteAtual);

        if (verificacaoAprovacao.ok && tipoValido && sujeitoCorreto && governancaConfiavel && naoVencida) {
          servicoAprovado = true;
        }
      } catch {
        // Ignora aprovações malformadas ou de outras governanças
      }
    }

    if (!servicoAprovado) {
      throw new Error('Este serviço não foi aprovado pela mesma Governança da sua identidade.');
    }
    if (!listaAplicativos.length) {
      throw new Error(aplicativoUnico ? 'Este cartão não traz o app.' : 'Este serviço ainda não tem apps.');
    }

    return {
      DidServico: resultadoVerificacao.did,
      Cartao: cartao,
      AplicativoUnico: aplicativoUnico,
      ListaAplicativos: listaAplicativos,
      Governancas: governancasAprovadoras,
      IdentidadesCompativeis: aprovadas.filter((item) =>
        governancasAprovadoras.has(item.Credencial.data.issuerDid)
      )
    };
  }
}
