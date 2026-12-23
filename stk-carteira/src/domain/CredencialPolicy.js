/* ================= stk-carteira :: Camada de Domínio :: Política de Credenciais ================= */

/**
 * Política de Domínio (Strategy Pattern) responsável por calcular validade,
 * janela de alerta, estado de expiração e extração de título de credenciais verificáveis.
 */
class PoliticaCredencial {
  static ToleranciaRelogioSegundos = 60;

  static CalcularJanelaAlertaSegundos(credencial) {
    const duracaoTotal = credencial.exp - (credencial.iat || credencial.exp);
    const vintePorCento = 0.2 * duracaoTotal;
    const minimoSeteDias = 7 * 86400;
    const maximoTrintaDias = 30 * 86400;
    return Math.min(maximoTrintaDias, Math.max(minimoSeteDias, vintePorCento));
  }

  static AvaliarEstado(credencial, agoraEmSegundos) {
    const referenciaTempo = typeof agoraEmSegundos === 'number' ? agoraEmSegundos : now();

    if (!credencial.exp) {
      return { Codigo: 'ok', Rotulo: 'Sem validade' };
    }

    const segundosRestantes = credencial.exp - referenciaTempo;
    if (segundosRestantes <= 0) {
      return { Codigo: 'no', Rotulo: 'Vencida' };
    }

    if (segundosRestantes <= PoliticaCredencial.CalcularJanelaAlertaSegundos(credencial)) {
      const diasRestantes = Math.ceil(segundosRestantes / 86400);
      const rotuloDias = diasRestantes === 1 ? 'Vence amanhã' : `Vence em ${diasRestantes} dias`;
      return { Codigo: 'warn', Rotulo: rotuloDias };
    }

    return { Codigo: 'ok', Rotulo: `Até ${fmtDate(credencial.exp * 1000)}` };
  }

  static EstaUtilizavel(credencial, agoraEmSegundos) {
    const estado = PoliticaCredencial.AvaliarEstado(credencial, agoraEmSegundos);
    return estado.Codigo !== 'no';
  }

  static ExtrairTituloPrincipal(credencial) {
    const payload = decodeJWT(credencial.jwt).payload;
    const afirmacoes = vcClaims(payload);
    if (afirmacoes.length > 0) {
      return fmtVal(afirmacoes[0][1]);
    }
    return vcLabel(credencial.vtype);
  }

  static PedidoEstaAberto(pedido, agoraEmMilissegundos) {
    const referenciaTempo = typeof agoraEmMilissegundos === 'number' ? agoraEmMilissegundos : Date.now();
    return Boolean(pedido) && Boolean(pedido.nonce) && !pedido.recusa && (referenciaTempo - pedido.at < PEDIDO_VALE);
  }
}
