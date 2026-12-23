/* ================= stk-carteira :: Camada de Apresentação :: Controlador do Cofre ================= */

/**
 * Controlador responsável pelo gerenciamento de anotações cifradas na aba Identidade.
 * Cada anotação é cifrada localmente com a chave da carteira (AES-256-GCM, AAD = identificador).
 */
class ControladorCofre {
  constructor(apresentador) {
    this._Apresentador = apresentador;
    this._TermoBusca = '';
  }

  RegistrarEventos() {
    const campoBusca = $('#cfBusca');
    const botaoNovaAnotacao = $('#cfNovo');
    const listaAnotacoes = $('#cfL');

    if (campoBusca) {
      campoBusca.oninput = () => this.campoBusca_input();
    }
    if (botaoNovaAnotacao) {
      botaoNovaAnotacao.onclick = () => this.botaoNovaAnotacao_click();
    }
    if (listaAnotacoes) {
      listaAnotacoes.onclick = (evento) => this.listaAnotacoes_click(evento);
    }
  }

  LimparBusca() {
    this._TermoBusca = '';
  }

  ObterAnotacoes() {
    if (!ses || !Array.isArray(ses.items)) {
      return [];
    }
    return ses.items
      .filter((registro) => registro.data.type === 'cofre' && registro.data.kind === 'anotacao')
      .map((registro) => AnotacaoCofre.CriarDeRegistro(registro))
      .sort((primeira, segunda) => segunda.DataAtualizacao - primeira.DataAtualizacao);
  }

  Renderizar() {
    const containerLista = $('#cfL');
    if (!containerLista || !ses) {
      return;
    }

    const todasAnotacoes = this.ObterAnotacoes();
    const termoNormalizado = fold(this._TermoBusca);
    const anotacoesFiltradas = termoNormalizado
      ? todasAnotacoes.filter((anotacao) =>
          fold(`${anotacao.Titulo} ${anotacao.Texto}`).includes(termoNormalizado)
        )
      : todasAnotacoes;

    const contadorElemento = $('#cfN');
    if (contadorElemento) {
      contadorElemento.textContent = todasAnotacoes.length
        ? `${todasAnotacoes.length} ${todasAnotacoes.length === 1 ? 'anotação' : 'anotações'}`
        : '';
    }

    if (anotacoesFiltradas.length === 0) {
      const mensagemVazia = todasAnotacoes.length
        ? 'Nada encontrado.'
        : 'Cofre vazio. Toque em Nova anotação para guardar um texto cifrado.';
      containerLista.innerHTML = `<div class="empty">${mensagemVazia}</div>`;
      return;
    }

    containerLista.innerHTML = anotacoesFiltradas
      .map((anotacao) => {
        const identificadorSeguro = esc(anotacao.Identificador);
        const tituloSeguro = esc(anotacao.Titulo);
        const resumoSeguro = esc(anotacao.ObterResumoPrimeiraLinha());
        return (
          `<button class="tx" data-cf="${identificadorSeguro}">` +
          `<span class="dot">${ic('note')}</span>` +
          `<span class="t"><b>${tituloSeguro}</b><small>${resumoSeguro}</small></span>` +
          `${ic('chev')}` +
          `</button>`
        );
      })
      .join('');
  }

  VisualizarAnotacao(identificador) {
    const registro = ses.items.find((item) => item.rec.id === identificador);
    if (!registro) {
      return;
    }

    const anotacao = AnotacaoCofre.CriarDeRegistro(registro);
    const tituloSeguro = esc(anotacao.Titulo);
    const textoSeguro = esc(anotacao.Texto);
    const dataFormatada = fmtDate(anotacao.DataAtualizacao);

    openSheet(
      `<div class="dhead">` +
      `<span class="dot">${ic('note')}</span>` +
      `<div><h3>${tituloSeguro}</h3><small>Anotação · atualizada em ${dataFormatada}</small></div>` +
      `</div>` +
      `<div class="list glass flat">` +
      `<div class="kr">` +
      `<div class="h"><small>Texto</small><span><button class="mini sm" id="cfCp" aria-label="Copiar texto" data-ic="copy"></button></span></div>` +
      `<div class="v" id="cfTexto" style="white-space:pre-wrap">${textoSeguro}</div>` +
      `</div>` +
      `</div>` +
      `<div class="pair mt">` +
      `<button class="btn ghost" id="cfEd">Editar</button>` +
      `<button class="btn ghost" id="cfDel" style="color:var(--out)">Apagar</button>` +
      `</div>`
    );

    $('#cfCp').onclick = () => this.botaoCopiarTexto_click(anotacao.Texto);
    $('#cfEd').onclick = () => this.botaoEditarAnotacao_click(identificador);
    $('#cfDel').onclick = () => this.botaoApagarAnotacao_click(identificador, anotacao.Titulo);
  }

