/* ================= stk-carteira :: Camada de Aplicação :: FileSignatureUseCase ================= */

/**
 * Assinatura e verificação criptográfica de arquivos binários arbitrários (PDF, PNG, DOCX, etc.)
 * via SHA-256 + JSON Canônico + Ed25519 (sem enviar o arquivo a nenhum servidor).
 */
class FileSignatureUseCase {
  async HashArquivo(arrayBuffer) {
    const buf = await crypto.subtle.digest('SHA-256', arrayBuffer);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async AssinarArquivo(file) {
    if (!ses || !ses.ed || !ses.did) throw new Error('Desbloqueie a carteira antes de assinar um arquivo.');
    if (!file) throw new Error('Selecione um arquivo para assinar.');
    const buffer = await file.arrayBuffer();
    const fileSha256 = await this.HashArquivo(buffer);
    const payload = {
      schema: 'stk.filesig.v1',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/octet-stream',
      fileSha256,
      issuerDid: ses.did,
      signedAt: new Date().toISOString()
    };
    const jwt = await signJWT('stk.filesig+jwt', payload, ses);
    return { ...payload, jwt };
  }

  async VerificarArquivo(file, reciboJson) {
    if (!file) throw new Error('Selecione o arquivo original para conferir.');
    const recibo = CanonicalJsonCodec.ParseEstrito(reciboJson);
    if (!recibo || !recibo.jwt) throw new Error('Recibo de assinatura inválido.');
    const verificado = await verifyJWT(recibo.jwt, 'stk.filesig+jwt');
    if (!verificado || !verificado.ok) throw new Error('Assinatura Ed25519 do arquivo inválida.');
    const hashAtual = await this.HashArquivo(await file.arrayBuffer());
    if (hashAtual !== verificado.payload?.fileSha256) {
      throw new Error('Arquivo adulterado: o hash SHA-256 não confere com a assinatura.');
    }
    return { valido: true, ...verificado.payload, verifiedDid: verificado.did };
  }
}
