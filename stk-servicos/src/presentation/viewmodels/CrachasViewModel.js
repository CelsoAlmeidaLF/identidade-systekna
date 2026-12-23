/* ================= stk-servicos :: Camada de Apresentação :: CrachasViewModel (MVVM) ================= */

/**
 * ViewModel responsável pela fila de pedidos de acesso, recusa e emissão de crachás (CV:KEY).
 */
class CrachasViewModel {
  VincularEventos() {
    $('#cqGo').onclick = () => this.botaoSincronizarServico_click();
    $('#cFila').onclick = (evento) => this.listaEntradaPedidos_click(evento);
    $('#cBack').onclick = () => this.botaoVoltarEntrada_click();
    $('#cRec').onclick = () => this.botaoRecusarPedido_click();
    $('#cApps').onclick = (evento) => this.seletorPermissoesAplicativos_click(evento);
    $('#cGo').onclick = () => this.botaoEmitirCrachas_click();
    $('#cNew').onclick = () => this.botaoNovoAtendimentoCracha_click();
  }

  botaoSincronizarServico_click() {
    sincronizarSrv(true).catch((erro) => {
      $('#cqH').textContent = erro.message;
      $('#cqH').classList.add('bad');
    });
  }

  listaEntradaPedidos_click(evento) {
    const botao = evento.target.closest('[data-ent]');
    if (!botao) return;
    const item = (st.entrada || []).find((registro) => registro.nonce === botao.dataset.ent);
    if (item) abrirPedido(item);
  }

  botaoVoltarEntrada_click() { voltarEntrada(); }

  botaoRecusarPedido_click() {
    if (!pedido) return;
    const pedidoAtual = pedido;
    const payload = pedidoAtual.r.payload;

    openSheet(
      `<h3>Recusar pedido</h3><p class="sub">A recusa volta assinada pela fila para a pessoa, com o motivo, e fica registrada no livro.</p>` +
      `<label class="f"><span>Motivo</span><select id="rxM"><option>Não é cliente</option><option>Dados não conferem</option><option>App não disponível</option><option>Outro</option></select></label>` +
      `<button class="btn danger" id="rxGo">Recusar</button>`
    );

    $('#rxGo').onclick = async () => {
      const motivo = $('#rxM').value;
      const instanteAtual = now();
      const token = await signJWT('recusa+jwt', {
        iss: ses.did,
        sub: pedidoAtual.r.did,
        nonce: payload.nonce,
        apps: Array.isArray(payload.apps) ? payload.apps : [],
        motivo,
        servico: nomeServico(),
        iat: instanteAtual
      });

      st.recusas = [...(st.recusas || []), { nonce: payload.nonce, sub: pedidoAtual.r.did, nome: pedidoAtual.nome, motivo, at: Date.now() }];
      await ato('recusa', `Acesso de ${pedidoAtual.nome || shortDid(pedidoAtual.r.did)} recusado: ${motivo}`, pedidoAtual.r.did);
      await save();
      closeSheet();
      pedido = null;
      $('#cForm').hidden = true;

      let mensagemEnvio = 'A recusa foi enviada pela fila: ela aparece na carteira como recusada.';
      try { await responderEntrada(payload.nonce, [token]); }
      catch (erro) { mensagemEnvio = `A recusa não foi enviada: ${esc(erro.message)}`; }

      $('#cOk').innerHTML = verdictHtml(false, 'Pedido recusado', `${esc(motivo)}. ${mensagemEnvio}`);
      $('#cList').innerHTML = '';
      $('#cOut').hidden = false;
      toast('Pedido recusado');
    };
  }

