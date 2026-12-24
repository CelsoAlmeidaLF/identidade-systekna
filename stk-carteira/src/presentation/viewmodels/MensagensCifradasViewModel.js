/* ================= stk-carteira :: Camada de Apresentação :: MensagensCifradasViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelos comandos de cifragem, decifragem e cópia de chaves na aba Identidade.
 */
class MensagensCifradasViewModel {
  VincularEventos() {
    wireSeg($('#mSeg'), (botao, indice) => {
      $('#mA').hidden = indice !== 0;
      $('#mB').hidden = indice !== 1;
    });

    $('#mMe').onclick = () => this.botaoUsarMinhaChave_click();
    $('#mSeal').onclick = () => this.botaoCifrarMensagem_click();
    $('#mCopy').onclick = () => this.botaoCopiarMensagemCifrada_click();
    $('#mOpen').onclick = () => this.botaoDecifrarMensagem_click();

    document.querySelectorAll('[data-copyid]').forEach((botao) => {
      botao.onclick = () => this.botaoCopiarIdentidade_click(botao);
    });
  }

  botaoUsarMinhaChave_click() {
    $('#mTo').value = ses.xMb;
  }

  async botaoCifrarMensagem_click() {
    const destinatario = $('#mTo').value.trim();
    const mensagem = $('#mText').value;

    if (!destinatario) {
      $('#mTo').focus();
      return toast('Informe a chave do destinatário', true);
    }
    if (!mensagem) {
      $('#mText').focus();
      return toast('Escreva a mensagem', true);
    }

    try {
      $('#mSealed').value = await sealFor(destinatario, mensagem);
      $('#mText').value = '';
      $('#mSealOut').hidden = false;
      toast('Mensagem cifrada');
    } catch (erro) {
      toast(erro.message, true);
    }
  }

  botaoCopiarMensagemCifrada_click() {
    copy($('#mSealed').value);
  }

  async botaoDecifrarMensagem_click() {
    const containerSaida = $('#mOpenOut');
    const mensagemCifrada = $('#mIn').value.trim();

    if (!mensagemCifrada) {
      $('#mIn').focus();
      return;
    }

    try {
      const textoDecifrado = await openMsg(mensagemCifrada);
      containerSaida.innerHTML =
        `<div class="list glass flat mt"><div class="kr">` +
        `<div class="h"><small>Mensagem decifrada</small></div>` +
        `<div class="v">${esc(textoDecifrado)}</div></div></div>`;
    } catch (erro) {
      containerSaida.innerHTML =
        `<div class="mt">${verdictHtml(false, 'Não foi possível decifrar', esc(erro.message))}</div>`;
    }
  }

  botaoCopiarIdentidade_click(botao) {
    copy(botao.dataset.copyid === 'did' ? ses.did : ses.xMb);
  }
}