  AbrirFormularioEdicao(identificador) {
    const registroExistente = identificador
      ? ses.items.find((item) => item.rec.id === identificador)
      : null;
    const anotacaoExistente = registroExistente
      ? AnotacaoCofre.CriarDeRegistro(registroExistente)
      : null;

    const tituloModal = anotacaoExistente ? 'Editar anotação' : 'Nova anotação';
    const valorTitulo = esc(anotacaoExistente ? anotacaoExistente.Titulo : '');
    const valorTexto = esc(anotacaoExistente ? anotacaoExistente.Texto : '');

    openSheet(
      `<h3>${tituloModal}</h3>` +
      `<p class="sub">Fica cifrada neste aparelho e volta pelo backup. Ninguém mais vê.</p>` +
      `<label class="f" id="cfTF" style="margin-top:0"><span>Título</span>` +
      `<input id="cfT" value="${valorTitulo}" autocomplete="off" placeholder="Ex.: Lembretes, Ideias, Endereços"></label>` +
      `<label class="f" id="cfXF"><span>Texto</span>` +
      `<textarea id="cfX" rows="10" autocomplete="off">${valorTexto}</textarea></label>` +
      `<p class="hint" id="cfH"></p>` +
      `<button class="btn" id="cfSalvar">Salvar</button>`
    );

    $('#cfSalvar').onclick = () => this.botaoSalvarAnotacao_click(identificador, anotacaoExistente);
  }

  /* ================= Manipuladores de Eventos ================= */

  campoBusca_input() {
    this._TermoBusca = $('#cfBusca').value;
    this.Renderizar();
  }

  botaoNovaAnotacao_click() {
    this.AbrirFormularioEdicao(null);
  }

  listaAnotacoes_click(evento) {
    const botaoAnotacao = evento.target.closest('[data-cf]');
    if (botaoAnotacao) {
      this.VisualizarAnotacao(botaoAnotacao.dataset.cf);
    }
  }

  botaoCopiarTexto_click(texto) {
    copy(texto, 'Texto copiado');
  }

  botaoEditarAnotacao_click(identificador) {
    this.AbrirFormularioEdicao(identificador);
  }

  async botaoApagarAnotacao_click(identificador, titulo) {
    const confirmado = await confirmSheet(
      'Apagar anotação',
      `${esc(titulo)} sai deste aparelho. Se estiver num backup antigo, volta ao restaurar.`,
      'Apagar',
      true
    );

    if (!confirmado) {
      this.VisualizarAnotacao(identificador);
      return;
    }

    ses.items = ses.items.filter((item) => item.rec.id !== identificador);
    await this._Apresentador.PersistirItens();
    this.Renderizar();
    toast('Anotação apagada');
  }

  async botaoSalvarAnotacao_click(identificador, anotacaoExistente) {
    const elementoDica = $('#cfH');
    const exibirErro = (mensagem, elementoCampo) => {
      elementoDica.textContent = mensagem;
      elementoDica.classList.add('bad');
      shake(elementoCampo);
    };

    const tituloInformado = $('#cfT').value.trim();
    const textoInformado = $('#cfX').value.replace(/\s+$/, '');

    if (!tituloInformado) {
      return exibirErro('Dê um título à anotação.', $('#cfTF'));
    }
    if (!textoInformado.trim()) {
      return exibirErro('Escreva o texto da anotação.', $('#cfXF'));
    }

    const instanteAtual = Date.now();
    const novaAnotacao = new AnotacaoCofre(
      identificador || '',
      tituloInformado,
      textoInformado,
      anotacaoExistente ? anotacaoExistente.DataCriacao : instanteAtual,
      instanteAtual
    );

    await this._Apresentador.SalvarItem(novaAnotacao.ParaRegistroPersistencia(), identificador);
    closeSheet();
    this.Renderizar();
    toast(anotacaoExistente ? 'Anotação atualizada' : 'Anotação guardada');
  }
}
