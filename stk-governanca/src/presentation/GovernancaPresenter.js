/* ================= stk-governanca :: Camada de Apresentação :: Apresentador da Governança ================= */

let st = null;

/**
 * Apresentador Principal (Presenter / Facade Pattern) da Governança Systekna.
 */
class ApresentadorGovernanca {
  static RotulosTipoCredencial = Object.freeze({
    IdentityCredential: 'Identidade',
    ServiceAccreditationCredential: 'Serviço',
    CustomCredential: 'Personalizada'
  });

  constructor(container) {
    this._Container = container;
    this.Estado = null;
    this.PedidoAtual = null;
    this.ItemFilaAtual = null;
    this.FiltroFila = 'aguardando';
    this.RotacaoEmAndamento = null;
  }

  /* ================= Ciclo de Vida e Estado ================= */

  async CarregarSessao() {
    this.Estado = await this._Container.CarregarGovernanca.Executar(async (estadoInicial) => {
      this.Estado = estadoInicial;
      st = estadoInicial;
      await ato('abertura', 'Livro aberto e Governança criada', ses.did);
      await save();
    });
    st = this.Estado;
  }

  EntrarNaAplicacao() {
    $('#whoLabel').textContent = this.Estado.name;
    this.PreencherSeletoresTipo();
    mountCommonSettings($('#commonSet'));
    setView('vPanel');
    this.PublicarNoDiretorio();
    iniciarFilas(() => this.SincronizarFila(false));
  }

  AoTrocarVisao(visao) {
    if (visao === 'vPanel') this.RenderizarPainel();
    if (visao === 'vIssue') this.RenderizarFila();
    if (visao === 'vGov') this.RenderizarGovernanca();
  }

  AoBloquearSessao() {
    pararFilas();
    this.Estado = null;
    st = null;
    this.PedidoAtual = null;
    this.ItemFilaAtual = null;
    $('#iFilaV').hidden = false;

    [
      '#pAtos', '#pBook', '#iWho', '#iClaims', '#vpOut',
      '#gTrust', '#gIssued', '#iOk', '#iFila', '#iqRes', '#iqH'
    ].forEach((seletor) => {
      const elemento = $(seletor);
      if (elemento) elemento.innerHTML = '';
    });

    ['#iJwt', '#vChalT', '#vpT'].forEach((seletor) => {
      const elemento = $(seletor);
      if (elemento) elemento.value = '';
    });

    ['#iForm', '#iOut', '#vChal'].forEach((seletor) => {
      const elemento = $(seletor);
      if (elemento) elemento.hidden = true;
    });

    $('#whoLabel').textContent = 'Governança Systekna';
  }

  DesativarAntesDeApagar() {
    return this.Estado ? desativarDiretorio('governanca', this.Estado.name) : null;
  }

  async ExportarDadosBackup() {
    return this.Estado;
  }

  async ImportarDadosBackup(dados) {
    return this._Container.ImportarBackup.Executar(dados, chaves, async (estadoRestaurado) => {
      this.Estado = estadoRestaurado;
      st = estadoRestaurado;
      await save();
      $('#whoLabel').textContent = this.Estado.name;
      this.RenderizarPainel();
    });
  }

  ObterFilaLocal() {
    if (!this.Estado.fila) {
      this.Estado.fila = [];
    }
    return this.Estado.fila;
  }

  ObterNomeConfiavel(did) {
    if (minhas().includes(did)) {
      return this.Estado.name;
    }
    const emissorConfiavel = this.Estado.trust.find((item) => item.did === did);
    return emissorConfiavel ? emissorConfiavel.name : undefined;
  }

  FormatarIdentificacaoFila(item) {
    const base = item.nome || shortDid(item.did);
    return item.apelido ? `${base} (${item.apelido})` : base;
  }

  PublicarNoDiretorio() {
    return publicarDiretorio('governanca', this.Estado.name).catch(() => {});
  }

  /* ================= Painel ================= */

  async RenderizarPainel() {
    if (!this.Estado) return;

    $('#pName').textContent = this.Estado.name;
    $('#sA').textContent = this.Estado.issued.filter((item) => issStatus(item)[0] === 'ok').length;
    $('#sR').textContent = this.Estado.issued.filter((item) => item.revoked).length;
    $('#sT').textContent = this.Estado.trust.length;
    $('#sV').textContent = this.Estado.verifs;

    this.RenderizarFila();
    $('#pAtos').innerHTML = this.Estado.book
      .slice(-6)
      .reverse()
      .map((registro) => atoRow(registro))
      .join('');

    const integridade = await checkBook();
    $('#pBook').innerHTML = integridade.ok
      ? verdictHtml(
          true,
          'Livro íntegro',
          `${integridade.n} ${integridade.n === 1 ? 'ato encadeado e assinado' : 'atos encadeados e assinados'} pelo emissor.`
        )
      : verdictHtml(
          false,
          'Livro adulterado',
          `A corrente se rompe no ato nº ${integridade.at}. Restaure um backup.`
        );
    $('#pBook').firstElementChild.style.marginTop = '0';
  }

