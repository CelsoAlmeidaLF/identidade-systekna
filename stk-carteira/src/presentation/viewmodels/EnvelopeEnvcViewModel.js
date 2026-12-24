/* ================= stk-carteira :: Camada de Apresentação :: EnvelopeEnvcViewModel ================= */

/**
 * ViewModel para criação/selamento (Markdown + Guardian opcional) e verificação de envelopes .envc.
 */
class EnvelopeEnvcViewModel {
  constructor(useCase) {
    this._useCase = useCase;
    this._ultimoEnvelope = null;
  }

  VincularEventos() {
    const seg = $('#envSeg');
    if (seg) {
      seg.querySelectorAll('button').forEach((btn, idx) => {
        btn.onclick = () => {
          seg.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === idx)));
          if ($('#envCreate')) $('#envCreate').hidden = idx !== 0;
          if ($('#envOpen')) $('#envOpen').hidden = idx !== 1;
        };
      });
    }

    const btnToggle = $('#envGrKeyToggle');
    if (btnToggle) {
      btnToggle.onclick = () => {
        const input = $('#envGrKey');
        const icOpen = $('#envEyeOpen');
        const icOff = $('#envEyeOff');
        if (!input) return;
        const revelar = input.type === 'password';
        input.type = revelar ? 'text' : 'password';
        if (icOpen) icOpen.hidden = revelar;
        if (icOff) icOff.hidden = !revelar;
      };
    }

    if ($('#envSealBtn')) $('#envSealBtn').onclick = () => this._selar();
    if ($('#envDownBtn')) $('#envDownBtn').onclick = () => this._baixar();
    if ($('#envPdfBtn')) $('#envPdfBtn').onclick = () => this._gerarPdfContrato();
    if ($('#envVerifyBtn')) $('#envVerifyBtn').onclick = () => this._verificar();

    const fileInput = $('#envFileIn');
    if (fileInput) {
      fileInput.onchange = async () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        const txt = await f.text();
        if ($('#envInText')) $('#envInText').value = txt;
        await this._verificar();
      };
    }

    // Suporte automático ao shell Electron (abertura por duplo clique em .envc)
    if (window.stkDesktop && typeof window.stkDesktop.getOpenedFile === 'function') {
      window.stkDesktop.getOpenedFile().then((arq) => {
        if (arq && arq.content && $('#envInText')) {
          $('#envInText').value = arq.content;
          if ($('#envCreate')) $('#envCreate').hidden = true;
          if ($('#envOpen')) $('#envOpen').hidden = false;
          this._verificar();
        }
      }).catch(() => {});
    }
  }

  async _selar() {
    try {
      const env = await this._useCase.SelarDocumento({
        titulo: $('#envTitle')?.value || '',
        conteudoMarkdown: $('#envMd')?.value || '',
        destinatarioEmail: $('#envEmail')?.value || '',
        destinatarioXPub: $('#envToX')?.value || '',
        guardianUrl: $('#envGrUrl')?.value || '',
        guardianKey: $('#envGrKey')?.value || ''
      });
      this._ultimoEnvelope = env;
      const json = JSON.stringify(env, null, 2);
      if ($('#envOutJson')) $('#envOutJson').value = json;
      if ($('#envOutBox')) $('#envOutBox').hidden = false;
      const msg = env.guardianSeal
        ? `Envelope .envc selado e carimbado (${env.guardianSeal.protocolId || 'Guardian OK'})`
        : 'Envelope .envc selado com Ed25519 (modo offline)';
      toast(msg);
    } catch (erro) {
      toast(erro.message || 'Erro ao selar envelope .envc', true);
    }
  }

  _baixar() {
    if (!this._ultimoEnvelope) return;
    const nome = ($('#envTitle')?.value || 'documento').trim().replace(/[^a-zA-Z0-9_-]+/g, '_') + '.envc';
    const blob = new Blob([JSON.stringify(this._ultimoEnvelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _gerarPdfContrato() {
    if (!this._ultimoEnvelope) return;
    const env = this._ultimoEnvelope;
    const titulo = ($('#envTitle')?.value || 'Documento Assinado').trim();
    const corpo = ($('#envMd')?.value || '').trim();
    const escHtml = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const selo = env.guardianSeal?.protocolId || 'Modo Offline (Assinatura Ed25519 Local)';
    const w = window.open('', '_blank', 'width=820,height=900');
    if (!w) return toast('Permita pop-ups para gerar o PDF do contrato.', true);
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escHtml(titulo)}</title><style>body{font:14px/1.6 system-ui,sans-serif;color:#111;max-width:720px;margin:32px auto;padding:0 20px}h1{font-size:22px;border-bottom:1px solid #ccc;padding-bottom:8px}pre.doc{white-space:pre-wrap;font-family:inherit;background:#f8faf9;padding:16px;border-radius:8px;border:1px solid #dce5e0}.proof{margin-top:24px;padding:14px;border:1px solid #168a5b;border-radius:8px;font:12px/1.5 monospace;background:#f2faf6;word-break:break-all}</style></head><body><h1>${escHtml(titulo)}</h1><pre class="doc">${escHtml(corpo)}</pre><div class="proof"><strong>PROVA CRIPTOGRÁFICA SYSTEKNA (.envc)</strong><br>Emissor (DID): ${escHtml(env.issuerDid)}<br>Data (UTC): ${escHtml(env.createdAt)}<br>SHA-256 Conteúdo: ${escHtml(env.contentSha256)}<br>Protocolo Guardian: ${escHtml(selo)}</div></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  async _verificar() {
    const out = $('#envVerifyOut');
    if (!out) return;
    out.hidden = false;
    out.textContent = 'Verificando assinatura Ed25519 e integridade SHA-256…';
    try {
      const res = await this._useCase.AbrirEVerificar($('#envInText')?.value || '');
      const linhas = [
        `STATUS: ASSINATURA ED25519 E INTEGRIDADE VÁLIDAS`,
        `Título: ${res.title}`,
        `Emissor (DID): ${res.issuerDid}`,
        `Data: ${res.createdAt}`,
        `SHA-256: ${res.contentSha256}`
      ];
      if (res.recipientPiiHash) linhas.push(`Destinatário (SHA-256 PII): ${res.recipientPiiHash}`);
      if (res.guardianSeal) linhas.push(`Selo Guardian: ${res.guardianSeal.protocolId || 'Presente'}`);
      linhas.push('', '--- CONTEÚDO MARKDOWN ---', res.content);
      out.textContent = linhas.join('\n');
    } catch (erro) {
      out.textContent = `ERRO DE VERIFICAÇÃO: ${erro.message}`;
    }
  }
}
