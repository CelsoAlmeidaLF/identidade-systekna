/* ================= stk-governanca :: Camada de Apresentação :: EmissoresConfiaveisViewModel (MVVM) ================= */

/**
 * ViewModel responsável pela gestão da lista de confiança, nome público e política de status.
 */
class EmissoresConfiaveisViewModel {
  constructor(apresentador) {
    this._Apresentador = apresentador;
  }

  VincularEventos() {
    $('#pAll').onclick = () => this.botaoVerLivro_click();
    $('#gNameS').onclick = () => this.botaoSalvarNomeGovernanca_click();
    $('#gDidC').onclick = () => this.botaoCopiarDidGovernanca_click();
    $('#gTrustRot').onclick = () => this.botaoImportarRotacaoConfiavel_click();
    $('#gPol').onclick = () => this.botaoAlternarPoliticaStatus_click();
    $('#gTrustAdd').onclick = () => this.botaoAdicionarEmissorConfiavel_click();
    $('#gTrust').onclick = (evento) => this.listaEmissoresConfiaveis_click(evento);
    $('#gIssued').onclick = (evento) => this.listaEmitidas_click(evento);
  }

  botaoVerLivro_click() { showBook(); }
  botaoCopiarDidGovernanca_click() { copy(ses.did, 'DID copiado'); }

  async botaoSalvarNomeGovernanca_click() {
    const novoNome = $('#gName').value.trim();
    if (!novoNome || novoNome === this._Apresentador.Estado.name) return;
    this._Apresentador.Estado.name = novoNome;
    await ato('nome', `Nome público alterado para ${novoNome}`);
    await save();
    $('#whoLabel').textContent = novoNome;
    this._Apresentador.PublicarNoDiretorio();
    toast('Nome salvo');
  }

  botaoImportarRotacaoConfiavel_click() {
    openSheet(
      `<h3>Importar troca de chave</h3>` +
      `<p class="sub">Cole o aviso de troca de um emissor em que você confia.</p>` +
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
      let resultado;
      try { resultado = await avisoValido($('#irT').value); }
      catch (erro) { return exibirErro(erro.message); }

      const emissor = this._Apresentador.Estado.trust.find((item) => item.did === resultado.payload.iss);
      if (!emissor) {
        const jaImportado = this._Apresentador.Estado.trust.some((item) => item.did === resultado.payload.novo);
        return exibirErro(jaImportado ? 'Esta troca já foi importada.' : 'O emissor da chave antiga não está na sua lista de confiança.');
      }

      emissor.did = resultado.payload.novo;
      emissor.at = Date.now();
      await ato('confianca', `${emissor.name} trocou de chave: ${shortDid(resultado.payload.iss)} → ${shortDid(resultado.payload.novo)}`, resultado.payload.novo);
      await save();
      closeSheet();
      this._Apresentador.RenderizarGovernanca();
      toast('Troca de chave importada');
    };
  }

  async botaoAlternarPoliticaStatus_click() {
    const aceitar = !this._Apresentador.Estado.acceptUnverifiable;
    if (aceitar) {
      const confirmado = await confirmSheet(
        'Aceitar status não verificável',
        'Credenciais de emissores confiáveis passam a ser aprovadas mesmo sem conferir se foram revogadas.',
        'Aceitar',
        true
      );
      if (!confirmado) return;
    }
    this._Apresentador.Estado.acceptUnverifiable = aceitar;
    await ato('politica', aceitar ? 'Política: aceitar credenciais de outros emissores sem status verificável' : 'Política: recusar credenciais de outros emissores sem status verificável');
    await save();
    this._Apresentador.RenderizarGovernanca();
    toast('Política alterada');
  }

  botaoAdicionarEmissorConfiavel_click() {
    openSheet(
      `<h3>Adicionar emissor confiável</h3>` +
      `<label class="f" id="tnF"><span>Nome</span><input id="tn" autocomplete="off" placeholder="Ex.: Universidade de Campinas"></label>` +
      `<label class="f" id="tdF"><span>DID do emissor</span><input id="td" class="mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="did:key:z6Mk…"></label>` +
      `<p class="hint" id="tH"></p><button class="btn" id="tGo">Adicionar à lista</button>`
    );

    $('#tGo').onclick = async () => {
      const nome = $('#tn').value.trim();
      const did = $('#td').value.trim();
      const elementoDica = $('#tH');
      if (!nome) return shake($('#tnF'));
      try { await didToEdKey(did); }
      catch (erro) { elementoDica.textContent = erro.message; elementoDica.classList.add('bad'); return shake($('#tdF')); }

      if (did === ses.did || this._Apresentador.Estado.trust.some((item) => item.did === did)) {
        elementoDica.textContent = 'Este DID já é confiável.';
        elementoDica.classList.add('bad');
        return;
      }

      this._Apresentador.Estado.trust.push({ name: nome, did, at: Date.now() });
      await ato('confianca', `${nome} adicionado aos emissores confiáveis`, did);
      await save();
      closeSheet();
      this._Apresentador.RenderizarGovernanca();
      toast('Emissor adicionado');
    };
  }

  async listaEmissoresConfiaveis_click(evento) {
    const botaoRemover = evento.target.closest('[data-untrust]');
    if (!botaoRemover) return;
    const indice = Number(botaoRemover.dataset.untrust);
    const emissor = this._Apresentador.Estado.trust[indice];
    if (!emissor) return;
    if (!(await confirmSheet('Remover emissor', `Credenciais de ${esc(emissor.name)} deixam de ser aceitas aqui.`, 'Remover', true))) return;
    this._Apresentador.Estado.trust.splice(indice, 1);
    await ato('confianca', `${emissor.name} removido dos emissores confiáveis`, emissor.did);
    await save();
    this._Apresentador.RenderizarGovernanca();
    toast('Emissor removido');
  }

  listaEmitidas_click(evento) {
    const botao = evento.target.closest('[data-iss]');
    if (botao) showIssued(Number(botao.dataset.iss), () => this._Apresentador.RenderizarGovernanca());
  }
}