  /* ================= Fila e Emissão ================= */

  PreencherSeletoresTipo() {
    const opcoes = Object.entries(VC_TYPES)
      .filter(([, definicao]) => !definicao.servicos)
      .map(([chave, definicao]) => `<option value="${esc(chave)}">${esc(definicao.label)}</option>`)
      .join('');

    $('#iType').innerHTML = opcoes;
    $('#vType').innerHTML = `<option value="any">Qualquer credencial</option>${opcoes}`;
  }

  CriarLinhaAfirmacao(chave, valor) {
    return (
      `<div class="claim">` +
      `<label class="f"><span>Campo</span><input data-ck value="${esc(chave)}" autocomplete="off" autocapitalize="none"></label>` +
      `<label class="f"><span>Valor</span><input data-cv value="${esc(valor)}" autocomplete="off"></label>` +
      `<button class="mini" data-rm aria-label="Remover campo">${ic('minus')}</button></div>`
    );
  }

  ObterValorPadraoDoPedido(chave, valorPadrao) {
    const payload = this.PedidoAtual && this.PedidoAtual.payload;
    if (!payload) return valorPadrao;
    if (chave === 'nome' || chave === 'servico') return payload.name || '';
    return valorPadrao;
  }

  DesenharAfirmacoes() {
    const tipoSelecionado = $('#iType').value;
    $('#iClaims').innerHTML = VC_TYPES[tipoSelecionado].claims
      .map(([chave, valor]) => this.CriarLinhaAfirmacao(chave, this.ObterValorPadraoDoPedido(chave, valor)))
      .join('');
  }

  async ConferirPedido(token) {
    return this._Container.ConferirPedido.executar(token, {
      estado: this.Estado,
      meuDid: ses.did,
      filaAtual: this.ObterFilaLocal()
    });
  }

  ResponderFila(item, tokens) {
    return enviarEmissao(item.did, item.x, item.nonce, tokens);
  }

  async SincronizarFila(manual) {
    if (!this.Estado) return;
    const elementoDica = $('#iqH');
    const erros = [];
    let totalNovos = 0;

    for (const documento of await buscarSolicitacoes()) {
      if (documento.erro) {
        await fsApagar('fila-solicitacao', documento.id);
        continue;
      }

      try {
        const resultado = await this.ConferirPedido(documento.tok);
        const payload = resultado.payload;
        if (typeof payload.x !== 'string') {
          throw new Error('O pedido não traz a chave de cifragem de quem pediu: a resposta não teria como voltar.');
        }
        parseXKey(payload.x);

        const itemFila = {
          nonce: payload.nonce,
          tok: resultado.tok,
          did: resultado.did,
          x: payload.x,
          tipo: VC_TYPES[payload.wanted] ? payload.wanted : 'IdentityCredential',
          nome: payload.name || '',
          apelido: payload.apelido || '',
          exp: payload.exp || 0,
          recebido: Date.now(),
          status: 'aguardando'
        };

        this.ObterFilaLocal().push(itemFila);
        totalNovos++;
        const rotuloTipo = ApresentadorGovernanca.RotulosTipoCredencial[itemFila.tipo] || vcLabel(itemFila.tipo);
        await ato('pedido', `Pedido de ${rotuloTipo} recebido: ${this.FormatarIdentificacaoFila(itemFila)}`, resultado.did);
      } catch (erro) {
        erros.push(erro.message);
      }

      await fsApagar('fila-solicitacao', documento.id);
    }

    if (totalNovos > 0) await save();

    if (totalNovos > 0 || erros.length > 0 || manual) {
      if (totalNovos > 0) {
        const sufixoErros = erros.length
          ? `; ${erros.length} recusado${erros.length === 1 ? '' : 's'} na conferência`
          : '';
        elementoDica.textContent = `${totalNovos} ${totalNovos === 1 ? 'pedido novo' : 'pedidos novos'} na fila${sufixoErros}.`;
      } else if (erros.length > 0) {
        elementoDica.textContent = `${erros.length} pedido${erros.length === 1 ? '' : 's'} recusado${erros.length === 1 ? '' : 's'} na conferência.`;
      } else {
        elementoDica.textContent = 'Nenhum pedido novo.';
      }
      elementoDica.classList.toggle('bad', erros.length > 0);
      $('#iqRes').innerHTML = erros.map((mensagem) => verdictHtml(false, 'Pedido não entrou', esc(mensagem))).join('');
    }

    this.RenderizarFila();
    if ($('#vPanel').classList.contains('on')) this.RenderizarPainel();
    if (totalNovos > 0) {
      toast(totalNovos === 1 ? 'Pedido novo na fila' : `${totalNovos} pedidos novos na fila`);
    }
  }

