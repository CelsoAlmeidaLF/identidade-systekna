/* ================= stk-governanca :: Camada de Apresentação :: RotacaoChaveViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelo fluxo de troca de chave criptográfica (rotação DP-09) da Governança.
 */
class RotacaoChaveViewModel {
  constructor(apresentador) {
    this._Apresentador = apresentador;
  }

  VincularEventos() {
    $('#gRot').onclick = () => this.botaoTrocarChave_click();
    $('#gRotAv').onclick = () => this.botaoCopiarAvisoRotacao_click();
  }

  async botaoTrocarChave_click() {
    const confirmado = await confirmSheet(
      'Trocar a chave da Governança',
      'A Governança passa a assinar com 12 palavras novas. As palavras atuais deixam de abrir esta Governança e quem confia nela deve importar o aviso de troca.',
      'Continuar',
      true
    );
    if (!confirmado) return;
    if (!(await reauth('Trocar a chave'))) return;

    const entropia = rnd(16);
    const palavras = await entropyToWords(entropia, 'pt');
    const posicoes = [];
    while (posicoes.length < 3) {
      const posicao = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 12);
      if (!posicoes.includes(posicao)) posicoes.push(posicao);
    }

    this._Apresentador.RotacaoEmAndamento = {
      ent: entropia,
      words: palavras,
      check: posicoes.sort((a, b) => a - b),
      pin: null
    };

    openSheet(
      `<h3>As 12 palavras novas</h3>` +
      `<p class="sub">Anote em papel, nesta ordem. Elas passam a ser a identidade da Governança.</p>` +
      `<ol class="words glass veil" id="rtWords">${palavras.map((palavra) => `<li>${esc(palavra)}</li>`).join('')}</ol>` +
      `<div class="reveal"><button class="link" id="rtVeil" style="margin:0">Mostrar palavras</button></div>` +
      `<div id="rtConf">${this._Apresentador.RotacaoEmAndamento.check
        .map((posicao) => `<label class="f" data-p="${posicao}"><span>Palavra nº ${posicao}</span><input autocomplete="off" autocapitalize="none" spellcheck="false"></label>`)
        .join('')}</div>` +
      `<p class="hint" id="rtH"></p><button class="btn" id="rtGo">Conferir e criar o PIN</button>`,
      () => {
        if (this._Apresentador.RotacaoEmAndamento && this._Apresentador.RotacaoEmAndamento.ent) {
          this._Apresentador.RotacaoEmAndamento.ent.fill(0);
        }
        this._Apresentador.RotacaoEmAndamento = null;
      }
    );

    $('#rtVeil').onclick = () => {
      const grade = $('#rtWords');
      grade.classList.toggle('veil');
      $('#rtVeil').textContent = grade.classList.contains('veil') ? 'Mostrar palavras' : 'Esconder palavras';
    };

    $('#rtGo').onclick = () => {
      let palavrasCorretas = true;
      $('#rtConf').querySelectorAll('.f').forEach((campo) => {
        const valida = normWords(campo.querySelector('input').value)[0] === this._Apresentador.RotacaoEmAndamento.words[campo.dataset.p - 1];
        campo.classList.toggle('bad', !valida);
        if (!valida) palavrasCorretas = false;
      });
      if (!palavrasCorretas) {
        $('#rtH').textContent = 'Alguma palavra não confere. Confira a anotação.';
        $('#rtH').classList.add('bad');
        return;
      }

      $('#sheetBody').innerHTML = `<div style="text-align:center"><h3 id="rtT">PIN da chave nova</h3><p class="sub">Seis dígitos, sem sequências.</p><div id="rtPad"></div></div>`;
      let primeiroPin = null;
      makePad($('#rtPad'), {
        onPin: async (pin, teclado) => {
          if (!primeiroPin) {
            if (weakPin(pin)) return teclado.reset(WEAK_MSG, true);
            primeiroPin = pin;
            $('#rtT').textContent = 'Repita o PIN';
            return teclado.reset();
          }
          if (pin !== primeiroPin) {
            primeiroPin = null;
            $('#rtT').textContent = 'PIN da chave nova';
            return teclado.reset('Os PINs não conferem. Comece de novo.', true);
          }
          teclado.say('Trocando a chave…');
          await this._Apresentador.TrocarChaveGovernanca(pin);
        }
      });
    };
  }

  botaoCopiarAvisoRotacao_click() {
    const ultimoAviso = (this._Apresentador.Estado.rotations || []).at(-1);
    if (ultimoAviso) copy(embrulhar(ultimoAviso), 'Aviso de troca copiado');
  }
}
