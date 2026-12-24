/* ================= stk-carteira :: Camada de Apresentação :: Apresentador (Facade) ================= */

/**
 * Apresentador Principal (Facade Pattern) da Carteira de Identidade Soberana.
 * Coordena o ciclo de vida da interface e delega operações para serviços e controladores especializados.
 */
class ApresentadorCarteira {
  constructor(container) {
    this._Container = container;
    this._ServicoIdentidades = container.ServicoIdentidades;
    this._SincronizadorFilas = container.SincronizarFilas;
    this._RenderizadorCartoes = new RenderizadorCartoesCarteira(container.ServicoIdentidades);
    this._ControladorApresentacao = new ControladorApresentacaoCredencial(container.ServicoIdentidades);
    this.Cofre = new ControladorCofre(this);
  }

  /* ================= Ciclo de Vida e Persistência ================= */

  async CarregarSessao() {
    await this._Container.CarregarCarteira.Executar(ses, (numero) =>
      this._ServicoIdentidades.DerivarPerfil(numero)
    );
  }

  EntrarNaAplicacao() {
    if (ses.purged) {
      const mensagemPurga = ses.purged === 1 ? 'cartão antigo removido' : 'cartões antigos removidos';
      toast(`${ses.purged} ${mensagemPurga}`);
    }
    this.RenderizarIdentidade();
    this.Cofre.Renderizar();
    mountCommonSettings($('#commonSet'));
    setView('vCreds');
    iniciarFilas(() => this.SincronizarFilas());
  }

  AoTrocarVisao(visao) {
    if (visao === 'vCreds') {
      this.RenderizarCredenciais();
    }
  }

  AoBloquearSessao() {
    pararFilas();
    ['#cList', '#mOpenOut', '#cfL'].forEach((seletor) => {
      const elemento = $(seletor);
      if (elemento) elemento.innerHTML = '';
    });
    ['#mSealed', '#mText', '#mIn', '#mTo', '#cfBusca', '#envTitle', '#envMd', '#envEmail', '#envGrUrl', '#envGrKey', '#envOutJson', '#envInText'].forEach((seletor) => {
      const elemento = $(seletor);
      if (elemento) elemento.value = '';
    });
    if ($('#envVerifyOut')) { $('#envVerifyOut').textContent = ''; $('#envVerifyOut').hidden = true; }
    if ($('#envOutBox')) $('#envOutBox').hidden = true;
    this.Cofre.LimparBusca();
    const saidaCifragem = $('#mSealOut');
    if (saidaCifragem) saidaCifragem.hidden = true;
  }

  async ExportarDadosBackup() {
    return (await DB.get('items')) || [];
  }

  async ImportarDadosBackup(registros) {
    let totalCredenciais = 0;
    let totalAnotacoes = 0;

    for (const registro of registros || []) {
      try {
        const dadosDecifrados = await unseal(ses.vaultKey, registro, registro.id);
        if (PoliticaRetencaoCarteira.DeveRemover(dadosDecifrados)) continue;

        const indiceExistente = ses.items.findIndex((item) => item.rec.id === registro.id);
        if (indiceExistente >= 0) {
          ses.items[indiceExistente] = { rec: registro, data: dadosDecifrados };
        } else {
          ses.items.push({ rec: registro, data: dadosDecifrados });
        }

        if (dadosDecifrados.type === 'cofre') {
          if (dadosDecifrados.kind === 'anotacao') totalAnotacoes++;
        } else if (PoliticaRetencaoCarteira.DeveManter(dadosDecifrados)) {
          totalCredenciais++;
        }
      } catch {
        // Ignora registros corrompidos ou de outra chave
      }
    }

    for (const registroPerfil of this._ServicoIdentidades.ObterRegistrosPerfil()) {
      const numero = registroPerfil.data.n;
      if (numero > 0 && !ses.ids[numero]) {
        ses.ids[numero] = await this._ServicoIdentidades.DerivarPerfil(numero);
      }
    }

    await this.PersistirItens();
    this.RenderizarCredenciais();
    this.Cofre.Renderizar();

    const textoCredenciais = totalCredenciais === 1 ? 'credencial restaurada' : 'credenciais restauradas';
    const textoAnotacoes = totalAnotacoes
      ? ` e ${totalAnotacoes} ${totalAnotacoes === 1 ? 'anotação' : 'anotações'} do cofre`
      : '';
    return `${totalCredenciais} ${textoCredenciais}${textoAnotacoes}`;
  }

