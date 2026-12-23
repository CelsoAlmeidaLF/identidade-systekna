/* ================= stk-carteira :: Camada de Apresentação :: Controlador de Apresentação ================= */

/**
 * Controlador responsável pelo fluxo de leitura de desafio e assinatura de Verifiable Presentation (vp+jwt).
 */
class ControladorApresentacaoCredencial {
  constructor(servicoIdentidades) {
    this._ServicoIdentidades = servicoIdentidades;
  }

  AbrirModal(identificadorPreSelecionado) {
    openSheet(
      `<h3>Apresentar credencial</h3>` +
      `<p class="sub">Cole o desafio de quem vai verificar. Ele muda a cada vez, então uma apresentação copiada não serve de novo.</p>` +
      `<label class="f" id="apF"><span>Desafio</span><textarea class="mono" id="apT" rows="4" spellcheck="false" placeholder="eyJhbGciOiJFZERTQSIs…"></textarea></label>` +
      `<p class="hint" id="apH"></p><button class="btn" id="apGo">Ler desafio</button><div id="apStep"></div>`
    );

    $('#apGo').onclick = () => this.botaoLerDesafio_click(identificadorPreSelecionado);
  }

  async botaoLerDesafio_click(identificadorPreSelecionado) {
    const elementoDica = $('#apH');
    const exibirErro = (mensagem) => {
      elementoDica.textContent = mensagem;
      elementoDica.classList.add('bad');
      shake($('#apF'));
      $('#apStep').innerHTML = '';
    };

    elementoDica.textContent = '';
    elementoDica.classList.remove('bad');

    let resultado;
    try {
      resultado = await verifyJWT($('#apT').value, undefined, {
        strictSignature: false,
        ignoreExp: true
      });
    } catch (erro) {
      return exibirErro(erro.message);
    }

    const desafio = resultado.payload;
    if (resultado.header.typ !== 'desafio+jwt') {
      return exibirErro('Isto não é um desafio. Peça a quem verifica para gerar um.');
    }
    if (!resultado.ok) {
      return exibirErro('A assinatura do desafio não confere. Não responda.');
    }
    if (desafio.exp < now()) {
      return exibirErro('Este desafio expirou. Peça um novo.');
    }

    const credenciaisValidas = this._ServicoIdentidades
      .ObterCredenciais()
      .filter((item) => PoliticaCredencial.EstaUtilizavel(item.data));

    const credenciaisCompativeis =
      desafio.accept && desafio.accept !== 'any'
        ? credenciaisValidas.filter((item) => item.data.vtype === desafio.accept)
        : credenciaisValidas;

    const escolhidaInicial =
      credenciaisCompativeis.find((item) => item.rec.id === identificadorPreSelecionado) ||
      credenciaisCompativeis[0];
    let identificadorSelecionado = escolhidaInicial ? escolhidaInicial.rec.id : null;

    const htmlSelecao = credenciaisCompativeis.length
      ? `<div class="sec-h">Escolha a credencial</div><div class="list glass flat" id="apC">${credenciaisCompativeis
          .map((item) => {
            const didSujeito = this._ServicoIdentidades.ObterSujeitoCredencial(item.data);
            const dono = this._ServicoIdentidades.ObterIdentidadePorDid(didSujeito);
            const prefixoPerfil = dono ? `${esc(dono.ObterDescricaoPerfil())} · ` : '';
            return (
              `<button class="choice" data-pk="${esc(item.rec.id)}" aria-pressed="${item.rec.id === identificadorSelecionado}">` +
              `<span class="rd"></span><span class="t"><b>${esc(vcLabel(item.data.vtype))}: ${esc(PoliticaCredencial.ExtrairTituloPrincipal(item.data))}</b>` +
              `<small>${prefixoPerfil}Emitida por ${esc(item.data.issuerName)}</small></span></button>`
            );
          })
          .join('')}</div><button class="btn" id="apSign">Assinar e apresentar</button>`
      : verdictHtml(
          false,
          'Nenhuma credencial serve',
          'Você não tem uma credencial válida do tipo exigido. Peça uma ao emissor.'
        );

    $('#apStep').innerHTML =
      `<div class="list glass flat mt">` +
      `<div class="kr"><div class="h"><small>Quem pede</small></div><div class="v">${esc(desafio.name || 'Verificador')}</div>` +
      `<div class="v mono" style="margin-top:4px">${esc(resultado.did)}</div></div>` +
      `<div class="kr"><div class="h"><small>Para quê</small></div><div class="v">${esc(desafio.purpose || 'Não informado')}</div></div>` +
      `<div class="kr"><div class="h"><small>O que exige</small></div><div class="v">${desafio.accept && desafio.accept !== 'any' ? esc(vcLabel(desafio.accept)) : 'Qualquer credencial'}</div></div></div>` +
      `${htmlSelecao}<div id="apOut"></div>`;

    const listaSelecao = $('#apC');
    if (listaSelecao) {
      listaSelecao.onclick = (evento) => {
        const botao = evento.target.closest('[data-pk]');
        if (!botao) return;
        identificadorSelecionado = botao.dataset.pk;
        listaSelecao
          .querySelectorAll('[data-pk]')
          .forEach((item) => item.setAttribute('aria-pressed', item === botao));
      };
    }

    const botaoAssinar = $('#apSign');
    if (botaoAssinar) {
      botaoAssinar.onclick = async () => {
        const credencialEscolhida = ses.items.find((item) => item.rec.id === identificadorSelecionado);
        if (!credencialEscolhida) return;

        const instanteAtual = now();
        const didSujeito = this._ServicoIdentidades.ObterSujeitoCredencial(credencialEscolhida.data);
        const dono = this._ServicoIdentidades.ObterIdentidadePorDid(didSujeito);
        const identidadeAssinante = dono ? dono.IdentidadeCriptografica : ses;

        const apresentacaoAssinada = embrulhar(
          await signJWT(
            'vp+jwt',
            {
              iss: identidadeAssinante.did,
              sub: identidadeAssinante.did,
              aud: resultado.did,
              nonce: desafio.nonce,
              iat: instanteAtual,
              exp: instanteAtual + 300,
              vp: {
                '@context': VC_CONTEXT,
                type: ['VerifiablePresentation'],
                holder: identidadeAssinante.did,
                verifiableCredential: [credencialEscolhida.data.jwt]
              }
            },
            identidadeAssinante
          )
        );

        $('#apOut').innerHTML =
          `<label class="f"><span>Apresentação assinada, válida por 5 minutos</span>` +
          `<textarea class="mono" rows="5" readonly id="apJ">${esc(apresentacaoAssinada)}</textarea></label>` +
          `<button class="btn ghost" id="apCp">Copiar apresentação</button>`;
        $('#apCp').onclick = () => copy(apresentacaoAssinada, 'Apresentação copiada');
        toast('Apresentação assinada');
      };
    }
  }
}