  RenderizarFila() {
    if (!this.Estado) return;

    const filaLocal = this.ObterFilaLocal();
    const contarPorStatus = (status) => filaLocal.filter((item) => item.status === status).length;
    const totalAguardando = contarPorStatus('aguardando');

    $('#pFilaN').textContent = totalAguardando
      ? `${totalAguardando} ${totalAguardando === 1 ? 'pedido aguardando' : 'pedidos aguardando'}`
      : 'Fila vazia';

    const rotulosAbas = { aguardando: 'Aguardando', aprovado: 'Aprovados', reprovado: 'Reprovados' };
    $('#iSeg').querySelectorAll('button').forEach((botao) => {
      const status = botao.dataset.f;
      const quantidade = contarPorStatus(status);
      botao.textContent = `${rotulosAbas[status]}${quantidade ? ` (${quantidade})` : ''}`;
    });

    const itensFiltrados = filaLocal.filter((item) => item.status === this.FiltroFila).slice().reverse();
    if (!itensFiltrados.length) {
      const mensagensVazias = {
        aguardando: 'Nenhum pedido aguardando.',
        aprovado: 'Nenhum pedido aprovado.',
        reprovado: 'Nenhum pedido reprovado.'
      };
      $('#iFila').innerHTML = `<div class="empty">${mensagensVazias[this.FiltroFila]}</div>`;
      return;
    }

    const agora = now();
    $('#iFila').innerHTML = itensFiltrados
      .map((item) => {
        const vencido = EstadoGovernanca.PedidoEstaVencido(item, agora);
        const [classePill, rotuloPill] =
          item.status === 'aprovado'
            ? ['ok', 'Aprovado']
            : item.status === 'reprovado'
            ? ['no', 'Reprovado']
            : vencido
            ? ['no', 'Vencido']
            : ['warn', 'Aguardando'];

        const rotuloTipo = ApresentadorGovernanca.RotulosTipoCredencial[item.tipo] || vcLabel(item.tipo);
        const icone = item.tipo === 'ServiceAccreditationCredential' ? 'gov' : 'badge';

        return (
          `<button class="tx" data-fila="${esc(item.nonce)}">` +
          `<span class="dot">${ic(icone)}</span>` +
          `<span class="t"><b>${esc(rotuloTipo)}: ${esc(this.FormatarIdentificacaoFila(item))}</b>` +
          `<small><span class="mono">${esc(shortDid(item.did))}</span> · ${fmtTime(item.recebido)}${item.motivo ? ' · ' + esc(item.motivo) : ''}</small></span>` +
          `<span class="pill ${classePill}">${rotuloPill}</span></button>`
        );
      })
      .join('');
  }

  VoltarParaFila() {
    this.PedidoAtual = null;
    this.ItemFilaAtual = null;
    $('#iForm').hidden = true;
    $('#iOut').hidden = true;
    $('#iWho').innerHTML = '';
    $('#iFilaV').hidden = false;
    this.RenderizarFila();
  }

  ConfigurarModoCartao(tipo) {
    const ehIdentidade = tipo === 'IdentityCredential';
    const ehServico = tipo === 'ServiceAccreditationCredential';
    const modoCartao = ehIdentidade || ehServico;

    $('#iTypeF').hidden = modoCartao;
    $('#iClaims').hidden = modoCartao;
    $('#iAdd').hidden = modoCartao;
    $('#iRec').hidden = false;
    $('#iIdent').hidden = !ehIdentidade;
    $('#iSrv').hidden = !ehServico;
    $('#iGo').textContent = ehIdentidade
      ? 'Aprovar identidade'
      : ehServico
      ? 'Aprovar emissão'
      : 'Emitir credencial';

    if (ehIdentidade) this.RenderizarModoIdentidade();
    if (ehServico) this.RenderizarModoServico();
  }