  async PersistirItens() {
    await this._Container.Repositorio.salvar('items', ses.items);
  }

  async SalvarItem(dados, identificador) {
    await this._Container.SalvarItemCarteira.Executar(ses, dados, identificador);
  }

  /* ================= Renderização Principal ================= */

  RenderizarCredenciais() {
    if (!ses) return;

    const credenciais = this._ServicoIdentidades.ObterCredenciais();
    const pedidosAcesso = this._SincronizadorFilas.ObterPedidosAcesso();
    const pedidosIdentidade = this._ServicoIdentidades.ObterPedidosIdentidadePendentes();

    $('#cNote').hidden = !credenciais.length;

    if (!credenciais.length && !pedidosAcesso.length && !pedidosIdentidade.length) {
      $('#cList').innerHTML =
        `<div class="glass flat card"><b>A carteira ainda não tem credenciais</b><ol class="steps">` +
        `<li><span>Toque em <b>+</b> e escolha <b>Solicitar aprovação de identidade</b>. O pedido é assinado e prova que você controla o DID.</span></li>` +
        `<li><span>O pedido vai pela fila para a <b>Governança Systekna</b>, que confere e aprova a identidade.</span></li>` +
        `<li><span>A aprovação volta sozinha pela fila e fica cifrada aqui.</span></li></ol></div>`;
      return;
    }

    const htmlPedidosId = pedidosIdentidade
      .map((id) => this._RenderizadorCartoes.CriarHtmlCartaoPedidoIdentidade(id))
      .join('');
    const htmlAcessos = pedidosAcesso
      .map((item) => this._RenderizadorCartoes.CriarHtmlCartaoAcesso(item))
      .join('');
    const htmlCredenciais = credenciais
      .map((item) => this._RenderizadorCartoes.CriarHtmlCartaoCredencial(item, false))
      .join('');

    $('#cList').innerHTML = `<div class="creds">${htmlPedidosId}${htmlAcessos}${htmlCredenciais}</div>`;
  }

  async RenderizarIdentidade() {
    const metadados = await DB.get('meta');
    $('#idDid').textContent = ses.did;
    $('#idDid2').textContent = ses.did;
    $('#idX').textContent = ses.xMb;
    $('#idCreated').textContent = metadados ? `Criada em ${fmtDate(metadados.created)}` : '';
    $('#idDoc').textContent = JSON.stringify(
      this._ServicoIdentidades.ConstruirDocumentoDid(),
      null,
      2
    );
  }

  CopiarDidDoCartao(evento) {
    const botaoCopiar = evento.target.closest('[data-copydid]');
    if (!botaoCopiar) return false;
    if (evento.type === 'keydown' && evento.key !== 'Enter' && evento.key !== ' ') return false;
    evento.preventDefault();
    evento.stopPropagation();
    copy(botaoCopiar.dataset.copydid, botaoCopiar.dataset.copylabel || 'DID copiado');
    return true;
  }

  /* ================= Ações e Fluxos Delegados ================= */

  async CancelarPedidoIdentidade(numero) {
    const dadosPerfil = this._ServicoIdentidades.ObterDadosPerfilPorNumero(numero);
    const pedido = dadosPerfil ? dadosPerfil.pedido : null;
    if (!pedido) return;

    const estaAberto = PoliticaCredencial.PedidoEstaAberto(pedido);
    if (estaAberto) {
      const confirmado = await confirmSheet(
        'Cancelar pedido',
        'O pedido sai da fila da Governança. Se ela já tiver aberto o pedido, a resposta não chega mais aqui. Depois você pode pedir de novo.',
        'Cancelar pedido',
        true
      );
      if (!confirmado) return;
      if (pedido.nonce) await fsApagar('fila-solicitacao', pedido.nonce);
    }

    const novoPedido = pedido.recusa ? { ...pedido, dispensado: true } : null;
    await this._ServicoIdentidades.GuardarPerfil(numero, { pedido: novoPedido });
    this.RenderizarCredenciais();
    toast(estaAberto ? 'Pedido cancelado' : 'Aviso dispensado');
  }

