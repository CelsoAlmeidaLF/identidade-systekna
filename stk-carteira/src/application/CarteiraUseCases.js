/* ================= stk-carteira :: Camada de Aplicação :: Casos de Uso Principais ================= */

/**
 * Caso de Uso: Carregar, purgar itens obsoletos e derivar perfis da Carteira ao abrir a sessão.
 */
class CasoUsoCarregarCarteira {
  constructor(repositorio, barramento) {
    this._Repositorio = repositorio;
    this._BarramentoEventos = barramento;
  }

  async Executar(sessao, derivarPerfil) {
    const registrosCarregados = (await this._Repositorio.carregar('items')) || [];
    const totalAnterior = registrosCarregados.length;

    sessao.items = registrosCarregados.filter(
      (registro) => !PoliticaRetencaoCarteira.DeveRemover(registro.data)
    );
    sessao.purged = totalAnterior - sessao.items.length;

    if (sessao.purged > 0) {
      await this._Repositorio.salvar('items', sessao.items);
    }

    sessao.ids = {};
    const registrosPerfil = sessao.items.filter((registro) => registro.data.type === 'perfil');

    for (const registroPerfil of registrosPerfil) {
      if (registroPerfil.data.n > 0) {
        sessao.ids[registroPerfil.data.n] = await derivarPerfil(registroPerfil.data.n);
        this._BarramentoEventos.publicar(
          new DomainEvent(DOMAIN_EVENTS.IDENTIDADE_DERIVADA, 'stk-carteira', {
            numero: registroPerfil.data.n
          })
        );
      }
    }

    this._BarramentoEventos.publicar(
      new DomainEvent(DOMAIN_EVENTS.SESSAO_CARREGADA, 'stk-carteira', {
        totalItens: sessao.items.length,
        purgados: sessao.purged
      })
    );
  }
}

/**
 * Caso de Uso: Persistir um item cifrado (credencial, perfil, pedido de acesso ou anotação do cofre).
 */
class CasoUsoSalvarItemCarteira {
  constructor(repositorio, criptografia, barramento) {
    this._Repositorio = repositorio;
    this._ServicoCriptografia = criptografia;
    this._BarramentoEventos = barramento;
  }

  async Executar(sessao, dados, identificador) {
    const identificadorFinal = identificador || b64u.enc(rnd(9));
    const registroCifrado = {
      id: identificadorFinal,
      ...(await this._ServicoCriptografia.cifrar(sessao.vaultKey, dados, identificadorFinal))
    };

    const indiceExistente = sessao.items.findIndex(
      (registro) => registro.rec.id === identificadorFinal
    );

    if (indiceExistente >= 0) {
      sessao.items[indiceExistente] = { rec: registroCifrado, data: dados };
    } else {
      sessao.items.push({ rec: registroCifrado, data: dados });
    }

    await this._Repositorio.salvar('items', sessao.items);

    if (dados.type === 'cofre') {
      this._BarramentoEventos.publicar(
        new DomainEvent(DOMAIN_EVENTS.COFRE_ITEM_SALVO, 'stk-carteira', {
          id: identificadorFinal,
          kind: dados.kind
        })
      );
    }

    return identificadorFinal;
  }
}
