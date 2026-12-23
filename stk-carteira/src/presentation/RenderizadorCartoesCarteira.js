/* ================= stk-carteira :: Camada de Apresentação :: Renderizador de Cartões ================= */

/**
 * Builder / View Renderer responsável pela geração segura (anti-XSS) dos cartões da Carteira.
 */
class RenderizadorCartoesCarteira {
  constructor(servicoIdentidades) {
    this._ServicoIdentidades = servicoIdentidades;
  }

  CriarHtmlCartaoPedidoIdentidade(identidade) {
    const pedido = this._ServicoIdentidades.ObterDadosPerfilPorNumero(identidade.Numero).pedido;
    const estado = this._ServicoIdentidades.AvaliarEstadoIdentidade(identidade);
    const estaAberto = estado === 'aguardando';
    const classeStatus = estaAberto ? 'warn' : 'no';
    const textoStatus = estaAberto
      ? 'Aguardando'
      : pedido.recusa
      ? `Reprovada: ${pedido.recusa}`
      : 'Pedido vencido: peça de novo';

    return (
      `<div class="glass flat card pend idpend" data-idpend="${esc(String(identidade.Numero))}">` +
      `<div class="kr" style="padding:0">` +
      `<div class="h"><small>Identidade · ${esc(identidade.ObterDescricaoPerfil())}</small>` +
      `<span class="pill ${classeStatus}">${esc(textoStatus)}</span></div>` +
      `<div class="v">${esc(identidade.Nome || pedido.nome || 'Sem nome')}</div>` +
      `<div class="v sub" style="margin-top:4px">${esc(shortDid(identidade.IdentidadeCriptografica.did))} · pedido em ${fmtDate(pedido.at)}</div>` +
      `<button class="link" data-idcancel="${esc(String(identidade.Numero))}" style="margin:6px 0 0;padding:0;font-size:13px">${estaAberto ? 'Cancelar pedido' : 'Dispensar'}</button>` +
      `</div></div>`
    );
  }

  CriarHtmlCartaoAcesso(registro) {
    const dados = registro.data;
    const recusado = dados.status === 'recusado';
    return (
      `<div class="glass flat card pend acesso" data-acesso="${esc(dados.nonce)}">` +
      `<div class="kr" style="padding:0">` +
      `<div class="h"><small>Acesso a ${esc(dados.apps.join(', '))}</small>` +
      `<span class="pill ${recusado ? 'no' : 'warn'}">${recusado ? 'Recusado: ' + esc(dados.motivo || '') : 'Aguardando'}</span></div>` +
      `<div class="v">${esc(dados.servico)}</div>` +
      `<div class="v sub" style="margin-top:4px">${esc(dados.perfil)} · pedido em ${fmtDate(dados.at)}</div>` +
      `</div></div>`
    );
  }

  CriarHtmlCartaoCracha(registro, comoDiv) {
    const dados = registro.data;
    const estado = PoliticaCredencial.AvaliarEstado(dados);
    const tag = comoDiv ? 'div' : 'button';
    const payload = decodeJWT(dados.jwt).payload;
    const sujeito = (payload.vc && payload.vc.credentialSubject) || {};
    const chaveCracha = cvKey(dados.jti);
    const didSujeito = this._ServicoIdentidades.ObterSujeitoCredencial(dados);
    const proprietario = this._ServicoIdentidades.ObterIdentidadePorDid(didSujeito);
    const atributoId = comoDiv ? '' : `data-cid="${esc(registro.rec.id)}"`;

    return (
      `<${tag} class="cred g-BadgeCredential cracha ${estado.Codigo === 'no' ? 'dim' : ''}" ${atributoId}>` +
      `<div class="r1"><b class="tipo">CRACHÁ: APP ${esc(sujeito.app || '')}</b>${ic('badge')}</div>` +
      `<div class="main">${esc(sujeito.servico || dados.issuerName)}</div>` +
      `<div class="did"><span class="mono cv" title="${esc(chaveCracha)}">${esc(chaveCracha)}</span>` +
      `<span class="cp" role="button" tabindex="0" aria-label="Copiar cv:key" data-copydid="${esc(chaveCracha)}" data-copylabel="cv:key copiada">${ic('copy')}</span></div>` +
      `<div class="r3"><span class="quem">Identidade: ${esc(proprietario ? proprietario.ObterDescricaoPerfil() : shortDid(didSujeito))}</span>` +
      `<span class="pill on-card">${esc(estado.Rotulo)}</span></div></${tag}>`
    );
  }

  CriarHtmlCartaoCredencial(registro, comoDiv) {
    if (registro.data.vtype === 'BadgeCredential') {
      return this.CriarHtmlCartaoCracha(registro, comoDiv);
    }

    const dados = registro.data;
    const estado = PoliticaCredencial.AvaliarEstado(dados);
    const tag = comoDiv ? 'div' : 'button';
    const didSujeito = this._ServicoIdentidades.ObterSujeitoCredencial(dados);
    const proprietario =
      dados.vtype === 'IdentityCredential'
        ? this._ServicoIdentidades.ObterIdentidadePorDid(didSujeito)
        : null;
    const rotuloTipo = proprietario ? proprietario.ObterDescricaoPerfil() : vcLabel(dados.vtype);
    const atributoId = comoDiv ? '' : `data-cid="${esc(registro.rec.id)}"`;

    return (
      `<${tag} class="cred g-${esc(dados.vtype)}${proprietario ? ' p-' + esc(proprietario.Perfil) : ''} ${estado.Codigo === 'no' ? 'dim' : ''}" ${atributoId}>` +
      `<div class="r1"><b class="tipo">${esc(rotuloTipo)}</b>${ic('badge')}</div>` +
      `<div class="main">${esc(PoliticaCredencial.ExtrairTituloPrincipal(dados))}</div>` +
      `<div class="did"><span class="mono" title="${esc(didSujeito)}">${esc(shortDid(didSujeito))}</span>` +
      `<span class="cp" role="button" tabindex="0" aria-label="Copiar DID" data-copydid="${esc(didSujeito)}">${ic('copy')}</span></div>` +
      `<div class="r3"><span class="emissor">${esc(dados.issuerName)}</span>` +
      `<span class="pill on-card">${esc(estado.Rotulo)}</span></div></${tag}>`
    );
  }
}
