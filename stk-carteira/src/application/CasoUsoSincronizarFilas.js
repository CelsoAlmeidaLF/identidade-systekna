/* ================= stk-carteira :: Camada de Aplicação :: Sincronização de Filas ================= */

/**
 * Caso de Uso: Sincronizar respostas das filas cifradas (credenciais, crachás e recusas).
 */
class CasoUsoSincronizarFilas {
  constructor(servicoIdentidades, salvarItem, repositorio) {
    this._ServicoIdentidades = servicoIdentidades;
    this._SalvarItem = salvarItem;
    this._Repositorio = repositorio;
  }

  ObterPedidosAcesso() {
    return ses.items
      .filter((registro) => registro.data.type === 'acesso')
      .sort((primeiro, segundo) => segundo.data.at - primeiro.data.at);
  }

  async Executar() {
    if (!ses) return 0;
    let totalRespostas = 0;

    for (const identidade of this._ServicoIdentidades.ObterIdentidades()) {
      const dadosPerfil = this._ServicoIdentidades.ObterDadosPerfilPorNumero(identidade.Numero);
      const pedido = dadosPerfil ? dadosPerfil.pedido : null;
      if (!PoliticaCredencial.PedidoEstaAberto(pedido)) continue;

      const tokens = await buscarEmissao(pedido.nonce, identidade.IdentidadeCriptografica);
      if (!tokens) continue;

      for (const token of tokens) {
        try {
          await this.ProcessarResposta(token, identidade);
          totalRespostas++;
        } catch {
          // Ignora tokens inválidos ou duplicados
        }
      }

      const perfilAtual = this._ServicoIdentidades.ObterDadosPerfilPorNumero(identidade.Numero);
      if (
        perfilAtual &&
        perfilAtual.pedido &&
        perfilAtual.pedido.nonce === pedido.nonce &&
        !perfilAtual.pedido.recusa
      ) {
        await this._ServicoIdentidades.GuardarPerfil(identidade.Numero, {
          pedido: { ...perfilAtual.pedido, nonce: null, respondido: Date.now() }
        });
      }
      await fsApagar('fila-emissao', pedido.nonce);
    }

    const acessosAguardando = this.ObterPedidosAcesso().filter(
      (item) => item.data.status === 'aguardando'
    );
    for (const acesso of acessosAguardando) {
      const proprietario = this._ServicoIdentidades.ObterIdentidadePorDid(acesso.data.did);
      if (!proprietario) continue;

      const tokens = await buscarEmissao(acesso.data.nonce, proprietario.IdentidadeCriptografica);
      if (!tokens) continue;

      for (const token of tokens) {
        try {
          await this.ProcessarResposta(token, proprietario);
          totalRespostas++;
        } catch {
          // Ignora tokens inválidos ou duplicados
        }
      }
      await fsApagar('fila-emissao', acesso.data.nonce);
    }

    return totalRespostas;
  }

  async ProcessarResposta(token, identidade) {
    const { header, payload } = decodeJWT(token);
    if (header.typ === 'recusa+jwt') {
      return this.AceitarRecusa(token, identidade);
    }
    if (vcType(payload) === 'BadgeCredential') {
      return this.AceitarCracha(token);
    }
    return this.AceitarCredencial(token);
  }

  async AceitarCracha(token) {
    const resultado = await verifyJWT(token, undefined, { strictSignature: false, ignoreExp: true });
    const payload = resultado.payload;

    if (resultado.header.typ !== 'vc+jwt' || !payload.vc || vcType(payload) !== 'BadgeCredential') {
      throw new Error('Isto não é um crachá de acesso.');
    }
    if (!resultado.ok) {
      throw new Error('A assinatura não confere: o crachá foi alterado.');
    }
    if (!this._ServicoIdentidades.ObterIdentidadePorDid(payload.sub)) {
      throw new Error('Este crachá foi emitido para outro DID.');
    }

    const pedidoCorrespondente = this.ObterPedidosAcesso().some(
      (item) => item.data.srvDid === resultado.did && item.data.did === payload.sub
    );
    if (!pedidoCorrespondente) {
      throw new Error('Este crachá não é de um serviço a quem você pediu acesso.');
    }

    const instanteAtual = now();
    if (payload.exp && payload.exp <= instanteAtual) {
      throw new Error(`Este crachá venceu em ${fmtDate(payload.exp * 1000)}.`);
    }
    if (payload.nbf && payload.nbf > instanteAtual + PoliticaCredencial.ToleranciaRelogioSegundos) {
      throw new Error(`Este crachá só vale a partir de ${fmtDate(payload.nbf * 1000)}.`);
    }
    if (this._ServicoIdentidades.ObterCredenciais().some((item) => item.data.jti === payload.jti)) {
      throw new Error('Este crachá já está na carteira.');
    }

    const agoraMs = Date.now();
    const nomeApp = (payload.vc.credentialSubject || {}).app;
    await this._SalvarItem.Executar(ses, {
      type: 'cred',
      title: 'Crachá',
      vtype: 'BadgeCredential',
      jwt: resultado.tok,
      jti: payload.jti,
      sub: payload.sub,
      issuerName: vcIssuerName(payload),
      issuerDid: resultado.did,
      iat: payload.iat,
      exp: payload.exp || 0,
      created: agoraMs,
      updated: agoraMs
    });

    const acessosPendentes = this.ObterPedidosAcesso().filter(
      (item) =>
        item.data.srvDid === resultado.did &&
        item.data.did === payload.sub &&
        item.data.status === 'aguardando' &&
        item.data.apps.includes(nomeApp)
    );

    for (const acesso of acessosPendentes) {
      const aplicativosRestantes = acesso.data.apps.filter((app) => app !== nomeApp);
      if (aplicativosRestantes.length > 0) {
        await this._SalvarItem.Executar(ses, { ...acesso.data, apps: aplicativosRestantes }, acesso.rec.id);
      } else {
        ses.items = ses.items.filter((item) => item.rec.id !== acesso.rec.id);
        await this._Repositorio.salvar('items', ses.items);
      }
    }

    return 'Crachá guardado';
  }

