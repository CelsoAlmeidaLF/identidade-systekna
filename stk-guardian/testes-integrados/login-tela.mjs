// Uso: cd <pasta de trabalho vazia> && node --experimental-websocket (Node 20) <projeto>/testes-integrados/login-tela.mjs <projeto>
// Entrada em duas etapas, MFA, 12 palavras, PDF e recuperação em um Chrome isolado, a 1440 e 360 px.
// Requer a API compilada em Release, google-chrome, openssl, pdftotext, pdftoppm e STK_QR_PYTHON (python com zxing-cpp
// e pillow). Só dados descartáveis. Porta: STK_UI_PORT (18982).
import {spawn,spawnSync} from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
process.env.NODE_TLS_REJECT_UNAUTHORIZED='0'; process.removeAllListeners('warning'); process.on('warning',()=>{});
const G=process.cwd(),P=process.argv[2],BIN=P+'/stk-api-vps-guardian/src/Stk.Api.VpsGuardian/bin/Release/net10.0',sleep=ms=>new Promise(r=>setTimeout(r,ms)),J=JSON.stringify;
let pass=0,fail=0;const ok=(n,c,x='')=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n+(!c&&x!==''?' ['+x+']':''))};
const port=+(process.env.STK_UI_PORT||18982),B=`https://localhost:${port}`,kp=crypto.randomBytes(24).toString('hex');
for(const d of['data','ponto','telas','downloads'])fs.mkdirSync(G+'/'+d,{recursive:true});
const env={...process.env,STK_GUARDIAN_KEY_PASSWORD:kp,STK_GUARDIAN_DATA_KEY:crypto.randomBytes(32).toString('base64'),Guardian__DataDir:G+'/data',Guardian__CheckpointDir:G+'/ponto',Guardian__KeyPath:G+'/data/key.pem',Guardian__Limits__LoginFailures:'60',ASPNETCORE_ENVIRONMENT:'Production',ASPNETCORE_URLS:B,ASPNETCORE_Kestrel__Certificates__Default__Path:G+'/tls.crt',ASPNETCORE_Kestrel__Certificates__Default__KeyPath:G+'/tls.k'};
spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',G+'/tls.k','-out',G+'/tls.crt']);
const k=crypto.generateKeyPairSync('ec',{namedCurve:'P-256',privateKeyEncoding:{type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase:kp},publicKeyEncoding:{type:'spki',format:'pem'}});fs.writeFileSync(env.Guardian__KeyPath,k.privateKey,{mode:0o600});
const cli=(args,input)=>{const r=spawnSync('dotnet',['Stk.Api.VpsGuardian.dll',...args],{cwd:BIN,env,input,encoding:'utf8'});return{c:r.status,o:r.stdout+r.stderr}};
const run=(cmd,args)=>{const r=spawnSync(cmd,args,{encoding:'utf8'});if(r.status!==0)throw Error(cmd+': '+r.stderr);return r.stdout};
const lerQr=f=>run(process.env.STK_QR_PYTHON,['-I',P+'/testes-integrados/ler-qr.py',f]);
// TOTP: nunca repete um passo e nunca passa da janela aceita.
const last=new Map();const totp=async sec=>{let s;while((s=Math.max(Math.floor(Date.now()/30000),(last.get(sec)||0)+1))>Math.floor(Date.now()/30000)+1)await sleep(500);last.set(sec,s);let b='';for(const c of sec)b+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0');const key=Buffer.from(b.match(/.{8}/g).map(x=>parseInt(x,2)));const m=Buffer.alloc(8);m.writeBigUInt64BE(BigInt(s));const d=crypto.createHmac('sha1',key).update(m).digest(),o=d[19]&15;return String((d.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,'0')};
const errado=async sec=>{const c=await totp(sec);last.set(sec,last.get(sec)-1);return c==='000000'?'111111':'000000'};

if(cli(['iniciar-livro']).c!==0)throw Error('iniciar-livro');
const srv=spawn('dotnet',['Stk.Api.VpsGuardian.dll','--urls',B],{cwd:BIN,env,stdio:['ignore',fs.openSync(G+'/api.log','a'),fs.openSync(G+'/api.log','a')]});
for(let i=0;;i++){try{await fetch(B+'/health/live',{signal:AbortSignal.timeout(2000)});break}catch{if(i>80||srv.exitCode!==null)throw Error('API não subiu');await sleep(250)}}
const prof=fs.mkdtempSync(G+'/prof-'),ch=spawn('google-chrome',['--headless=new','--remote-debugging-port=0','--user-data-dir='+prof,'--no-first-run','--ignore-certificate-errors','--hide-scrollbars','about:blank'],{stdio:'ignore'});
const pf=prof+'/DevToolsActivePort';for(let i=0;i<100&&!fs.existsSync(pf);i++)await sleep(100);await sleep(300);const dp=fs.readFileSync(pf,'utf8').split('\n')[0];
const t=(await(await fetch(`http://127.0.0.1:${dp}/json/list`)).json()).find(x=>x.type==='page');const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let id=0;const pend=new Map(),prob=[],urls=[];ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pend.get(m.id)(m.result??m.error);pend.delete(m.id)}else if(m.method==='Runtime.exceptionThrown')prob.push(m.params.exceptionDetails.exception?.description);else if(m.method==='Audits.issueAdded'&&/ContentSecurity/.test(m.params.issue.code))prob.push(J(m.params.issue.details));else if(m.method==='Network.requestWillBeSent')urls.push(m.params.request.url);else if(m.method==='Page.javascriptDialogOpening')cdp('Page.handleJavaScriptDialog',{accept:true})};
const cdp=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(J({id:i,method,params}))});for(const d of['Page','Runtime','Network','Audits'])await cdp(d+'.enable');
await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:G+'/downloads'});
const js=async x=>{const r=await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(x+' '+r.exceptionDetails.exception?.description);return r.result.value};
const until=async(x,ms=10000)=>{const s=Date.now();while(Date.now()-s<ms){if(await js(x))return true;await sleep(100)}return false};
const need=async(n,x)=>{const r=await until(x);ok(n,r,r?'':await js(`[document.querySelector('#login-msg').textContent,document.querySelector('#words-msg').textContent,document.querySelector('#h-login').textContent].join('|')`));if(!r)throw Error('parou em: '+n)};
const click=s=>js(`document.querySelector(${J(s)}).click()`),set=(s,v)=>js(`document.querySelector(${J(s)}).value=${J(v)}`),sub=s=>js(`document.querySelector(${J(s)}).requestSubmit()`),text=s=>js(`document.querySelector(${J(s)}).textContent`);
const visible=s=>`(()=>{const e=document.querySelector(${J(s)});return !!e&&!e.closest('[hidden]')&&(!e.closest('dialog')||e.closest('dialog').open)})()`;
const msg=(s,v)=>`document.querySelector(${J(s)}).textContent.includes(${J(v)})`;
let W=1440;
const size=async(w,h=900)=>{W=w;await cdp('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:w<600})};
const shot=async name=>{await sleep(250);const over=await js(`(()=>{const d=document.querySelector('dialog[open]');return Math.max(document.documentElement.scrollWidth-innerWidth,d?d.scrollWidth-d.clientWidth:0)})()`);ok(`${name}-${W}: cabe na largura`,over<=0,over+' px');const f=`${G}/telas/${name}-${W}.png`;fs.writeFileSync(f,Buffer.from((await cdp('Page.captureScreenshot',{captureBeyondViewport:!await js(`!!document.querySelector('dialog[open]')`)})).data,'base64'));return f};
const wordsNow=()=>js(`[...document.querySelectorAll('#words-list li')].map(l=>l.textContent).join(' ')`);
const confirmWords=async(phrase,tag)=>{const w=phrase.split(' ');for(let i=0;i<3;i++){const n=+(await text('#check-label-'+i)).match(/\d+/)[0];await set('#check-'+i,i===0&&tag?'errada':w[n-1])}
  if(tag){await sub('#words-show');await need(tag+': palavra errada não passa',msg('#words-msg','não confere'));const n=+(await text('#check-label-0')).match(/\d+/)[0];await set('#check-0',w[n-1])}
  await sub('#words-show');await need('palavras confirmadas',`!document.querySelector('#words').open`)};
const readEnroll=async(name,user)=>{const f=await shot(name);const uri=lerQr(f),sec=(await text('#enroll-key')).replace(/\s/g,'');ok(`${name}-${W}: QR da tela decodificado confere com a chave`,uri===`otpauth://totp/STK%20Guardian:${user}?secret=${sec}&issuer=STK%20Guardian`,uri.replace(sec,'<chave>'));return uri.match(/secret=([A-Z2-7]+)/)[1]};
const checkPdf=async(user,phrase)=>{for(const f of fs.readdirSync(G+'/downloads'))fs.rmSync(G+'/downloads/'+f);await click('#words-pdf');let f;for(let i=0;i<60&&!(f=fs.readdirSync(G+'/downloads').find(x=>x.endsWith('.pdf')));i++)await sleep(100);ok('PDF baixado',!!f);const name=f;f=G+'/downloads/'+f;
  ok('nome do arquivo sem as palavras',new RegExp(`^guardian-recuperacao-${user}-\\d{4}-\\d\\d-\\d\\d\\.pdf$`).test(name),name);
  const t=run('pdftotext',['-layout',f,'-']),w=phrase.split(' ');ok('PDF: as 12 palavras numeradas',w.every((x,i)=>new RegExp(`(^|\\s)${i+1}\\. ${x}(\\s|$)`,'m').test(t)));
  ok('PDF: SHA-256 das palavras',t.includes(crypto.createHash('sha256').update(phrase,'utf8').digest('hex')));
  ok('PDF: acentos e avisos',['Folha de recuperação','Usuário: '+user,'Atenção','minúsculas','apague o arquivo','autenticador','não abrem'].every(x=>t.includes(x)),t);
  run('pdftoppm',['-r','150','-png','-singlefile',f,G+'/telas/pdf-'+user]);ok('PDF: QR decodificado é a frase',lerQr(G+'/telas/pdf-'+user+'.png')===phrase);
  fs.copyFileSync(f,`${G}/telas/folha-${user}.pdf`);fs.rmSync(f)};
const login=async(user,pw)=>{await set('#username',user);await set('#password',pw);await sub('#login-form')};
const logout=async()=>{await click('#logout');await need('saiu',visible('#login-form'))};

const PW='senha-de-teste-da-tela',PW2='senha-nova-de-teste-da-tela',secrets=[PW,PW2];
async function flow(user,width,height){
  await size(width,height);let r=cli(['criar-operador',user],PW+'\n');ok('criar-operador só com senha',r.c===0&&!r.o.includes('otpauth'),r.o);
  await cdp('Page.navigate',{url:B+'/'});await need('tela de entrada: só usuário e senha',`${visible('#login-form')}&&document.querySelectorAll('#login-form input').length===2`);await shot('01-senha');
  await click('#login-form [data-eye]');ok('olho mostra a senha',await js(`document.querySelector('#password').type==='text'`));await click('#login-form [data-eye]');
  await login(user,'senha-errada-errada');await need('senha errada',msg('#login-msg','Usuário ou senha não conferem'));
  await login(user,PW);await need('sem MFA: pede cadastro',visible('#enroll-form'));
  let sec=await readEnroll('02-cadastro-mfa',user);secrets.push(sec);
  ok('foco no campo do código',await js(`document.activeElement.id==='enroll-code'`));
  await set('#enroll-code',await errado(sec));await sub('#enroll-form');await need('código errado no cadastro',msg('#login-msg','não confere'));
  await set('#enroll-code',await totp(sec));await sub('#enroll-form');await need('12 palavras mostradas',visible('#words-show'));
  const w1=await wordsNow();secrets.push(w1);ok('12 palavras',w1.split(' ').length===12);await shot('03-palavras');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await sleep(300);ok('Esc não fecha as palavras',await js(`document.querySelector('#words').open`));
  await checkPdf(user,w1);await confirmWords(w1,'confirmação');
  await need('painel aberto, sem aviso de palavras',`!document.querySelector('#app').hidden&&document.querySelector('#words-banner').hidden&&!document.querySelector('#words-card').hidden`);await shot('04-painel');
  ok('nada das palavras no DOM',await js(`!document.querySelector('#words-list').children.length&&!document.querySelector('#check-0').value`));
  await logout();
  // Segunda etapa, Voltar e "Perdi o celular".
  await login(user,PW);await need('com MFA: pede só o código',visible('#mfa-form'));await shot('05-codigo');
  await click('#mfa-form [data-back]');await need('Voltar da etapa do código',visible('#login-form'));
  ok('senha apagada ao voltar',await js(`document.querySelector('#password').value===''`));
  await login(user,PW);await need('etapa do código de novo',visible('#mfa-form'));await click('#lost');await need('perdi o celular',visible('#lost-form'));await shot('06-perdi-celular');
  await set('#lost-words','zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong');await sub('#lost-form');await need('palavras erradas recusadas',msg('#login-msg','não conferem'));
  await set('#lost-words',w1);await sub('#lost-form');await need('palavras certas: cadastro novo',visible('#enroll-form'));
  const old=sec;sec=await readEnroll('07-mfa-novo',user);secrets.push(sec);ok('chave nova',sec!==old);
  await set('#enroll-code',await totp(sec));await sub('#enroll-form');await need('palavras novas',visible('#words-show'));
  const w2=await wordsNow();secrets.push(w2);ok('palavras diferentes das antigas',w2!==w1);await confirmWords(w2);await logout();
  // Esqueci a senha.
  await set('#username',user);await click('#forgot');await need('esqueci a senha',visible('#recover-form'));await shot('08-esqueci-senha');
  ok('usuário preenchido',await js(`document.querySelector('#rec-username').value===${J(user)}`));
  const fill=async(words,p2)=>{await set('#rec-words',words);await set('#rec-code',await totp(sec));await set('#rec-password',PW2);await set('#rec-repeat',p2);await sub('#recover-form')};
  await set('#rec-words',w2);await set('#rec-code','123456');await set('#rec-password',PW2);await set('#rec-repeat',PW2+'x');await sub('#recover-form');await need('senhas diferentes',msg('#login-msg','não são iguais'));
  await fill(w1,PW2);await need('palavras antigas não valem',msg('#login-msg','não conferem'));
  await fill(w2,PW2);await need('senha trocada e palavras novas',visible('#words-show'));
  const w3=await wordsNow();secrets.push(w3);await confirmWords(w3);await logout();
  await login(user,PW);await need('senha antiga recusada',msg('#login-msg','não conferem'));
  await login(user,PW2);await need('senha nova aceita',visible('#mfa-form'));await set('#totp',await totp(sec));await sub('#mfa-form');await need('entrou',`!document.querySelector('#app').hidden`);
  // Gerar outras pelo painel.
  await click('#words-card [data-new-words]');await need('pede código para gerar',visible('#words-ask'));await shot('09-gerar-codigo');
  await set('#words-code',await errado(sec));await sub('#words-ask');await need('código errado não encerra a sessão',`${msg('#words-msg','não confere')}&&!document.querySelector('#app').hidden`);
  await set('#words-code',await totp(sec));await sub('#words-ask');await need('palavras pelo painel',visible('#words-show'));
  await click('#words-discard');await need('descartar fecha',`!document.querySelector('#words').open`);
  return sec;
}
// Conta com MFA e sem palavras (como as anteriores à 2.3.0): aviso no painel.
async function banner(user,width){
  await size(width,width<600?780:900);cli(['criar-operador',user],PW+'\n');
  await cdp('Page.navigate',{url:B+'/'});await need('entrada',visible('#login-form'));await login(user,PW);await need('cadastro',visible('#enroll-form'));
  const sec=(await text('#enroll-key')).replace(/\s/g,'');secrets.push(sec);await set('#enroll-code',await totp(sec));await sub('#enroll-form');await need('palavras',visible('#words-show'));
  await cdp('Page.reload');await need('recarregou sem confirmar: aviso no painel',visible('#words-banner'));await shot('10-aviso-sem-palavras');
  await click('#words-banner [data-new-words]');await need('pede código',visible('#words-ask'));await set('#words-code',await totp(sec));await sub('#words-ask');await need('palavras',visible('#words-show'));
  const w=await wordsNow();secrets.push(w);await confirmWords(w);await need('aviso some',`document.querySelector('#words-banner').hidden`);await logout();
}
try{
  await flow('teste.largo',1440,900);
  await cdp('Network.clearBrowserCookies');await flow('teste.estreito',360,780);
  await cdp('Network.clearBrowserCookies');await banner('antigo.largo',1440);await banner('antigo.estreito',360);
  const store=await js(`JSON.stringify([{...localStorage},{...sessionStorage},document.cookie])`);ok('navegador não guarda segredos',!secrets.some(s=>store.includes(s)),store);
  ok('segredos fora das URLs',!urls.some(u=>secrets.some(s=>decodeURIComponent(u).includes(s))));
  const all=['api.log','data/audit.jsonl','data/operators.json'].map(f=>fs.readFileSync(G+'/'+f,'utf8')).join('');ok('segredos e palavras fora de log, auditoria e cadastro',![kp,...secrets].some(s=>all.includes(s)));
  ok('sem pedido para fora do próprio serviço',urls.every(u=>u.startsWith(B)||u.startsWith('blob:')||u.startsWith('data:')||u==='about:blank'),urls.find(u=>!u.startsWith(B)));
  ok('sem erro de JS nem de CSP',prob.length===0,prob.slice(0,2).join('|'));
}catch(e){fail++;console.log('ERRO',e.stack)}finally{console.log(`TOTAL ${pass} passaram, ${fail} falharam`);ws.close();ch.kill();srv.kill();setTimeout(()=>process.exit(fail?1:0),800)}
