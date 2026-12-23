/* ================= stk-servicos :: Camada de Apresentação :: PainelServicoViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelo painel principal, catálogo de apps, livro e rotação de chave da Governança.
 */
class PainelServicoViewModel {
  VincularEventos() {
    $('#pAprov').onclick = (evento) => this.painelAprovacao_click(evento);
    $('#pAprov').addEventListener('keydown', (evento) => this.painelAprovacao_keydown(evento));
    wireSeg($('#usoSeg'), (botao) => {
      relDias = Number(botao.dataset.d);
      renderUso();
    });
    $('#usoApp').onchange = () => this.seletorAplicativoUso_change();
    $('#pAll').onclick = () => this.botaoVerLivro_click();
    $('#sIssued').onclick = (evento) => this.listaEmitidos_click(evento);
    $('#sGovRot').onclick = () => this.botaoImportarRotacaoGovernanca_click();
    $('#sApps').onclick = (evento) => this.listaAplicativos_click(evento);
    $('#sAppNovo').onclick = () => this.botaoNovoAplicativo_click();
    $('#dockAdd').onclick = () => this.botaoAdicionarServico_click();
  }

  painelAprovacao_click(evento) {
    const botaoCopiar = evento.target.closest('[data-copydid]');
    if (botaoCopiar) {
      evento.preventDefault();
      copy(botaoCopiar.dataset.copydid, 'DID copiado');
      return;
    }
    const botaoAplicativo = evento.target.closest('[data-app]');
    if (botaoAplicativo) cartaoDoApp(botaoAplicativo.dataset.app);
  }

  painelAprovacao_keydown(evento) {
    const botaoCopiar = evento.target.closest('[data-copydid]');
    if (botaoCopiar && (evento.key === 'Enter' || evento.key === ' ')) {
      evento.preventDefault();
      evento.stopPropagation();
      copy(botaoCopiar.dataset.copydid, 'DID copiado');
    }
  }

  seletorAplicativoUso_change() {
    relApp = $('#usoApp').value;
    renderUso();
  }

  botaoVerLivro_click() { showBook(); }

  listaEmitidos_click(evento) {
    const botao = evento.target.closest('[data-iss]');
    if (botao) showIssued(Number(botao.dataset.iss), renderSrv);
  }

  botaoImportarRotacaoGovernanca_click() {
    openSheet(
      `<h3>Importar troca de chave</h3>` +
      `<p class="sub">Cole o aviso de troca de chave da Governança.</p>` +
      `<label class="f" id="irF"><span>Aviso de troca</span><textarea class="mono" id="irT" rows="5" spellcheck="false" placeholder="SYSTEKNA:ROTACAO:…"></textarea></label>` +
      `<p class="hint" id="irH"></p><button class="btn" id="irGo">Conferir e importar</button>`
    );

    $('#irGo').onclick = async () => {
      const elementoDica = $('#irH');
      const exibirErro = (mensagem) => {
        elementoDica.textContent = mensagem;
        elementoDica.classList.add('bad');
        shake($('#irF'));
      };
      if (!st.gov) return exibirErro('Escolha antes a Governança deste serviço.');
      let resultado;
      try { resultado = await avisoValido($('#irT').value); }
      catch (erro) { return exibirErro(erro.message); }

      const payload = resultado.payload;
      if (daGov(payload.novo)) return exibirErro('Esta troca já foi importada.');
      if (!daGov(payload.iss)) return exibirErro('O aviso não é da Governança deste serviço.');

      st.gov.dids.push(payload.novo);
      await ato('confianca', `${st.gov.name} trocou de chave: ${shortDid(payload.iss)} → ${shortDid(payload.novo)}`, payload.novo);
      await save();
      closeSheet();
      renderSrv();
      toast('Troca de chave importada');
    };
  }

  listaAplicativos_click(evento) {
    const botao = evento.target.closest('[data-app]');
    if (botao) gerenciarApp(botao.dataset.app);
  }

  botaoNovoAplicativo_click() { novoApp(); }

  botaoAdicionarServico_click() {
    const criarLinha = (acao, icone, titulo, descricao) =>
      `<button class="tx" data-act="${acao}"><span class="dot">${ic(icone)}</span><span class="t"><b>${titulo}</b><small>${descricao}</small></span>${ic('chev')}</button>`;

    openSheet(
      `<h3>O que você quer fazer?</h3><div class="list glass flat" style="margin-top:12px">` +
      `${criarLinha('ask', 'send', 'Solicitar aprovação de emissão', 'Envia o pedido à Governança pela fila')}` +
      `${criarLinha('get', 'inbox', 'Buscar respostas e pedidos', 'Aprovação da Governança e pedidos de crachá que chegaram')}` +
      `${criarLinha('card', 'badge', 'Cartão do serviço', 'Publicado no diretório: é por ele que as carteiras encontram o serviço')}</div>`
    );

    $('#sheetBody').onclick = (evento) => {
      const botao = evento.target.closest('[data-act]');
      if (!botao) return;
      const acoes = { ask: solicitarEmissao, get: buscarAgora, card: cartaoServico };
      if (typeof acoes[botao.dataset.act] === 'function') acoes[botao.dataset.act]();
    };
  }
}
