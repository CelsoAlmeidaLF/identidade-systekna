/* ================= stk-governanca :: Application :: Verificação de Apresentações ================= */
class VerificarApresentacaoGovernancaUseCase {
  static CLOCK_SKEW = 60;
  static UNVERIFIABLE_MSG = 'Emitida por outro emissor: o status não pode ser conferido aqui.';

  async gerarDesafio({ estado, meuDid, type, purpose, onToken, salvarEstado }) {
    const nonce = b64u.enc(rnd(18));
    const iat = now();
    const token = embrulhar(await signJWT('desafio+jwt', {
      iss: meuDid, name: estado.name, nonce, purpose, accept: type, iat, exp: iat + 600
    }));
    if (onToken) onToken(token);
    estado.challenges = estado.challenges.filter(c => c.exp > iat - 86400);
    estado.challenges.push({ nonce, type, purpose, iat, exp: iat + 600, used: false });
    await salvarEstado();
    return token;
  }

  async verificar(tok, { estado, meuDid, minhasChavesFn, trustedNameFn }) {
    const checks = [];
    const add = (ok, label, detail) => checks.push({ ok, label, detail });
    let vp;
    try {
      vp = await verifyJWT(tok, undefined, { strictSignature: false, ignoreExp: true });
    } catch (e) {
      add(false, 'Formato', esc(e.message));
      return { checks };
    }
    if (vp.header.typ !== 'vp+jwt') {
      add(false, 'Formato', vp.payload.vc
        ? 'Isto é uma credencial sozinha, sem apresentação. Peça ao titular para responder a um desafio: só assim ele prova que é o dono.'
        : 'Isto não é uma apresentação.');
      return { checks };
    }
    const p = vp.payload;
    add(vp.ok, 'Assinatura do titular', vp.ok ? `Assinada pela chave de ${esc(shortDid(vp.did))}.` : 'A apresentação foi alterada ou não foi assinada por este titular.');
    const ch = estado.challenges.find(c => c.nonce === p.nonce);
    const chOk = !!ch && p.aud === meuDid && !ch.used;
    add(chOk, 'Desafio deste emissor', !ch ? 'O desafio não foi gerado aqui.' : p.aud !== meuDid ? 'A apresentação foi feita para outro verificador.' : ch.used ? 'Este desafio já foi usado. Pode ser uma cópia sendo reaproveitada.' : `Responde ao desafio “${esc(ch.purpose)}”.`);
    add(!!ch && ch.exp > now() && p.exp > now(), 'Dentro do prazo', p.exp <= now() ? 'A apresentação expirou. Gere um novo desafio.' : ch && ch.exp <= now() ? 'O desafio expirou.' : 'Apresentada dentro dos prazos.');

    const vcTok = p.vp && p.vp.verifiableCredential && p.vp.verifiableCredential[0];
    if (!vcTok) { add(false, 'Credencial', 'A apresentação não contém credencial.'); return { checks, ch }; }

    let vc;
    try {
      vc = await verifyJWT(vcTok, 'vc+jwt', { strictSignature: false, ignoreExp: true, ignoreNbf: true });
    } catch (e) {
      add(false, 'Credencial', esc(e.message));
      return { checks, ch };
    }
    const q = vc.payload;
    const t = vcType(q);
    add(vc.ok, 'Assinatura do emissor', vc.ok ? `Assinada por ${esc(vcIssuerName(q))}.` : 'A credencial foi alterada depois de emitida.');
    add(q.sub === vp.did, 'Credencial pertence ao titular', q.sub === vp.did ? 'O DID da credencial é o mesmo de quem apresentou.' : 'A credencial é de outra pessoa.');
    const tn = trustedNameFn(vc.did);
    add(!!tn, 'Emissor confiável', tn ? `${esc(tn)} está na lista de confiança.` : 'Este emissor não está na sua lista de confiança.');

    if (minhasChavesFn().includes(vc.did)) {
      const rec = estado.issued.find(i => i.jti === q.jti);
      add(!!rec && !rec.revoked, 'Não revogada', !rec ? 'Não consta no registro de emissões.' : rec.revoked ? `Revogada em ${fmtDate(rec.revokedAt)}: ${esc(rec.reason)}.` : 'Ativa no registro de emissões.');
    } else {
      add(estado.acceptUnverifiable ? null : false, 'Não revogada', VerificarApresentacaoGovernancaUseCase.UNVERIFIABLE_MSG);
    }

    const t0 = now();
    const early = q.nbf && q.nbf > t0 + VerificarApresentacaoGovernancaUseCase.CLOCK_SKEW;
    const late = q.exp && q.exp <= t0;
    add(!early && !late, 'Dentro da validade', early ? `Só vale a partir de ${fmtDate(q.nbf * 1000)}.` : q.exp ? (late ? `Expirou em ${fmtDate(q.exp * 1000)}.` : `Válida até ${fmtDate(q.exp * 1000)}.`) : 'Sem data de validade.');
    if (ch && ch.type !== 'any') {
      add(t === ch.type, 'Tipo exigido', t === ch.type ? `${esc(vcLabel(t))}, como pedido.` : `O desafio pedia ${esc(vcLabel(ch.type))} e veio ${esc(vcLabel(t))}.`);
    }
    return { checks, ch, q, holder: vp.did, chOk };
  }
}