  RenderizarModoServico() {
    const payload = this.PedidoAtual.payload;
    const aprovacaoAtiva = this.Estado.issued
      .filter(
        (item) =>
          item.sub === this.PedidoAtual.did &&
          item.type === 'ServiceAccreditationCredential' &&
          issStatus(item)[0] === 'ok'
      )
      .sort((a, b) => (b.exp || Infinity) - (a.exp || Infinity))[0];

    $('#iSrv').innerHTML =
      `<div class="list glass flat mt">` +
      `<div class="kr"><div class="h"><small>Serviço</small></div><div class="v" id="iSrvNome">${esc(payload.name || '')}</div></div>` +
      `<div class="kr"><div class="h"><small>DID</small></div><div class="v mono">${esc(this.PedidoAtual.did)}</div></div></div>` +
      (aprovacaoAtiva
        ? `<p class="note" id="iSrvAtiva">Este serviço já está aprovado${aprovacaoAtiva.exp ? ' até ' + fmtDate(aprovacaoAtiva.exp * 1000) : ', sem validade'}. Aprovar de novo renova a aprovação.</p>`
        : '');
  }

  RenderizarModoIdentidade() {
    const payload = this.PedidoAtual.payload;
    const identidadeAtiva = this.Estado.issued.find(
      (item) =>
        item.sub === this.PedidoAtual.did &&
        item.type === 'IdentityCredential' &&
        issStatus(item)[0] === 'ok'
    );

    $('#iIdent').innerHTML =
      `<div class="list glass flat mt">` +
      `<div class="kr"><div class="h"><small>Nome</small></div><div class="v" id="iIdNome">${esc(payload.name || '')}</div></div>` +
      `<div class="kr"><div class="h"><small>Perfil</small></div><div class="v" id="iIdApelido">${esc(payload.apelido || 'Identidade')}</div></div>` +
      `<div class="kr"><div class="h"><small>DID</small></div><div class="v mono">${esc(this.PedidoAtual.did)}</div></div></div>` +
      (identidadeAtiva
        ? `<p class="note">Este DID já tem uma identidade aprovada${identidadeAtiva.exp ? ' até ' + fmtDate(identidadeAtiva.exp * 1000) : ''}. Aprovar de novo substitui a anterior.</p>`
        : '');
  }

  async EmitirCredencial(sujeito, tipo, afirmacoes, dias, nomeTitular, numeroUnico, apelido) {
    return this._Container.EmitirCredencial.executar({
      estado: this.Estado,
      meuDid: ses.did,
      sub: sujeito,
      type: tipo,
      claims: afirmacoes,
      days: dias,
      holderName: nomeTitular,
      nonce: numeroUnico,
      apelido,
      registrarAto: ato,
      salvarEstado: save
    });
  }

  /* ================= Verificação e Governança ================= */

  async VerificarApresentacao(token) {
    return this._Container.VerificarApresentacao.verificar(token, {
      estado: this.Estado,
      meuDid: ses.did,
      minhasChavesFn: minhas,
      trustedNameFn: (did) => this.ObterNomeConfiavel(did)
    });
  }

  CriarLinhaVerificacao(checagem) {
    const classe = checagem.ok === true ? 'ok' : checagem.ok === false ? 'no' : 'na';
    const icone = checagem.ok === true ? 'check' : checagem.ok === false ? 'x' : 'minus';
    return `<div class="chk ${classe}"><span class="ci">${ic(icone)}</span><div><b>${esc(checagem.label)}</b><small>${checagem.detail}</small></div></div>`;
  }

  RenderizarGovernanca() {
    if (!this.Estado) return;

    $('#gName').value = this.Estado.name;
    $('#gDid').textContent = ses.did;
    $('#gRotAv').hidden = !(this.Estado.rotations || []).length;
    $('#gLeg').hidden = Boolean(ses.dom);
    $('#gPolV').textContent = this.Estado.acceptUnverifiable ? 'Aceitar' : 'Recusar';

    $('#gTrust').innerHTML =
      `<div class="tx"><span class="dot">${ic('gov')}</span><span class="t"><b>${esc(this.Estado.name)}</b><small>Este emissor</small></span><span class="pill ok">Você</span></div>` +
      this.Estado.trust
        .map(
          (emissor, indice) =>
            `<div class="tx"><span class="dot">${ic('shield')}</span><span class="t"><b>${esc(emissor.name)}</b><small class="mono">${esc(shortDid(emissor.did))}</small></span>` +
            `<button class="mini sm" data-untrust="${indice}" aria-label="Remover emissor">${ic('trash')}</button></div>`
        )
        .join('');

    const emitidas = this.Estado.issued.slice().reverse();
    $('#gIssN').textContent = emitidas.length ? `${emitidas.length} no total` : '';
    $('#gIssued').innerHTML = emitidas.length
      ? emitidas
          .slice(0, 40)
          .map((item) => {
            const [classe, rotulo] = issStatus(item);
            return (
              `<button class="tx" data-iss="${esc(String(item.n))}"><span class="dot">${ic('badge')}</span>` +
              `<span class="t"><b>${esc(vcLabel(item.type))}</b><small>${esc(item.holderName || shortDid(item.sub))}, ${fmtDate(item.iat * 1000)}</small></span>` +
              `<span class="pill ${classe}">${esc(rotulo)}</span></button>`
            );
          })
          .join('')
      : '<div class="empty">Nenhuma credencial emitida ainda.</div>';
  }

