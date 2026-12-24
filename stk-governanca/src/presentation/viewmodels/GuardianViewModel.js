/* ================= stk-governanca :: Camada de Apresentação :: GuardianViewModel ================= */

/**
 * ViewModel da aba Cartório (Systekna VPS Guardian) dentro da Governança.
 */
class GuardianViewModel {
  constructor(container) {
    this._useCase = container.ConsultarGuardian;
    this._cfg = { baseUrl: '', apiKey: '' };
  }

  VincularEventos() {
    const btnToggle = $('#grKeyToggle');
    if (btnToggle) {
      btnToggle.onclick = () => this._alternarVisibilidadeChave();
    }

    const btnSalvar = $('#grSave');
    if (btnSalvar) {
      btnSalvar.onclick = () => this._salvarConfiguracao();
    }

    const btnSync = $('#grSync');
    if (btnSync) {
      btnSync.onclick = () => this.AtualizarPainel();
    }

    const btnBuscar = $('#grSealGo');
    if (btnBuscar) {
      btnBuscar.onclick = () => this._consultarSelo();
    }

    const navBtn = document.querySelector('nav.dock button[data-v="vCartorio"]');
    if (navBtn) {
      navBtn.addEventListener('click', () => this._carregarAoAbrir());
    }
  }

  _alternarVisibilidadeChave() {
    const input = $('#grKey');
    const icOpen = $('#grEyeOpen');
    const icOff = $('#grEyeOff');
    if (!input) return;
    const revelar = input.type === 'password';
    input.type = revelar ? 'text' : 'password';
    if (icOpen) icOpen.hidden = revelar;
    if (icOff) icOff.hidden = !revelar;
  }

  async _carregarAoAbrir() {
    this._cfg = await this._useCase.CarregarConfig();
    const urlEl = $('#grUrl');
    const keyEl = $('#grKey');
    if (urlEl) urlEl.value = this._cfg.baseUrl;
    if (keyEl) keyEl.value = this._cfg.apiKey;
    if (this._cfg.baseUrl) {
      await this.AtualizarPainel();
    } else {
      this._renderizarOffline();
    }
  }

  async _salvarConfiguracao() {
    try {
      this._cfg = await this._useCase.SalvarConfig({
        baseUrl: $('#grUrl')?.value || '',
        apiKey: $('#grKey')?.value || ''
      });
      toast(this._cfg.baseUrl ? 'Configuração do Cartório salva no cofre' : 'Cartório desativado (modo offline)');
      if (this._cfg.baseUrl) {
        await this.AtualizarPainel();
      } else {
        this._renderizarOffline();
      }
    } catch (erro) {
      toast(erro.message || 'Erro ao salvar configuração', true);
    }
  }

  _renderizarOffline() {
    const st = $('#grStatus');
    const meta = $('#grMeta');
    const led = $('#grLedger');
    if (st) st.textContent = 'Modo Offline — configure a URL da VPS Guardian abaixo para auditar o cartório.';
    if (meta) meta.hidden = true;
    if (led) led.hidden = true;
  }

  async AtualizarPainel() {
    const st = $('#grStatus');
    if (st) st.textContent = 'Consultando Systekna VPS Guardian…';
    try {
      const res = await this._useCase.ConsultarEstado(this._cfg);
      if (!res.ativo) return this._renderizarOffline();

      const m = res.metadados || {};
      if (st) st.textContent = `Conectado · ${m.serviceId || m.service || 'stk-api-vps-guardian'}`;
      if ($('#grDid')) $('#grDid').textContent = m.guardianDid || '—';
      if ($('#grAlg')) $('#grAlg').textContent = m.algorithm || 'ECDSA-P256-SHA256';
      if ($('#grMeta')) $('#grMeta').hidden = false;

      if (res.ledger && $('#grLedger')) {
        $('#grLedger').hidden = false;
        $('#grHeight').textContent = String(res.ledger.index ?? res.ledger.height ?? '—');
        $('#grHead').textContent = res.ledger.entryHash || res.ledger.headHash || '—';
        $('#grLastProto').textContent = res.ledger.protocolId || '—';
      }
    } catch (erro) {
      if (st) st.textContent = `Erro: ${erro.message}`;
      toast(erro.message || 'Falha ao consultar Guardian', true);
    }
  }

  async _consultarSelo() {
    const out = $('#grSealOut');
    if (!out) return;
    out.textContent = 'Consultando protocolo…';
    out.hidden = false;
    try {
      const selo = await this._useCase.ConsultarSelo(this._cfg, $('#grSealId')?.value || '');
      out.textContent = JSON.stringify(selo, null, 2);
    } catch (erro) {
      out.textContent = `Erro: ${erro.message}`;
    }
  }
}
