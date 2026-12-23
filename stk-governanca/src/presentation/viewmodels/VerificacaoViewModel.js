/* ================= stk-governanca :: Camada de Apresentação :: VerificacaoViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelos comandos de geração de desafio e verificação de apresentações (vp+jwt).
 */
class VerificacaoViewModel {
  constructor(apresentador, container) {
    this._Apresentador = apresentador;
    this._Container = container;
  }

  VincularEventos() {
    $('#vGen').onclick = () => this.botaoGerarDesafio_click();
    $('#vChalC').onclick = () => this.botaoCopiarDesafio_click();
    $('#vpGo').onclick = () => this.botaoVerificarApresentacao_click();
  }

  async botaoGerarDesafio_click() {
    const tipo = $('#vType').value;
    const finalidade = $('#vPurpose').value.trim() || 'Verificação';
    await this._Container.VerificarApresentacao.gerarDesafio({
      estado: this._Apresentador.Estado,
      meuDid: ses.did,
      type: tipo,
      purpose: finalidade,
      onToken: (token) => { $('#vChalT').value = token; },
      salvarEstado: save
    });
    $('#vChal').hidden = false;
    toast('Desafio gerado');
  }

  botaoCopiarDesafio_click() {
    copy($('#vChalT').value, 'Desafio copiado');
  }

  async botaoVerificarApresentacao_click() {
    if (!$('#vpT').value.trim()) {
      shake($('#vpF'));
      return;
    }

    const resultado = await this._Apresentador.VerificarApresentacao($('#vpT').value);
    const aprovado = resultado.checks.every((checagem) => checagem.ok !== false);
    if (resultado.chOk) resultado.ch.used = true;

    const titular = resultado.q
      ? (vcClaims(resultado.q).find((item) => item[0] === 'nome') || [])[1] || shortDid(resultado.holder)
      : '';

    $('#vpOut').innerHTML =
      verdictHtml(
        aprovado,
        aprovado ? 'Apresentação aprovada' : 'Apresentação recusada',
        aprovado
          ? `${esc(vcLabel(vcType(resultado.q)))} de ${esc(titular)} conferida em ${resultado.checks.length} pontos.`
          : 'Veja abaixo o que não passou.'
      ) +
      `<div class="list glass flat mt">${resultado.checks
        .map((checagem) => this._Apresentador.CriarLinhaVerificacao(checagem))
        .join('')}</div>` +
      (resultado.q
        ? `<div class="sec-h">Afirmações apresentadas</div><div class="list glass flat">${vcClaims(resultado.q)
            .map(([chave, valor]) => `<div class="kr"><div class="h"><small>${esc(chave)}</small></div><div class="v">${esc(fmtVal(valor))}</div></div>`)
            .join('')}</div>`
        : '');

    this._Apresentador.Estado.verifs++;
    await ato(
      'verificacao',
      `Apresentação ${aprovado ? 'aprovada' : 'recusada'}${resultado.q ? ': ' + vcLabel(vcType(resultado.q)) + ' de ' + titular : ''}`,
      resultado.holder || null
    );
    await save();
  }
}
