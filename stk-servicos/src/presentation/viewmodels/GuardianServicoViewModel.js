/* ================= stk-servicos :: Camada de Apresentação :: GuardianServicoViewModel ================= */

/**
 * Permite aos aplicativos/serviços Systekna carimbar hashes de crachás críticos
 * diretamente no Systekna VPS Guardian (POST /api/v1/guardian/seals).
 */
class GuardianServicoViewModel {
  VincularEventos() {
    const btnToggle = $('#sgKeyToggle');
    if (btnToggle) {
      btnToggle.onclick = () => {
        const input = $('#sgKey');
        const icOpen = $('#sgEyeOpen');
        const icOff = $('#sgEyeOff');
        if (!input) return;
        const revelar = input.type === 'password';
        input.type = revelar ? 'text' : 'password';
        if (icOpen) icOpen.hidden = revelar;
        if (icOff) icOff.hidden = !revelar;
      };
    }

    if ($('#sgSealBtn')) {
      $('#sgSealBtn').onclick = () => this._carimbarCracha();
    }
  }

  async _sha256Hex(texto) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async _carimbarCracha() {
    const out = $('#sgOut');
    if (!out) return;
    try {
      const url = ($('#sgUrl')?.value || '').trim();
      const apiKey = ($('#sgKey')?.value || '').trim();
      const token = ($('#sgToken')?.value || '').trim();
      if (!url) throw new Error('Informe a URL da API Guardian.');
      if (!token) throw new Error('Cole o JWT do crachá ou documento para carimbar o hash.');

      out.hidden = false;
      out.textContent = 'Carimbando hash no Systekna VPS Guardian…';

      const adapter = new GuardianNotaryAdapter({ baseUrl: url, apiKey });
      const hash = await this._sha256Hex(token);
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const selo = await adapter.SelarHash({
        envelopeSha256: hash,
        clientDid: (typeof ses !== 'undefined' && ses?.did) ? ses.did : 'did:key:zServico',
        nonce
      });

      out.textContent = JSON.stringify(selo, null, 2);
      toast(`Crachá carimbado: ${selo.protocolId || 'Guardian OK'}`);
    } catch (erro) {
      out.textContent = `Erro: ${erro.message}`;
      toast(erro.message || 'Falha ao carimbar no Guardian', true);
    }
  }
}
