/* ================= stk-governanca :: Application :: Emissão & Conferência de Pedidos ================= */
class ConferirPedidoGovernancaUseCase {
  constructor(bus) {
    this._bus = bus;
  }

  async executar(tok, { estado, meuDid, filaAtual }) {
    const r = await verifyJWT(tok, undefined, { strictSignature: false, ignoreExp: true });
    const p = r.payload;
    if (r.header.typ !== 'pedido+jwt') {
      throw new Error('Isto não é um pedido. Na carteira: + › Solicitar aprovação de identidade. No Serviços: + › Solicitar aprovação de emissão.');
    }
    if (!r.ok) throw new Error('A assinatura do pedido não confere: ele foi alterado ou não foi assinado por este DID.');
    if (p.exp && p.exp < now()) throw new Error('Este pedido expirou. Peça um novo ao titular.');
    if (p.aud && p.aud !== 'emissor' && p.aud !== meuDid) {
      throw new Error('Este pedido foi feito para outro emissor. Peça ao titular um pedido para este emissor.');
    }
    if (VC_TYPES[p.wanted] && VC_TYPES[p.wanted].servicos) {
      throw new Error('Este é um pedido de crachá. Ele vai para o serviço que dá o acesso, não para a Governança.');
    }
    if (!p.nonce) throw new Error('O pedido não tem número único. Peça um novo ao titular.');
    if (estado.issued.some(i => i.nonce && i.nonce === p.nonce)) throw new Error('Este pedido já foi atendido. Peça um novo ao titular.');
    if ((estado.recusas || []).some(x => x.nonce === p.nonce)) throw new Error('Este pedido já foi recusado. A pessoa pode enviar um pedido novo.');
    if (filaAtual.some(f => f.nonce === p.nonce)) throw new Error('Este pedido já está na fila.');
    return r;
  }
}

class EmitirCredencialGovernancaUseCase {
  static UNICO = Object.freeze({ IdentityCredential: 'Substituída por nova Identidade' });

  constructor(bus) {
    this._bus = bus;
  }

  _validarCamposPermitidos(claims, permitidos, quem) {
    const extra = Object.keys(claims).find(k => !permitidos.includes(k));
    if (extra) throw new Error(`${quem} leva só ${permitidos.join(' e ')}. Tire o campo “${extra}”.`);
  }

  async executar({ estado, meuDid, sub, type, claims, days, holderName, nonce, apelido, registrarAto, salvarEstado }) {
    const pii = piiProblem({ ...claims, ...(holderName ? { titular: holderName } : {}) });
    if (pii) throw new Error(pii);
    if (!VC_TYPES[type] || VC_TYPES[type].servicos) throw new Error('A Governança não emite este tipo de credencial.');

    let claimsFinais = claims;
    if (type === 'IdentityCredential') {
      this._validarCamposPermitidos(claimsFinais, ['nome'], 'A Identidade');
      if (!String(claimsFinais.nome || '').trim()) throw new Error('A Identidade precisa do nome do titular.');
    }
    if (type === 'ServiceAccreditationCredential') {
      this._validarCamposPermitidos(claimsFinais, ['servico'], 'O credenciamento');
      if (sub === meuDid) throw new Error('A Governança não credencia a si mesma.');
      if (!String(claimsFinais.servico || '').trim()) throw new Error('O credenciamento precisa do nome do serviço.');
      claimsFinais = { servico: String(claimsFinais.servico).trim() };
    }

    const n = ++estado.seq;
    const iat = now();
    const jti = 'urn:uuid:' + crypto.randomUUID();
    const payload = {
      iss: meuDid,
      sub,
      iat,
      nbf: iat,
      jti,
      vc: {
        '@context': VC_CONTEXT,
        type: ['VerifiableCredential', type],
        issuer: { id: meuDid, name: estado.name },
        issuanceDate: new Date(iat * 1000).toISOString(),
        credentialSubject: { id: sub, ...claimsFinais },
        credentialStatus: { id: `${meuDid}#status-${n}`, type: 'SysteknaStatusRegistry', statusListIndex: n }
      }
    };
    if (days) payload.exp = iat + days * 86400;

    const jwt = await signJWT('vc+jwt', payload);
    const motivoRevogacao = EmitirCredencialGovernancaUseCase.UNICO[type];
    const antigas = motivoRevogacao
      ? estado.issued.filter(i => i.sub === sub && i.type === type && !i.revoked && !(i.exp && i.exp < iat))
      : [];

    estado.issued.push({
      n, jti, sub, type, claims: claimsFinais, iat, exp: payload.exp || 0,
      holderName: holderName || '', apelido: apelido || '', nonce: nonce || null, revoked: false
    });

    await registrarAto(
      'emissao',
      `${type === 'IdentityCredential' ? 'Identidade aprovada' : vcLabel(type) + ' emitida'} para ${holderName || shortDid(sub)}${apelido ? ' (' + apelido + ')' : ''}`,
      jti
    );
    this._bus.publicar(new DomainEvent(DOMAIN_EVENTS.CREDENCIAL_EMITIDA, 'stk-governanca', { jti, type, sub }));

    for (const a of antigas) {
      a.revoked = true;
      a.revokedAt = Date.now();
      a.reason = motivoRevogacao;
      await registrarAto('revogacao', `${vcLabel(type)} nº ${a.n} de ${a.holderName || shortDid(a.sub)} revogada: ${motivoRevogacao}`, a.jti);
      this._bus.publicar(new DomainEvent(DOMAIN_EVENTS.CREDENCIAL_REVOGADA, 'stk-governanca', { jti: a.jti, motivo: motivoRevogacao }));
    }

    await salvarEstado();
    return jwt;
  }
}