  async SincronizarFilas() {
    const totalRespostas = await this._SincronizadorFilas.Executar();
    if (totalRespostas > 0) {
      this.RenderizarCredenciais();
      this.RenderizarIdentidade();
      toast(totalRespostas === 1 ? 'Chegou 1 resposta' : `Chegaram ${totalRespostas} respostas`);
    }
    return totalRespostas;
  }

  async BuscarRespostasAgora() {
    closeSheet();
    try {
      const total = await this.SincronizarFilas();
      if (!total) toast('Nenhuma resposta nova');
    } catch (erro) {
      toast(erro.message, true);
    }
  }

  AbrirMenuAcoes() {
    const criarLinha = (acao, icone, titulo, subtitulo) =>
      `<button class="tx" data-act="${acao}"><span class="dot">${ic(icone)}</span>` +
      `<span class="t"><b>${titulo}</b><small>${subtitulo}</small></span>${ic('chev')}</button>`;

    openSheet(
      `<h3>O que você quer fazer?</h3><div class="list glass flat" style="margin-top:12px">` +
      `${criarLinha('ask', 'send', 'Solicitar aprovação de identidade', 'Envia o pedido assinado à Governança')}` +
      `${criarLinha('access', 'badge', 'Solicitar acesso a um app', 'Escolhe o serviço e pede o crachá')}` +
      `${criarLinha('get', 'inbox', 'Buscar respostas', 'Aprovações, crachás e recusas que chegaram nas filas')}` +
      `${criarLinha('show', 'scan', 'Apresentar credencial', 'Responde ao desafio de quem verifica')}</div>`
    );

    $('#sheetBody').onclick = (evento) => this.menuAcoes_click(evento);
  }

  menuAcoes_click(evento) {
    const botao = evento.target.closest('[data-act]');
    if (!botao) return;

    const acoes = {
      ask: () => this.AbrirSolicitacaoIdentidade(),
      access: () => this.AbrirSolicitacaoAcesso(),
      get: () => this.BuscarRespostasAgora(),
      show: () => this.AbrirApresentacaoCredencial(null)
    };

    const manipulador = acoes[botao.dataset.act];
    if (typeof manipulador === 'function') manipulador();
  }

  AbrirApresentacaoCredencial(identificadorPreSelecionado) {
    this._ControladorApresentacao.AbrirModal(identificadorPreSelecionado);
  }

  VisualizarCredencial(identificador) {
    const registro = ses.items.find((item) => item.rec.id === identificador);
    if (!registro) return;

    const dados = registro.data;
    const payload = decodeJWT(dados.jwt).payload;
    const estado = PoliticaCredencial.AvaliarEstado(dados);
    const linhasAfirmacoes = vcClaims(payload)
      .map(
        ([chave, valor]) =>
          `<div class="kr"><div class="h"><small>${esc(chave)}</small></div><div class="v">${esc(fmtVal(valor))}</div></div>`
      )
      .join('');

    openSheet(
      `${this._RenderizadorCartoes.CriarHtmlCartaoCredencial(registro, true)}` +
      `<div class="sec-h">Afirmações</div><div class="list glass flat">${linhasAfirmacoes || '<div class="empty">Sem afirmações.</div>'}</div>` +
      `<div class="sec-h">Origem</div><div class="list glass flat">` +
      `<div class="kr"><div class="h"><small>Emissor</small></div><div class="v">${esc(dados.issuerName)}</div>` +
      `<div class="v mono" style="margin-top:4px">${esc(dados.issuerDid)}</div></div>` +
      `<div class="kr"><div class="h"><small>Emitida em</small><span class="pill ${estado.Codigo}">${esc(estado.Rotulo)}</span></div>` +
      `<div class="v">${payload.iat ? fmtDate(payload.iat * 1000) : 'Não informado'}</div></div></div>` +
      `<details class="raw"><summary>Ver credencial (JWT)</summary><p>É este texto que o emissor assinou. Sozinho, ele não serve como prova de posse.</p><pre class="mono">${esc(dados.jwt)}</pre></details>` +
      `<button class="btn" id="scP">Apresentar</button>` +
      `<button class="btn ghost" id="scD" style="color:var(--out)">Remover da carteira</button>`
    );

    $('#sheetBody').onclick = (evento) => this.CopiarDidDoCartao(evento);
    $('#scP').onclick = () => this.AbrirApresentacaoCredencial(identificador);
    $('#scD').onclick = async () => {
      const confirmado = await confirmSheet(
        'Remover credencial',
        'Ela sai desta carteira. O registro no emissor continua igual, e você pode pedir outra.',
        'Remover',
        true
      );
      if (!confirmado) return;
      ses.items = ses.items.filter((item) => item.rec.id !== identificador);
      await this.PersistirItens();
      this.RenderizarCredenciais();
      toast('Credencial removida');
    };
  }

