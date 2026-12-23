/* ================= stk-servicos :: Camada de Apresentação :: PortaoAcessoViewModel (MVVM) ================= */

/**
 * ViewModel responsável pelo Portão de Acesso (geração de desafio, monitoramento de fila e verificação de prova).
 */
class PortaoAcessoViewModel {
  VincularEventos() {
    $('#gaApp').onchange = () => this.seletorAplicativoPortao_change();
    $('#gaGen').onclick = () => this.botaoGerarDesafioPortao_click();
    $('#gaAutoWait').onclick = () => this.botaoMonitorarFilaPortao_click();
    $('#gaChalC').onclick = () => this.botaoCopiarDesafioPortao_click();
    $('#gaGo').onclick = () => this.botaoVerificarProvaPortao_click();
  }

  seletorAplicativoPortao_change() { fillGateFns(); }

  async botaoGerarDesafioPortao_click() {
    const nomeAplicativo = $('#gaApp').value;
    const aplicativo = appDe(nomeAplicativo);
    if (!aplicativo) return toast('Crie um app em Serviço › Apps', true);
    if (!credOk()) return toast('Sem aprovação de emissão válida para o serviço', true);

    const funcao = aplicativo.funcoes.find((item) => item.id === $('#gaFn').value);
    const numeroUnico = b64u.enc(rnd(18));
    const instanteAtual = now();
    const finalidade = funcao ? `${funcao.nome} em ${nomeAplicativo}` : `Acesso a ${nomeAplicativo}`;

    $('#gaChalT').value = embrulhar(
      await signJWT('desafio+jwt', {
        iss: ses.did,
        name: nomeServico(),
        nonce: numeroUnico,
        purpose: finalidade,
        accept: 'BadgeCredential',
        app: nomeAplicativo,
        ...(funcao ? { funcao: funcao.id } : {}),
        iat: instanteAtual,
        exp: instanteAtual + 600
      })
    );

    st.challenges = st.challenges.filter((desafio) => desafio.exp > instanteAtual - 86400);
    st.challenges.push({
      nonce: numeroUnico,
      type: 'BadgeCredential',
      app: nomeAplicativo,
      ...(funcao ? { funcao: funcao.id, funcaoNome: funcao.nome } : {}),
      purpose: finalidade,
      iat: instanteAtual,
      exp: instanteAtual + 600,
      used: false
    });
    await save();
    $('#gaChal').hidden = false;
    toast('Desafio gerado');
    iniciarEsperaDesafioNaFila(numeroUnico);
  }

  botaoMonitorarFilaPortao_click() {
    const ultimoDesafio = st.challenges[st.challenges.length - 1];
    if (!ultimoDesafio) return toast('Gere um desafio primeiro.', true);
    iniciarEsperaDesafioNaFila(ultimoDesafio.nonce);
    toast('Monitorando fila Firestore...');
  }

  botaoCopiarDesafioPortao_click() { copy($('#gaChalT').value, 'Desafio copiado'); }

  async botaoVerificarProvaPortao_click() {
    if (!$('#gaPT').value.trim()) {
      shake($('#gaF'));
      return;
    }

    const resultado = await checkProva($('#gaPT').value);
    const aprovado = resultado.checks.every((checagem) => checagem.ok === true);
    if (resultado.chOk) resultado.ch.used = true;

    $('#gaOut').innerHTML =
      verdictHtml(
        aprovado,
        aprovado ? 'Acesso liberado' : 'Acesso negado',
        aprovado
          ? `${esc(resultado.nome || shortDid(resultado.holder))} pode ${resultado.fn ? 'usar ' + esc(resultado.fn) + ' em' : 'entrar em'} ${esc(resultado.app)}. Conferido em ${resultado.checks.length} pontos.`
          : 'Veja abaixo o que não passou.'
      ) +
      `<div class="list glass flat mt">${resultado.checks.map(chkRow).join('')}</div>`;

    st.verifs++;
    await ato(
      'verificacao',
      `Acesso ${aprovado ? 'liberado' : 'negado'}${resultado.fn ? ' a ' + resultado.fn + ' em' : ''}${resultado.app ? (resultado.fn ? ' ' : ' a ') + resultado.app : ''}${resultado.nome ? ' para ' + resultado.nome : ''}`,
      resultado.holder || null
    );

    const ultimoAto = st.book[st.book.length - 1];
    const primeiraFalha = resultado.checks.find((checagem) => checagem.ok !== true);
    (st.acessos = st.acessos || []).push({
      n: ultimoAto.n,
      at: ultimoAto.at,
      ok: aprovado,
      app: (resultado.ch && resultado.ch.app) || resultado.app || '',
      fn: resultado.fn || '',
      motivo: aprovado ? '' : (primeiraFalha ? primeiraFalha.label : '')
    });
    await save();
  }
}
