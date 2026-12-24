/* ================= compartilhado :: Camada de Infraestrutura :: QrScannerAdapter ================= */

/**
 * Leitor de QR Code nativo via BarcodeDetector (offline, sem bibliotecas externas).
 * Faz fallback gracioso caso o navegador não suporte BarcodeDetector.
 */
class QrScannerAdapter {
  static Suportado() {
    return typeof window !== 'undefined' && 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
  }

  static async EscanearUmaVez(videoEl) {
    if (!QrScannerAdapter.Suportado()) {
      throw new Error('Leitor de QR nativo não suportado neste navegador. Use copiar/colar ou arquivo.');
    }
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
    videoEl.srcObject = stream;
    await videoEl.play();

    return new Promise((resolve, reject) => {
      let ativo = true;
      const parar = () => {
        ativo = false;
        stream.getTracks().forEach((t) => t.stop());
        videoEl.srcObject = null;
      };
      const tick = async () => {
        if (!ativo) return;
        try {
          const codigos = await detector.detect(videoEl);
          if (codigos && codigos.length > 0 && codigos[0].rawValue) {
            parar();
            return resolve(codigos[0].rawValue);
          }
        } catch (erro) {
          parar();
          return reject(erro);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
}
