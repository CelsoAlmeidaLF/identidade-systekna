/* ================= stk-governanca :: Camada de Apresentação :: FilaViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelos comandos e eventos da aba Fila de Pedidos e Emissão.
 */
class FilaViewModel {
  constructor(apresentador) {
    this._Apresentador = apresentador;
  }

  VincularEventos() {
    $('#iType').onchange = () => this.seletorTipoCredencial_change();
    $('#iClaims').onclick = (evento) => this.listaAfirmacoes_click(evento);
    $('#iAdd').onclick = () => this.botaoAdicionarAfirmacao_click();
    $('#iqGo').onclick = () => this.botaoSincronizarFila_click();
    wireSeg($('#iSeg'), (botao) => {
      this._Apresentador.FiltroFila = botao.dataset.f;
      this._Apresentador.RenderizarFila();
    });
    $('#iBack').onclick = () => this.botaoVoltarFila_click();
    $('#pFila').onclick = () => this.botaoAbrirFila_click();
    $('#iFila').onclick = (evento) => this.listaFila_click(evento);
    $('#iGo').onclick = () => this.botaoEmitirCredencial_click();
    $('#iCopy').onclick = () => this.botaoReenviarAprovacao_click();
    $('#iRec').onclick = () => this.botaoReprovarPedido_click();
    $('#iNew').onclick = () => this.botaoNovoAtendimento_click();
  }

  seletorTipoCredencial_change() {
    this._Apresentador.DesenharAfirmacoes();
  }

  listaAfirmacoes_click(evento) {
    const botaoRemover = evento.target.closest('[data-rm]');
    if (botaoRemover) botaoRemover.closest('.claim').remove();
  }

  botaoAdicionarAfirmacao_click() {
    $('#iClaims').insertAdjacentHTML('beforeend', this._Apresentador.CriarLinhaAfirmacao('', ''));
    $('#iClaims').lastElementChild.querySelector('input').focus();
  }

  botaoSincronizarFila_click() {
    this._Apresentador.SincronizarFila(true).catch((erro) => {
      $('#iqH').textContent = erro.message;
      $('#iqH').classList.add('bad');
    });
  }

  botaoVoltarFila_click() { this._Apresentador.VoltarParaFila(); }
  botaoAbrirFila_click() { setView('vIssue'); }

  async listaFila_click(evento) {
    const botao = evento.target.closest('[data-fila]');
    if (!botao) return;

    const item = this._Apresentador
      .ObterFilaLocal()
      .find((registro) => registro.nonce === botao.dataset.fila);
    if (!item) return;

    if (item.status === 'reprovado') return toast(`Reprovado: ${item.motivo}`);
    if (item.status === 'aprovado') {
      $('#iJwt').value = item.aprovacao || '';
      this._Apresentador.ItemFilaAtual = item;
      const titulo = item.tipo === 'ServiceAccreditationCredential' ? 'Emissão aprovada' : 'Identidade aprovada';
      const detalheEntrega = item.entregue === false
        ? 'A aprovação ainda não foi entregue: toque em Reenviar.'
        : 'A aprovação foi enviada pela fila.';
      $('#iOk').innerHTML = verdictHtml(
        item.entregue !== false,
        titulo,
        `${esc(this._Apresentador.FormatarIdentificacaoFila(item))}, em ${fmtTime(item.decidido)}. ${detalheEntrega}`
      );
      $('#iFilaV').hidden = true;
      $('#iOut').hidden = false;
      return;
    }

    let resultado;
    try {
      resultado = await verifyJWT(item.tok, undefined, { strictSignature: false, ignoreExp: true });
    } catch (erro) {
      return toast(erro.message, true);
    }

    this._Apresentador.PedidoAtual = resultado;
    this._Apresentador.ItemFilaAtual = item;

    const sufixoApelido = resultado.payload.apelido ? ` (${esc(resultado.payload.apelido)})` : '';
    const vencido = EstadoGovernanca.PedidoEstaVencido(item, now());

    $('#iWho').innerHTML =
      verdictHtml(
        true,
        'Pedido conferido',
        `${esc(resultado.payload.name || 'Titular sem nome')}${sufixoApelido} controla ${esc(shortDid(resultado.did))}.${resultado.payload.note ? ' Observação: ' + esc(resultado.payload.note) : ''}`
      ) +
      (vencido
        ? verdictHtml(false, 'Pedido vencido', `Venceu em ${fmtDate(item.exp * 1000)}. Reprove ou peça um pedido novo.`)
        : '');

    $('#iType').value = item.tipo;
    this._Apresentador.ConfigurarModoCartao(item.tipo);
    this._Apresentador.DesenharAfirmacoes();
    $('#iGo').disabled = vencido;
    $('#iFilaV').hidden = true;
    $('#iForm').hidden = false;
  }

