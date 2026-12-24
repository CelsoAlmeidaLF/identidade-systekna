const { test, expect } = require('@playwright/test');
const { preparar, WORDS } = require('./helpers');

test.describe('Hardening de Verificação JWT (TASK-103)', () => {
  /** @type {import('@playwright/test').Page} */
  let page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await preparar(page, 'carteira-systekna.html', WORDS.carteira);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('Rejeição de token expirado além da margem de tolerância (exp)', async () => {
    const res = await page.evaluate(async () => {
      const agora = Math.floor(Date.now() / 1000);
      
      // Token expirado há 10 minutos
      const tokenExpirado = await signJWT('teste+jwt', {
        iss: ses.did,
        sub: 'sub-teste',
        iat: agora - 700,
        exp: agora - 600
      });

      try {
        await verifyJWT(tokenExpirado, 'teste+jwt');
        return { ok: false, error: null };
      } catch (err) {
        return { ok: true, error: err.message };
      }
    });

    expect(res.ok).toBe(true);
    expect(res.error).toMatch(/expirado/i);
  });

  test('Rejeição de token antes de se tornar válido além da tolerância (nbf)', async () => {
    const res = await page.evaluate(async () => {
      const agora = Math.floor(Date.now() / 1000);
      
      // Token com nbf daqui a 10 minutos
      const tokenFuturo = await signJWT('teste+jwt', {
        iss: ses.did,
        sub: 'sub-teste',
        iat: agora,
        nbf: agora + 600,
        exp: agora + 1200
      });

      try {
        await verifyJWT(tokenFuturo, 'teste+jwt');
        return { ok: false, error: null };
      } catch (err) {
        return { ok: true, error: err.message };
      }
    });

    expect(res.ok).toBe(true);
    expect(res.error).toMatch(/ainda não é válido|nbf/i);
  });

  test('Rejeição de audiência incompatível (aud)', async () => {
    const res = await page.evaluate(async () => {
      const agora = Math.floor(Date.now() / 1000);
      
      const tokenAudErrada = await signJWT('teste+jwt', {
        iss: ses.did,
        aud: 'did:key:zEsperadoIncorreto',
        iat: agora,
        exp: agora + 600
      });

      try {
        await verifyJWT(tokenAudErrada, 'teste+jwt', { aud: 'did:key:zAlvoCorreto' });
        return { ok: false, error: null };
      } catch (err) {
        return { ok: true, error: err.message };
      }
    });

    expect(res.ok).toBe(true);
    expect(res.error).toMatch(/audiência do token incompatível/i);
  });

  test('Rejeição imediata de assinatura forjada ou adulteração de payload', async () => {
    const res = await page.evaluate(async () => {
      const agora = Math.floor(Date.now() / 1000);
      const tokenValido = await signJWT('teste+jwt', {
        iss: ses.did,
        iat: agora,
        exp: agora + 600,
        papel: 'usuario'
      });

      // Forja o payload para virar "admin" sem re-assinar com a chave privada
      const partes = tokenValido.split('.');
      const payloadObj = JSON.parse(new TextDecoder().decode(b64u.dec(partes[1])));
      payloadObj.papel = 'admin_forjado';
      partes[1] = b64u.enc(new TextEncoder().encode(JSON.stringify(payloadObj)));
      const tokenAdulterado = partes.join('.');

      try {
        await verifyJWT(tokenAdulterado, 'teste+jwt');
        return { ok: false, error: null };
      } catch (err) {
        return { ok: true, error: err.message };
      }
    });

    expect(res.ok).toBe(true);
    expect(res.error).toMatch(/assinatura criptográfica do token inválida/i);
  });

  test('Aprovação de token íntegro dentro dos prazos e audiência correta', async () => {
    const res = await page.evaluate(async () => {
      const agora = Math.floor(Date.now() / 1000);
      const tokenValido = await signJWT('teste+jwt', {
        iss: ses.did,
        aud: 'did:key:zServicoPortaria',
        iat: agora - 10,
        nbf: agora - 10,
        exp: agora + 300
      });

      const verif = await verifyJWT(tokenValido, 'teste+jwt', { aud: 'did:key:zServicoPortaria' });
      return { ok: verif.ok, iss: verif.payload.iss };
    });

    expect(res.ok).toBe(true);
    expect(res.iss).toMatch(/^did:key:z/);
  });
});