  AbrirSolicitacaoIdentidade() {
    const identidadesElegiveis = this._ServicoIdentidades
      .ObterIdentidades()
      .filter((id) => this._ServicoIdentidades.PodeSolicitarAprovacao(id));
    let selecaoAtual = identidadesElegiveis.length ? identidadesElegiveis[0].Numero : 'novo';

    const criarOpcao = (identidade) =>
      `<button class="choice" data-n="${esc(String(identidade.Numero))}" aria-pressed="${identidade.Numero === selecaoAtual}">` +
      `<span class="rd"></span><span class="t"><b>${esc(identidade.Nome || 'Sem nome')} · ${esc(identidade.ObterDescricaoPerfil())}</b>` +
      `<small>${esc(this._ServicoIdentidades.AvaliarEstadoIdentidade(identidade))} · ${esc(shortDid(identidade.IdentidadeCriptografica.did))}</small></span></button>`;

    const opcoesPerfis = Object.entries(IdentidadePerfil.PerfisDisponiveis)
      .map(([chave, rotulo]) => `<option value="${esc(chave)}">${esc(rotulo)}</option>`)
      .join('');

    openSheet(
      `<h3>Solicitar aprovação de identidade</h3>` +
      `<p class="sub">Escolha a identidade ou crie uma nova. Todas saem das suas 12 palavras, cada uma com um DID próprio.</p>` +
      `<div class="list glass flat" id="aqL">${identidadesElegiveis.map(criarOpcao).join('')}` +
      `<button class="choice" data-n="novo" aria-pressed="${selecaoAtual === 'novo'}"><span class="rd"></span>` +
      `<span class="t"><b>+ Nova identidade</b><small>Nome e perfil novos, com um DID novo</small></span></button></div>` +
      `<label class="f" id="aqNF"><span>Nome</span><input id="aqN" autocomplete="name" placeholder="Como deve aparecer na identidade"></label>` +
      `<label class="f"><span>Perfil</span><select id="aqP">${opcoesPerfis}</select></label>` +
      `<label class="f" id="aqRF" hidden><span>Nome do perfil</span><input id="aqR" autocomplete="off" placeholder="Ex.: Clube, Associação, Igreja"></label>` +
      `<label class="f" id="aqEF"><span>Governança</span><select id="aqE"><option value="">Buscando…</option></select></label>` +
      `<p class="hint" id="aqEH">O pedido vai cifrado pela fila: só essa Governança consegue ler.</p>` +
      `<label class="f"><span>Observação (opcional)</span><input id="aqO" autocomplete="off"></label>` +
      `<button class="btn" id="aqGo">Enviar pedido</button>`
    );

    let governancasDisponiveis = [];
    lerDiretorio('governanca')
      .then((lista) => {
        governancasDisponiveis = lista;
        if (!$('#aqE')) return;
        $('#aqE').innerHTML = lista.length
          ? lista
              .map(
                (gov) =>
                  `<option value="${esc(gov.did)}">${esc(gov.name || 'Governança')} · ${esc(shortDid(gov.did))} · ${fmtDate(gov.iat * 1000)}</option>`
              )
              .join('')
          : '<option value="">Nenhuma Governança publicada</option>';
        const padrao = GOVERNANCA_PADRAO.did && lista.find((gov) => gov.did === GOVERNANCA_PADRAO.did);
        if (padrao) $('#aqE').value = padrao.did;
      })
      .catch((erro) => {
        if ($('#aqE')) $('#aqE').innerHTML = `<option value="">${esc(erro.message)}</option>`;
      });

    const preencherFormulario = () => {
      const selecionada = identidadesElegiveis.find((item) => item.Numero === selecaoAtual);
      $('#aqN').value = selecionada ? selecionada.Nome : '';
      $('#aqP').value = selecionada ? selecionada.Perfil : 'identidade';
      $('#aqR').value = selecionada ? selecionada.Rotulo : '';
      $('#aqRF').hidden = $('#aqP').value !== 'personalizada';
    };

    preencherFormulario();
    $('#aqP').onchange = () => { $('#aqRF').hidden = $('#aqP').value !== 'personalizada'; };
    $('#aqL').onclick = (evento) => {
      const botao = evento.target.closest('[data-n]');
      if (!botao) return;
      selecaoAtual = botao.dataset.n === 'novo' ? 'novo' : Number(botao.dataset.n);
      $('#aqL').querySelectorAll('[data-n]').forEach((item) => item.setAttribute('aria-pressed', item === botao));
      preencherFormulario();
    };

    $('#aqGo').onclick = async () => {
      const nome = $('#aqN').value.trim();
      const perfil = $('#aqP').value;
      const rotulo = perfil === 'personalizada' ? $('#aqR').value.trim() : '';

      if (!nome) { shake($('#aqNF')); $('#aqN').focus(); return; }
      if (perfil === 'personalizada' && !rotulo) { shake($('#aqRF')); $('#aqR').focus(); return; }

      const governanca = governancasDisponiveis.find((gov) => gov.did === $('#aqE').value);
      const elementoDica = $('#aqEH');
      if (!governanca) {
        elementoDica.textContent = 'Escolha a Governança. Sem conexão, o pedido não sai.';
        elementoDica.classList.add('bad');
        shake($('#aqEF'));
        return;
      }

      elementoDica.classList.remove('bad');
      $('#aqGo').disabled = true;

      try {
        await this._Container.SolicitarIdentidade.Executar({
          selecao: selecaoAtual,
          nome,
          perfil,
          rotulo,
          observacao: $('#aqO').value.trim(),
          governanca,
          sessao: ses,
          obterPerfis: () => this._ServicoIdentidades.ObterRegistrosPerfil(),
          derivarPerfil: (numero) => this._ServicoIdentidades.DerivarPerfil(numero),
          guardarPerfil: (numero, alteracoes) => this._ServicoIdentidades.GuardarPerfil(numero, alteracoes)
        });
      } catch (erro) {
        $('#aqGo').disabled = false;
        if (piiProblem({ nome, perfil: rotulo })) return toast(erro.message, true);
        elementoDica.textContent = erro.message;
        elementoDica.classList.add('bad');
        return;
      }

      closeSheet();
      this.RenderizarIdentidade();
      this.RenderizarCredenciais();
      toast(`Pedido enviado à ${governanca.name || 'Governança'}`);
    };
  }

