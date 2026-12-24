// @ts-check
// RN59: credencial, livro e log nunca levam CPF, RG, foto e afins. A trava fica em issue(), no emissor.
// DP-03 (03/10/2026): a credencial de identidade leva só o nome; kycValidado e outros campos são recusados.
const { test, expect } = require('@playwright/test');
const { ultimoPedidoPara, receberPedido, WORDS, preparar, aba, toast, fecharSheet, vigiarCsp, payloadDe } = require('../../compartilhado/tests/helpers');

test.describe.configure({ mode: 'serial' });

/** @type {import('@playwright/test').Page} */ let carteira;
/** @type {import('@playwright/test').Page} */ let emissor;
/** @type {string[]} */ const violacoesCsp = [];

const CPF_VALIDO = '529.982.247-25';

async function pedir(nome) {
  await carteira.click('#dockAdd');
  await carteira.click('#sheetBody [data-act="ask"]');
  await carteira.fill('#aqN', nome);
  await carteira.selectOption('#aqE', await emissor.evaluate(() => ses.did));
  await carteira.click('#aqGo');
  await expect(toast(carteira)).toHaveText(/^Pedido enviado/);
  const tok = await ultimoPedidoPara(emissor);
  return tok;
}

/** Pedido de credencial Personalizada: a carteira só pede identidade, então ele é assinado direto na página. */
async function pedirPersonalizada(nome) {
  return carteira.evaluate(async n => {
    const iat = now();
    return embrulhar(await signJWT('pedido+jwt', { iss: ses.did, sub: ses.did, aud: 'emissor', name: n, wanted: 'CustomCredential', note: '', x: ses.xMb, nonce: b64u.enc(rnd(16)), iat, exp: iat + 3600 }));
  }, nome);
}

async function conferirPedido(tok, tipo) {
  await receberPedido(emissor, tok);
  await expect(emissor.locator('#iForm')).toBeVisible();
  if (tipo) await emissor.selectOption('#iType', tipo);
}

/** Emite e devolve o payload. O resultado anterior fica no elemento escondido: espera o novo aparecer antes de ler. */
async function emitir() {
  await emissor.click('#iGo');
  await expect(emissor.locator('#iOut')).toBeVisible();
  await expect(emissor.locator('#iOk')).toContainText('Credencial emitida');
  return payloadDe(await emissor.inputValue('#iJwt'));
}

/** Quantas emissões e atos o emissor tem: uma emissão recusada não pode mexer em nenhum dos dois. */
const contagem = () => emissor.evaluate(() => ({ emitidas: st.issued.length, atos: st.book.length }));

test.beforeAll(async ({ browser }) => {
  carteira = await (await browser.newContext()).newPage();
  emissor = await (await browser.newContext()).newPage();
  vigiarCsp(carteira, violacoesCsp);
  vigiarCsp(emissor, violacoesCsp);
  await preparar(emissor, 'governanca-systekna.html', WORDS.emissor);
  await preparar(carteira, 'carteira-systekna.html', WORDS.carteira);
});

test.afterAll(async () => {
  await carteira?.context().close();
  await emissor?.context().close();
});

test('cpfOk confere os dígitos verificadores', async () => {
  const r = await emissor.evaluate(c => [cpfOk(c), cpfOk('52998224725'), cpfOk('529.982.247-26'), cpfOk('111.111.111-11'), cpfOk('1234')], CPF_VALIDO);
  expect(r).toEqual([true, true, false, false, false]);
});

test('piiProblem barra campos de dado pessoal pelo nome, palavra por palavra', async () => {
  const r = await emissor.evaluate(() => ['cpf', 'CPF', 'cpfTitular', 'numero_rg', 'nomeDaMae', 'Data de nascimento', 'endereço', 'foto']
    .map(k => !!piiProblem({ [k]: 'x' })));
  expect(r.every(Boolean)).toBe(true);
  // "rg" dentro de outra palavra não é RG.
  const livres = await emissor.evaluate(() => ['organizacao', 'cargo', 'empresa', 'nome', 'grupo', 'documento', 'sha256']
    .map(k => piiProblem({ [k]: 'x' })));
  expect(livres).toEqual([null, null, null, null, null, null, null]);
});