  async AceitarCredencial(token) {
    const resultado = await verifyJWT(token, undefined, {
      strictSignature: false,
      ignoreExp: true,
      ignoreNbf: true
    });
    const payload = resultado.payload;

    if (!payload.vc || resultado.header.typ !== 'vc+jwt') {
      throw new Error('Isto não é uma credencial verificável.');
    }
    if (!resultado.ok) {
      throw new Error('A assinatura não confere: a credencial foi alterada ou não foi emitida por quem diz.');
    }

    const proprietario = this._ServicoIdentidades.ObterIdentidadePorDid(payload.sub);
    if (!proprietario) {
      throw new Error('Esta credencial foi emitida para outro DID.');
    }

    const instanteAtual = now();
    if (payload.exp && payload.exp <= instanteAtual) {
      throw new Error(`Esta credencial venceu em ${fmtDate(payload.exp * 1000)}. Peça uma nova ao emissor.`);
    }
    if (payload.nbf && payload.nbf > instanteAtual + PoliticaCredencial.ToleranciaRelogioSegundos) {
      throw new Error(`Esta credencial só vale a partir de ${fmtDate(payload.nbf * 1000)}.`);
    }
    if (this._ServicoIdentidades.ObterCredenciais().some((item) => item.data.jti === payload.jti)) {
      throw new Error('Esta credencial já está na carteira.');
    }

    const dadosPerfil = this._ServicoIdentidades.ObterDadosPerfilPorNumero(proprietario.Numero);
    if (!dadosPerfil || !dadosPerfil.pedido || dadosPerfil.pedido.gov !== resultado.did) {
      throw new Error('Esta aprovação não veio da Governança a quem você pediu.');
    }

    const tipoCredencial = vcType(payload);
    const agoraMs = Date.now();
    await this._SalvarItem.Executar(ses, {
      type: 'cred',
      title: vcLabel(tipoCredencial),
      vtype: tipoCredencial,
      jwt: resultado.tok,
      jti: payload.jti,
      sub: payload.sub,
      issuerName: vcIssuerName(payload),
      issuerDid: resultado.did,
      iat: payload.iat,
      exp: payload.exp || 0,
      created: agoraMs,
      updated: agoraMs
    });

    return 'Credencial guardada';
  }

  async AceitarRecusa(token, identidade) {
    const resultado = await verifyJWT(token, 'recusa+jwt', { strictSignature: false });
    const payload = resultado.payload;

    if (!resultado.ok) {
      throw new Error('A assinatura da recusa não confere.');
    }
    if (!this._ServicoIdentidades.ObterIdentidadePorDid(payload.sub)) {
      throw new Error('Esta recusa é para outro DID.');
    }

    const motivo = String(payload.motivo || 'Sem motivo');
    const pedidoAcesso = this.ObterPedidosAcesso().find(
      (item) => item.data.nonce === payload.nonce && item.data.srvDid === resultado.did
    );

    if (pedidoAcesso) {
      await this._SalvarItem.Executar(
        ses,
        { ...pedidoAcesso.data, status: 'recusado', motivo },
        pedidoAcesso.rec.id
      );
      return 'Recusa registrada';
    }

    const dadosPerfil = identidade
      ? this._ServicoIdentidades.ObterDadosPerfilPorNumero(identidade.Numero)
      : null;

    if (
      dadosPerfil &&
      dadosPerfil.pedido &&
      dadosPerfil.pedido.nonce === payload.nonce &&
      dadosPerfil.pedido.gov === resultado.did
    ) {
      await this._ServicoIdentidades.GuardarPerfil(identidade.Numero, {
        pedido: { ...dadosPerfil.pedido, recusa: motivo }
      });
      return 'Recusa registrada';
    }

    throw new Error('Não há pedido seu com este número.');
  }
}
