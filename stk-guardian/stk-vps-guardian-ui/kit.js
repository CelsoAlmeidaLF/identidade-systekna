'use strict';
/* QR Code e folha de recuperação em PDF, feitos só no navegador. Nada daqui é enviado nem guardado. */
window.GuardianKit = (function () {
  function modules(text) {
    var qr = window.qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    return qr;
  }

  /* Desenha preto sobre branco, com a margem de 4 módulos, em um canvas. */
  function drawQr(canvas, text) {
    var qr = modules(text), count = qr.getModuleCount(), scale = 6, side = (count + 8) * scale;
    canvas.width = side; canvas.height = side;
    var g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, side, side);
    g.fillStyle = '#000';
    for (var r = 0; r < count; r++)
      for (var c = 0; c < count; c++)
        if (qr.isDark(r, c)) g.fillRect((c + 4) * scale, (r + 4) * scale, scale, scale);
  }

  async function sha256(text) {
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  /* Texto de PDF com WinAnsiEncoding: os acentos do português têm o mesmo código do Latin-1. */
  function pdfText(value) {
    return String(value).replace(/\s/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '?').replace(/[\\()]/g, '\\$&');
  }

  /* A4 em pontos (595 x 842). */
  function pageContent(user, date, words, hash) {
    var out = [];
    function line(x, y, size, font, text) {
      out.push('BT /' + font + ' ' + size + ' Tf ' + x + ' ' + y + ' Td (' + pdfText(text) + ') Tj ET');
    }
    line(56, 786, 18, 'B', 'VPS Guardian - Folha de recuperação');
    line(56, 762, 11, 'R', 'Usuário: ' + user);
    line(56, 746, 11, 'R', 'Gerada em: ' + date);
    line(56, 714, 13, 'B', 'As 12 palavras, na ordem');
    words.forEach(function (word, i) {
      var column = Math.floor(i / 6), row = i % 6;
      line(66 + column * 220, 690 - row * 22, 14, 'M', String(i + 1).padStart(2, ' ') + '. ' + word);
    });
    line(56, 540, 13, 'B', 'Hash SHA-256 das 12 palavras');
    line(56, 522, 9, 'R', 'Calculada com as palavras em minúsculas, separadas por um espaço, em UTF-8.');
    line(56, 506, 9, 'M', hash);
    line(56, 474, 13, 'B', 'QR Code das 12 palavras');

    var qr = modules(words.join(' ')), count = qr.getModuleCount();
    var unit = Math.floor(230 / (count + 8) * 100) / 100, x = 56, top = 460;
    out.push('0 g');
    for (var r = 0; r < count; r++)
      for (var c = 0; c < count; c++)
        if (qr.isDark(r, c))
          out.push((x + (c + 4) * unit).toFixed(2) + ' ' + (top - (r + 5) * unit).toFixed(2) + ' ' +
            unit + ' ' + unit + ' re');
    out.push('f');

    line(56, 196, 12, 'B', 'Atenção');
    [
      'Quem tiver esta folha, ou fotografar o QR Code, fica com as 12 palavras.',
      'Imprima, guarde em local seguro e apague o arquivo do computador e da pasta de downloads.',
      'As palavras sozinhas não abrem a conta: também é preciso a senha ou o código do autenticador.',
      'Se gerar palavras novas, ou usar estas para recuperar o acesso, esta folha deixa de valer.'
    ].forEach(function (text, i) { line(56, 176 - i * 16, 10, 'R', text); });
    return out.join('\n');
  }

  function buildPdf(content) {
    function font(name) {
      return '<< /Type /Font /Subtype /Type1 /BaseFont /' + name + ' /Encoding /WinAnsiEncoding >>';
    }
    var objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font ' +
        '<< /R 5 0 R /B 6 0 R /M 7 0 R >> >> >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
      font('Helvetica'), font('Helvetica-Bold'), font('Courier')
    ];
    var pdf = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    var offsets = objects.map(function (object, i) {
      var at = pdf.length;
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
      return at;
    });
    var xref = pdf.length;
    pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
      offsets.map(function (o) { return String(o).padStart(10, '0') + ' 00000 n \n'; }).join('') +
      'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    /* Todos os caracteres ficam abaixo de 256: um byte cada, então as posições do xref conferem. */
    var bytes = new Uint8Array(pdf.length);
    for (var i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i);
    return bytes;
  }

  async function downloadSheet(user, words) {
    var now = new Date();
    var hash = await sha256(words.join(' '));
    var blob = new Blob([buildPdf(pageContent(user, now.toLocaleString('pt-BR'), words, hash))],
      { type: 'application/pdf' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'guardian-recuperacao-' + user + '-' + now.toISOString().slice(0, 10) + '.pdf';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  return { drawQr: drawQr, downloadSheet: downloadSheet };
})();