  AbrirSolicitacaoAcesso() {
    openSheet(
      `<h3>Solicitar acesso a um app</h3>` +
      `<p class="sub">Escolha o serviço. A carteira lê o cartão dele e confere que o serviço foi aprovado pela mesma Governança que aprovou a sua identidade.</p>` +
      `<div class="list glass flat" id="paS"><div class="empty">Buscando serviços…</div></div>` +
      `<p class="hint" id="paH"></p><div id="paStep"></div>`
    );

    let servicosDisponiveis = [];
    lerDiretorio('servico')
      .then((lista) => {
        servicosDisponiveis = lista.filter((item) => typeof item.payload.cartao === 'string');
        if (!$('#paS')) return;
        $('#paS').innerHTML = servicosDisponiveis.length
          ? servicosDisponiveis
              .map(
                (servico) =>
                  `<button class="choice" data-srv="${esc(servico.did)}" aria-pressed="false"><span class="rd"></span>` +
                  `<span class="t"><b>${esc(servico.name || 'Serviço')}</b><small class="mono">${esc(shortDid(servico.did))}</small></span></button>`
              )
              .join('')
          : '<div class="empty">Nenhum serviço publicado ainda.</div>';
      })
      .catch((erro) => {
        if ($('#paS')) $('#paS').innerHTML = `<div class="empty">${esc(erro.message)}</div>`;
      });

    $('#paS').onclick = (evento) => {
      const botao = evento.target.closest('[data-srv]');
      if (!botao) return;
      $('#paS').querySelectorAll('[data-srv]').forEach((item) => item.setAttribute('aria-pressed', item === botao));
      const servico = servicosDisponiveis.find((item) => item.did === botao.dataset.srv);
      if (servico) this.CarregarCartaoServico(servico);
    };
  }