  async TrocarChaveGovernanca(pin) {
    const didAntigo = ses.did;
    const semente = await wordsToSeed(this.RotacaoEmAndamento.words);
    const novaIdentidade = await deriveIdentity(semente, APP.dominio);
    semente.fill(0);

    const assinaturaAceite = b64u.enc(
      await S.sign({ name: 'Ed25519' }, novaIdentidade.edPriv, te.encode(`${didAntigo}>${novaIdentidade.did}`))
    );

    await desativarDiretorio('governanca', this.Estado.name, { novo: novaIdentidade.did }).catch(() => {});

    const instanteAtual = now();
    const avisoRotacao = await signJWT('rotacao+jwt', {
      iss: didAntigo,
      novo: novaIdentidade.did,
      name: this.Estado.name,
      aceite: assinaturaAceite,
      iat: instanteAtual
    });

    if (!this.Estado.keys) {
      this.Estado.keys = [{ did: didAntigo, from: 1 }];
    }
    await ato('rotacao', `Chave trocada: ${shortDid(didAntigo)} → ${shortDid(novaIdentidade.did)}`, novaIdentidade.did);
    this.Estado.keys.push({ did: novaIdentidade.did, from: this.Estado.book.length + 1 });
    this.Estado.rotations = [...(this.Estado.rotations || []), avisoRotacao];

    ses.ent.fill(0);
    ses = { ...novaIdentidade, ent: new Uint8Array(this.RotacaoEmAndamento.ent), lang: 'pt', dom: APP.dominio };
    this.RotacaoEmAndamento.ent.fill(0);
    this.RotacaoEmAndamento = null;

    await ato('rotacao', 'Nova chave em uso: este ato já é assinado por ela', didAntigo);
    await writeLock(ses.ent, pin);
    await DB.set('guard', { fails: 0, until: 0 });
    await save();
    await DB.set('meta', { did: ses.did, lang: 'pt', dom: APP.dominio, created: Date.now() });

    const biometria = await DB.get('bioLock');
    if (biometria) {
      forgetPasskey(b64u.dec(biometria.cred));
      await DB.del('bioLock');
    }

    sheetClose = null;
    closeSheet();
    $('#didShort').textContent = shortDid(ses.did);
    this.RenderizarGovernanca();
    refreshBio();
    this.PublicarNoDiretorio();
    toast('Chave trocada. Copie o aviso para quem confia na Governança');
  }
}

const ApresentadorPrincipalGovernanca = new ApresentadorGovernanca(governancaContainer);

const APP = {
  db: 'systekna-cartorio',
  dominio: 'governanca',
  label: 'Governança',
  dataKeys: ['state'],
  createdMsg: 'Governança criada',
  autoDefault: 10,
  importHint: 'Substitui o livro e os registros desta Governança',
  howHtml:
    `<p><b>Papel.</b> A Governança é a raiz de confiança: aprova identidades (DID:KEY), credencia os serviços que emitem crachás e verifica credenciais.</p>` +
    `<p><b>Livro.</b> Cada ato guarda o hash SHA-256 do ato anterior e é assinado pelo emissor.</p>`,
  load: () => ApresentadorPrincipalGovernanca.CarregarSessao(),
  enter: () => ApresentadorPrincipalGovernanca.EntrarNaAplicacao(),
  onView: (visao) => ApresentadorPrincipalGovernanca.AoTrocarVisao(visao),
  onLock: () => ApresentadorPrincipalGovernanca.AoBloquearSessao(),
  antesDeApagar: () => ApresentadorPrincipalGovernanca.DesativarAntesDeApagar(),
  exportData: () => ApresentadorPrincipalGovernanca.ExportarDadosBackup(),
  importData: (dados) => ApresentadorPrincipalGovernanca.ImportarDadosBackup(dados)
};