  async botaoEmitirCredencial_click() {
    const pedidoAtual = this._Apresentador.PedidoAtual;
    if (!pedidoAtual) return;

    const tipo = $('#iType').value;
    const ehIdentidade = tipo === 'IdentityCredential';
    const ehServico = tipo === 'ServiceAccreditationCredential';
    let afirmacoes = {};

    if (ehIdentidade) {
      afirmacoes = { nome: String(pedidoAtual.payload.name || '').trim() };
    } else if (ehServico) {
      afirmacoes = { servico: String(pedidoAtual.payload.name || '').trim() };
    } else {
      $('#iClaims').querySelectorAll('.claim').forEach((linha) => {
        const chave = linha.querySelector('[data-ck]').value.trim().replace(/\s+/g, '_');
        const valor = linha.querySelector('[data-cv]').value.trim();
        if (chave && valor) afirmacoes[chave] = valor === 'true' ? true : valor === 'false' ? false : valor;
      });
    }

    if (!Object.values(afirmacoes).some(Boolean)) {
      toast(ehIdentidade ? 'O pedido não traz o nome da pessoa' : 'Preencha ao menos um campo com valor', true);
      return;
    }
    if (pedidoAtual.payload.exp && pedidoAtual.payload.exp < now()) {
      toast('Este pedido venceu. Reprove ou peça um novo.', true);
      return;
    }

    try {
      const jwtEmitido = await this._Apresentador.EmitirCredencial(
        pedidoAtual.did,
        tipo,
        afirmacoes,
        Number($('#iDays').value),
        pedidoAtual.payload.name,
        pedidoAtual.payload.nonce,
        ehIdentidade ? pedidoAtual.payload.apelido : ''
      );
      $('#iJwt').value = embrulhar(jwtEmitido);
    } catch (erro) {
      toast(erro.message, true);
      return;
    }

    const itemFila = this._Apresentador.ItemFilaAtual;
    let entregue = true;
    if (itemFila) {
      Object.assign(itemFila, { status: 'aprovado', decidido: Date.now(), aprovacao: $('#iJwt').value });
      try {
        await this._Apresentador.ResponderFila(itemFila, [itemFila.aprovacao]);
      } catch (erro) {
        entregue = false;
        toast(erro.message, true);
      }
      itemFila.entregue = entregue;
      await save();
    }

    const quem = `${esc(pedidoAtual.payload.name || shortDid(pedidoAtual.did))}${ehIdentidade && pedidoAtual.payload.apelido ? ' (' + esc(pedidoAtual.payload.apelido) + ')' : ''}`;
    const mensagemEnvio = entregue ? 'Enviada pela fila.' : 'Não foi possível enviar agora: toque em Reenviar.';

    $('#iOk').innerHTML = ehIdentidade
      ? verdictHtml(true, 'Identidade aprovada', `Credencial emitida para ${quem}, registrada no livro. ${mensagemEnvio}`)
      : ehServico
      ? verdictHtml(true, 'Emissão aprovada', `Credencial emitida para ${quem}, registrada no livro. ${mensagemEnvio}`)
      : verdictHtml(true, 'Credencial emitida', `${esc(vcLabel(tipo))} para ${quem}, registrada no livro.`);

    $('#iForm').hidden = true;
    $('#iOut').hidden = false;
    this._Apresentador.PedidoAtual = null;
    this._Apresentador.RenderizarFila();
    if (entregue) toast('Credencial emitida e enviada');
  }

  async botaoReenviarAprovacao_click() {
    const itemFila = this._Apresentador.ItemFilaAtual;
    if (!itemFila || !itemFila.aprovacao) return;

    try {
      await this._Apresentador.ResponderFila(itemFila, [itemFila.aprovacao]);
      itemFila.entregue = true;
      await save();
      toast('Aprovação reenviada');
    } catch (erro) {
      const mensagem = /já está/.test(erro.message)
        ? 'A aprovação já está na fila, esperando a carteira buscar.'
        : erro.message;
      toast(mensagem, true);
    }
  }

  botaoReprovarPedido_click() {
    const pedidoAtual = this._Apresentador.PedidoAtual;
    if (!pedidoAtual) return;

    const payload = pedidoAtual.payload;
    const did = pedidoAtual.did;
    const ehServico = $('#iType').value === 'ServiceAccreditationCredential';
    const motivos = ehServico
      ? ['Serviço não identificado', 'Serviço não autorizado', 'Pedido duplicado', 'Outro']
      : ['Pessoa não identificada', 'Dados não conferem', 'Pedido duplicado', 'Outro'];

    openSheet(
      `<h3>Reprovar pedido</h3>` +
      `<p class="sub">A recusa fica registrada no livro e volta assinada pela fila, com o motivo.</p>` +
      `<label class="f"><span>Motivo</span><select id="rcM">${motivos.map((motivo) => `<option>${motivo}</option>`).join('')}</select></label>` +
      `<button class="btn danger" id="rcGo">Reprovar</button>`
    );

    $('#rcGo').onclick = async () => {
      const motivo = $('#rcM').value;
      const estado = this._Apresentador.Estado;
      estado.recusas = [
        ...(estado.recusas || []),
        { nonce: payload.nonce, sub: did, nome: payload.name || '', apelido: payload.apelido || '', motivo, at: Date.now() }
      ];

      const itemFila = this._Apresentador.ItemFilaAtual;
      if (itemFila) {
        Object.assign(itemFila, { status: 'reprovado', decidido: Date.now(), motivo });
        const tokenRecusa = await signJWT('recusa+jwt', { iss: ses.did, sub: did, nonce: payload.nonce, motivo, iat: now() });
        try { await this._Apresentador.ResponderFila(itemFila, [tokenRecusa]); }
        catch (erro) { toast(erro.message, true); }
      }

      const descricaoAto = ehServico
        ? `Aprovação de emissão de ${payload.name || shortDid(did)} recusada: ${motivo}`
        : `Identidade de ${payload.name || shortDid(did)}${payload.apelido ? ' (' + payload.apelido + ')' : ''} recusada: ${motivo}`;

      await ato('recusa', descricaoAto, did);
      await save();
      closeSheet();
      this._Apresentador.VoltarParaFila();
      $('#iqH').textContent = `Pedido recusado: ${motivo}. Registrado no livro.`;
      $('#iqH').classList.remove('bad');
      toast('Pedido recusado');
    };
  }

  botaoNovoAtendimento_click() {
    $('#iqH').textContent = '';
    this._Apresentador.VoltarParaFila();
  }
}