  async CarregarCartaoServico(servico) {
    const elementoDica = $('#paH');
    const exibirErro = (mensagem) => {
      elementoDica.textContent = mensagem;
      elementoDica.classList.add('bad');
      $('#paStep').innerHTML = '';
    };

    elementoDica.textContent = '';
    elementoDica.classList.remove('bad');

    let validacao;
    try {
      validacao = await this._Container.ValidarCartaoServico.Executar(
        servico,
        this._ServicoIdentidades.ObterIdentidadesAprovadas()
      );
    } catch (erro) {
      return exibirErro(erro.message);
    }

    const { DidServico, Cartao, AplicativoUnico, ListaAplicativos, IdentidadesCompativeis } = validacao;
    const marcadoPadrao = AplicativoUnico ? 'true' : 'false';
    const catalogoPorNome = new Map(
      (Array.isArray(Cartao.catalogo) ? Cartao.catalogo : []).map((app) => [String(app.nome), app])
    );

    const obterDetalhesApp = (nomeAplicativo) => {
      const aplicativo = catalogoPorNome.get(nomeAplicativo);
      if (!aplicativo) return '';
      const funcoes = (aplicativo.funcoes || []).map((funcao) => String(funcao.nome));
      const grupos = (aplicativo.grupos || []).map((grupo) => String(grupo.nome));
      return [
        funcoes.length ? `Funcionalidades: ${funcoes.join(', ')}` : '',
        grupos.length ? `Grupos: ${grupos.join(', ')}` : ''
      ]
        .filter(Boolean)
        .map((texto) => `<small class="blk">${esc(texto)}</small>`)
        .join('');
    };

    const tituloVeredito = AplicativoUnico
      ? `${AplicativoUnico} · ${Cartao.name || 'Serviço'}`
      : Cartao.name || 'Serviço';

    $('#paStep').innerHTML =
      `${verdictHtml(true, esc(tituloVeredito), 'Serviço aprovado pela Governança da sua identidade.')}` +
      `<div class="sec-h">Apps</div>` +
      `<div class="list glass flat" id="paApps">${ListaAplicativos.map(
        (nomeApp) =>
          `<button class="choice" data-app="${esc(nomeApp)}" aria-pressed="${marcadoPadrao}">` +
          `<span class="rd"></span><span class="t"><b>${esc(nomeApp)}</b>${obterDetalhesApp(nomeApp)}</span></button>`
      ).join('')}</div>` +
      `<label class="f"><span>Identidade que vai usar o crachá</span>` +
      `<select id="paI">${IdentidadesCompativeis.map(
        (item) =>
          `<option value="${esc(String(item.Identidade.Numero))}">${esc(PoliticaCredencial.ExtrairTituloPrincipal(item.Credencial.data))} · ${esc(item.Identidade.ObterDescricaoPerfil())}</option>`
      ).join('')}</select></label>` +
      `<button class="btn" id="paGo">Enviar pedido</button>`;

    $('#paApps').onclick = (evento) => {
      const botao = evento.target.closest('[data-app]');
      if (botao) botao.setAttribute('aria-pressed', botao.getAttribute('aria-pressed') !== 'true');
    };

    $('#paGo').onclick = async () => {
      const aplicativosEscolhidos = [...$('#paApps').querySelectorAll('[aria-pressed="true"]')].map(
        (botao) => botao.dataset.app
      );
      if (!aplicativosEscolhidos.length) return toast('Escolha ao menos um app', true);

      const numeroEscolhido = Number($('#paI').value);
      const selecionado =
        IdentidadesCompativeis.find((item) => item.Identidade.Numero === numeroEscolhido) ||
        IdentidadesCompativeis[0];

      const identidadeCrypto = selecionado.Identidade.IdentidadeCriptografica;
      const instanteAtual = now();
      const numeroUnico = b64u.enc(rnd(16));

      const tokenPedido = await signJWT(
        'pedido+jwt',
        {
          iss: identidadeCrypto.did,
          sub: identidadeCrypto.did,
          aud: DidServico,
          name: PoliticaCredencial.ExtrairTituloPrincipal(selecionado.Credencial.data),
          perfil: selecionado.Identidade.ObterDescricaoPerfil(),
          wanted: 'BadgeCredential',
          apps: aplicativosEscolhidos,
          identidade: selecionado.Credencial.data.jwt,
          servico: Cartao.name || '',
          note: '',
          x: identidadeCrypto.xMb,
          nonce: numeroUnico,
          iat: instanteAtual,
          exp: instanteAtual + 7 * 86400
        },
        identidadeCrypto
      );

      $('#paGo').disabled = true;
      try {
        await enviarSolicitacao(servico, tokenPedido, numeroUnico);
      } catch (erro) {
        $('#paGo').disabled = false;
        return toast(erro.message, true);
      }

      await this.SalvarItem({
        type: 'acesso',
        nonce: numeroUnico,
        servico: Cartao.name || 'Serviço',
        srvDid: DidServico,
        apps: aplicativosEscolhidos,
        did: identidadeCrypto.did,
        perfil: selecionado.Identidade.ObterDescricaoPerfil(),
        status: 'aguardando',
        at: Date.now()
      });

      closeSheet();
      this.RenderizarCredenciais();
      toast(`Pedido enviado a ${Cartao.name || 'o serviço'}`);
    };
  }
}