test('piiProblem acha CPF válido no valor, mas não em hash, chave ou número qualquer', async () => {
  const r = await emissor.evaluate(c => ({
    formatado: piiProblem({ campo: `meu CPF é ${c}` }),
    solto: piiProblem({ campo: '52998224725' }),
    noArquivo: piiProblem({ documento: `rg_${c}.pdf` }),
    invalido: piiProblem({ campo: '529.982.247-26' }),
    hash: piiProblem({ sha256: 'ab52998224725cd' + 'f'.repeat(49) }),
    chave: piiProblem({ chaveCifragem: 'z6LS52998224725abc' }),
    telefone: piiProblem({ campo: '(11) 98765-4321' }),
    numero: piiProblem({ tamanho: 52998224725 })
  }), CPF_VALIDO);
  expect(r.formatado).toContain('parece conter um CPF');
  expect(r.solto).toContain('parece conter um CPF');
  expect(r.noArquivo).toContain('parece conter um CPF');
  expect([r.invalido, r.hash, r.chave, r.telefone, r.numero]).toEqual([null, null, null, null, null]);
});

test('o pedido de identidade abre o cartão de aprovação e a credencial traz só o nome', async () => {
  await conferirPedido(await pedir('Maria Teste'));
  await expect(emissor.locator('#iIdNome')).toHaveText('Maria Teste');
  // Desde a 0.18 o perfil padrão é "Identidade" (era "Pessoal" na 0.17).
  await expect(emissor.locator('#iIdApelido')).toHaveText('Identidade');
  await expect(emissor.locator('#iClaims')).toBeHidden();
  await expect(emissor.locator('#iTypeF')).toBeHidden();
  await expect(emissor.locator('#iGo')).toHaveText('Aprovar identidade');
  const p = await emitir();
  expect(p.vc.credentialSubject).toEqual({ id: p.sub, nome: 'Maria Teste' });
});

test('a Identidade recusa qualquer outro campo, inclusive kycValidado, e nome vazio', async () => {
  const antes = await contagem();
  const did = await carteira.evaluate(() => ses.did);
  const erro = claims => emissor.evaluate(([d, c]) => ApresentadorPrincipalGovernanca.EmitirCredencial(d, 'IdentityCredential', c, 365, 'Maria', `n-${Math.random()}`).then(() => null, e => e.message), [did, claims]);
  expect(await erro({ nome: 'Maria', kycValidado: true })).toBe('A Identidade leva só nome. Tire o campo “kycValidado”.');
  expect(await erro({ nome: '  ' })).toBe('A Identidade precisa do nome do titular.');
  expect(await contagem()).toEqual(antes);
});

test('emissão com campo cpf é recusada e nada vai para o livro', async () => {
  // Desde a 1.1 receber o pedido já é ato no livro: a contagem vale a partir daí.
  await conferirPedido(await pedirPersonalizada('Maria Teste'));
  const antes = await contagem();
  await emissor.fill('#iClaims [data-ck]', 'cpf');
  await emissor.fill('#iClaims [data-cv]', CPF_VALIDO);
  await emissor.click('#iGo');
  await expect(toast(emissor)).toHaveText('O campo “cpf” é dado pessoal e não entra em credencial.');
  await expect(emissor.locator('#iOut')).toBeHidden();
  await expect(emissor.locator('#iForm')).toBeVisible();
  expect(await contagem()).toEqual(antes);
});

test('CPF escondido no valor de um campo comum também é recusado', async () => {
  const antes = await contagem();
  await emissor.fill('#iClaims [data-ck]', 'observacao');
  await emissor.fill('#iClaims [data-cv]', `titular ${CPF_VALIDO}`);
  await emissor.click('#iGo');
  await expect(toast(emissor)).toHaveText('O campo “observacao” parece conter um CPF, que não entra em credencial.');
  expect(await contagem()).toEqual(antes);

  // Corrigido o campo, a mesma tela emite normalmente.
  await emissor.fill('#iClaims [data-cv]', 'cliente desde 2024');
  await emissor.click('#iGo');
  await expect(emissor.locator('#iOk')).toContainText('Credencial emitida');
  expect((await contagem()).emitidas).toBe(antes.emitidas + 1);
});

test('nome do titular com CPF no pedido é recusado', async () => {
  await conferirPedido(await pedirPersonalizada(`Maria ${CPF_VALIDO}`));
  const antes = await contagem();
  await emissor.fill('#iClaims [data-cv]', 'x');
  await emissor.click('#iGo');
  await expect(toast(emissor)).toHaveText('O campo “titular” parece conter um CPF, que não entra em credencial.');
  expect(await contagem()).toEqual(antes);
});

test('nenhuma violação de CSP', () => {
  expect(violacoesCsp).toEqual([]);
});
