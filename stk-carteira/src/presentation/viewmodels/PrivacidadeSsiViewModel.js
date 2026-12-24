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
    if ($('#kycGenBtn')) $('#kycGenBtn').onclick = () => this._gerarKycZk();
    if ($('#fsigBtn')) $('#fsigBtn').onclick = () => this._assinarArquivo();
    if ($('#fsigVerBtn')) $('#fsigVerBtn').onclick = () => this._verificarArquivo();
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

  async _gerarKycZk() {
    const out = $('#kycOut');
    if (!out) return;
    try {
      if (!ses || !ses.did) throw new Error('Desbloqueie a carteira primeiro.');
      const prova = await KycZkProofCodec.GerarProva({
        nome: $('#kycNome')?.value || '',
        cpf: $('#kycCpf')?.value || '',
        did: ses.did
      });
      if ($('#kycNome')) $('#kycNome').value = '';
      if ($('#kycCpf')) $('#kycCpf').value = '';
      out.hidden = false;
      out.textContent = CanonicalJsonCodec.Canonicalizar(prova);
      toast('Prova KYC Zero-Knowledge gerada (PII limpo da tela)');
    } catch (erro) {
      toast(erro.message || 'Erro ao gerar prova KYC ZK', true);
    }
  }

  async _assinarArquivo() {
    const out = $('#fsigOut');
    const input = $('#fsigFile');
    if (!out || !input) return;
    try {
      const f = input.files && input.files[0];
      const uc = new FileSignatureUseCase();
      const recibo = await uc.AssinarArquivo(f);
      out.hidden = false;
      out.textContent = JSON.stringify(recibo, null, 2);
      toast(`Arquivo ${recibo.fileName} assinado com Ed25519`);
    } catch (erro) {
      toast(erro.message || 'Erro ao assinar arquivo', true);
    }
  }

  async _verificarArquivo() {
    const out = $('#fsigOut');
    const input = $('#fsigFile');
    if (!out || !input) return;
    try {
      const f = input.files && input.files[0];
      const reciboJson = $('#fsigRecibo')?.value || '';
      const uc = new FileSignatureUseCase();
      const res = await uc.VerificarArquivo(f, reciboJson);
      out.hidden = false;
      out.textContent = `ASSINATURA VÁLIDA\nArquivo: ${res.fileName}\nEmissor: ${res.verifiedDid}\nSHA-256: ${res.fileSha256}\nData: ${res.signedAt}`;
      toast('Assinatura do arquivo confirmada');
    } catch (erro) {
      out.hidden = false;
      out.textContent = `INVÁLIDO: ${erro.message}`;
      toast(erro.message || 'Falha ao verificar arquivo', true);
    }
  }
}
