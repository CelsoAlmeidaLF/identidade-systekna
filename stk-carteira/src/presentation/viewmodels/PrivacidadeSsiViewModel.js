/* ================= stk-carteira :: Camada de Apresentação :: PrivacidadeSsiViewModel ================= */

/**
 * Conecta a UI da stk-carteira ao SdJwtCodec (divulgação seletiva),
 * PairwiseDidCodec (DID por serviço + epoch isolado) e QrScannerAdapter (câmera).
 */
class PrivacidadeSsiViewModel {
  constructor() {
    this._epochs = {};
  }

  VincularEventos() {
    if ($('#pwDerivarBtn')) $('#pwDerivarBtn').onclick = () => this._derivarPairwise(false);
    if ($('#pwRotBtn')) $('#pwRotBtn').onclick = () => this._derivarPairwise(true);
    if ($('#sdGenBtn')) $('#sdGenBtn').onclick = () => this._gerarSdJwt();
    if ($('#qrScanBtn')) $('#qrScanBtn').onclick = () => this._escanearQr();
  }

  async _derivarPairwise(rotacionar = false) {
    const out = $('#pwOut');
    if (!out) return;
    try {
      if (!ses || !ses.seed) throw new Error('Desbloqueie a carteira para derivar DIDs pairwise.');
      const serviceId = $('#pwSrv')?.value || 'zion-agenda';
      if (rotacionar) {
        this._epochs = PairwiseDidCodec.RotacionarEpoch(this._epochs, serviceId);
      }
      const res = await PairwiseDidCodec.ResolverParaServico(ses.seed, serviceId, this._epochs);
      out.hidden = false;
      out.textContent = [
        `Serviço: ${res.nomeServico} (${res.serviceId})`,
        `Epoch: ${res.epoch}`,
        `DID Pairwise: ${res.did}`,
        `Catálogo Oficial: ${res.oficialCatalogo ? 'Sim' : 'Personalizado'}`
      ].join('\n');
      toast(rotacionar ? `Epoch rotacionado para ${res.epoch} (${res.serviceId})` : `DID pairwise derivado para ${res.nomeServico}`);
    } catch (erro) {
      toast(erro.message || 'Erro ao derivar DID pairwise', true);
    }
  }

  async _gerarSdJwt() {
    const out = $('#sdOut');
    if (!out) return;
    try {
      if (!ses || !ses.ed || !ses.did) throw new Error('Desbloqueie a carteira primeiro.');
      const atributos = {
        nome: $('#sdNome')?.value || 'Titular Systekna',
        papel: $('#sdPapel')?.value || 'Cliente',
        maior18: 'true'
      };
      const selecionados = Array.from(document.querySelectorAll('#sdChecks input:checked')).map((el) => el.value);
      if (selecionados.length === 0) throw new Error('Marque ao menos um campo para revelar.');

      const sd = await SdJwtCodec.CriarSdClaims(atributos);
      const jwt = await signJwt(
        { alg: 'EdDSA', typ: 'sd+jwt', kid: ses.did },
        { iss: ses.did, iat: Math.floor(Date.now() / 1000), _sd_alg: sd._sd_alg, _sd: sd._sd },
        ses.ed.privateKey
      );
      const compact = SdJwtCodec.MontarApresentacao(jwt, sd.disclosures, selecionados);
      out.hidden = false;
      out.value = compact;
      toast(`SD-JWT gerado revelando apenas: ${selecionados.join(', ')}`);
    } catch (erro) {
      toast(erro.message || 'Erro ao gerar SD-JWT', true);
    }
  }

  async _escanearQr() {
    const video = $('#qrVideo');
    if (!video) return;
    try {
      video.hidden = false;
      const valor = await QrScannerAdapter.EscanearUmaVez(video);
      video.hidden = true;
      if ($('#qrOut')) {
        $('#qrOut').hidden = false;
        $('#qrOut').textContent = `QR Lido: ${valor}`;
      }
      toast('QR Code lido com sucesso');
    } catch (erro) {
      video.hidden = true;
      toast(erro.message || 'Não foi possível ler o QR Code', true);
    }
  }
}