  seletorPermissoesAplicativos_click(evento) {
    const botao = evento.target.closest('[data-app],[data-fn],[data-gr]');
    if (!botao) return;

    const container = botao.closest('[data-appfn]');
    const aplicativo = appDe(container.dataset.appfn);
    const buscarBotaoFuncao = (identificador) => container.querySelector(`[data-fn="${CSS.escape(identificador)}"]`);

    if (botao.dataset.gr) {
      const grupo = aplicativo.grupos.find((item) => item.id === botao.dataset.gr);
      const ativar = botao.getAttribute('aria-pressed') !== 'true';
      grupo.funcoes.forEach((identificador) => {
        const botaoFuncao = buscarBotaoFuncao(identificador);
        if (botaoFuncao) botaoFuncao.setAttribute('aria-pressed', ativar);
      });
    } else {
      botao.setAttribute('aria-pressed', botao.getAttribute('aria-pressed') !== 'true');
    }

    aplicativo.grupos.forEach((grupo) => {
      const botaoGrupo = container.querySelector(`[data-gr="${CSS.escape(grupo.id)}"]`);
      if (botaoGrupo) {
        const todosMarcados = grupo.funcoes.every((identificador) => {
          const botaoFuncao = buscarBotaoFuncao(identificador);
          return botaoFuncao && botaoFuncao.getAttribute('aria-pressed') === 'true';
        });
        botaoGrupo.setAttribute('aria-pressed', todosMarcados);
      }
    });
  }

  async botaoEmitirCrachas_click() {
    if (!pedido) return;
    const aplicativos = [...$('#cApps').querySelectorAll('[data-app][aria-pressed="true"]')].map((botao) => botao.dataset.app);
    if (!aplicativos.length) return toast('Escolha ao menos um app', true);

    const aprovacao = aprovServico();
    if (!aprovacao) return toast('A aprovação de emissão do serviço venceu. Peça de novo à Governança.', true);

    const obterFuncoes = (nomeAplicativo) =>
      [...$('#cApps').querySelectorAll(`[data-appfn="${CSS.escape(nomeAplicativo)}"] [data-fn][aria-pressed="true"]`)].map((botao) => botao.dataset.fn);

    const aplicativoSemFuncao = aplicativos.find((nomeAplicativo) => appDe(nomeAplicativo).funcoes.length && !obterFuncoes(nomeAplicativo).length);
    if (aplicativoSemFuncao) return toast(`Libere ao menos uma funcionalidade de ${aplicativoSemFuncao}`, true);

    const dias = Number($('#cDays').value);
    const instanteAtual = now();
    const expiracaoSolicitada = dias ? instanteAtual + dias * 86400 : 0;
    const expiracaoFinal = aprovacao.exp
      ? (expiracaoSolicitada ? Math.min(expiracaoSolicitada, aprovacao.exp) : aprovacao.exp)
      : expiracaoSolicitada;

    const tokensEmitidos = [];
    for (const nomeAplicativo of aplicativos) {
      const token = await emitirCracha(
        pedido.r.did,
        nomeAplicativo,
        instanteAtual,
        expiracaoFinal,
        pedido.nome,
        pedido.r.payload.nonce,
        obterFuncoes(nomeAplicativo)
      );
      tokensEmitidos.push([nomeAplicativo, token]);
    }
    await save();

    let mensagemEnvio = 'Enviados pela fila: a carteira recebe sozinha.';
    try { await responderEntrada(pedido.r.payload.nonce, tokensEmitidos.map((item) => item[1])); }
    catch (erro) { mensagemEnvio = `Não foi possível enviar agora: ${esc(erro.message)}`; }

    $('#cOk').innerHTML = verdictHtml(
      true,
      aplicativos.length > 1 ? 'Crachás emitidos' : 'Crachá emitido',
      `${esc(aplicativos.join(', '))} para ${esc(pedido.nome || shortDid(pedido.r.did))}${expiracaoFinal ? ', até ' + fmtDate(expiracaoFinal * 1000) : ', sem validade'}. ${mensagemEnvio}`
    );
    $('#cList').innerHTML = tokensEmitidos.map(([, token], indice) => `<textarea class="mono" hidden readonly data-cracha="${indice}">${esc(token)}</textarea>`).join('');
    $('#cForm').hidden = true;
    $('#cOut').hidden = false;
    pedido = null;
    toast(aplicativos.length > 1 ? 'Crachás emitidos' : 'Crachá emitido');
  }

  botaoNovoAtendimentoCracha_click() {
    $('#cqH').textContent = '';
    voltarEntrada();
  }
}