const ApresentadorPrincipalCarteira = new ApresentadorCarteira(ContainerPrincipalCarteira);

const APP = {
  db: 'systekna-carteira',
  dominio: '',
  label: 'Carteira',
  dataKeys: ['items'],
  createdMsg: 'Carteira criada',
  autoDefault: 3,
  importHint: 'Junta as credenciais do backup às que já estão aqui',
  howHtml:
    `<p><b>12 palavras.</b> São 128 bits de aleatoriedade no padrão BIP39. Delas saem, por HKDF, a chave Ed25519 que forma o seu DID e assina, a chave X25519 que recebe mensagens cifradas e a chave AES-256-GCM que cifra a carteira.</p>` +
    `<p><b>Pedido.</b> Para receber uma credencial, a carteira assina um pedido com a sua chave.</p>` +
    `<p><b>Credencial.</b> Afirmação assinada pela chave do emissor e cifrada localmente.</p>` +
    `<p><b>Apresentação.</b> Resposta assinada a um desafio único do verificador.</p>`,
  load: () => ApresentadorPrincipalCarteira.CarregarSessao(),
  enter: () => ApresentadorPrincipalCarteira.EntrarNaAplicacao(),
  onView: (visao) => ApresentadorPrincipalCarteira.AoTrocarVisao(visao),
  onLock: () => ApresentadorPrincipalCarteira.AoBloquearSessao(),
  exportData: () => ApresentadorPrincipalCarteira.ExportarDadosBackup(),
  importData: (registros) => ApresentadorPrincipalCarteira.ImportarDadosBackup(registros)
};
