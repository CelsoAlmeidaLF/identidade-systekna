// Uso: cd <pasta de trabalho vazia> && node --experimental-websocket (Node 20) <projeto>/testes-integrados/e2e.mjs <projeto>
// Requer a API compilada em Release, google-chrome, openssl e <pasta de trabalho>/venv com o verificador.
// Modo MySQL: STK_E2E_MYSQL_PORT e STK_E2E_MYSQL_PASSWORD (usuário test_admin, ver mysql-local.sh) e MYSQL (cliente).
import {spawn,spawnSync} from 'node:child_process'; import fs from 'node:fs'; import crypto from 'node:crypto';
process.env.NODE_TLS_REJECT_UNAUTHORIZED='0'; process.removeAllListeners('warning'); process.on('warning',()=>{});
const G=process.cwd(),P=process.argv[2],BIN=P+'/stk-api-vps-guardian/src/Stk.Api.VpsGuardian/bin/Release/net10.0',sleep=ms=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;const ok=(n,c,x='')=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n+(x!==''?' ['+x+']':''))};
const V1=P+'/stk-api-vps-guardian/src/Stk.Api.VpsGuardian/App_Data/guardian-ledger.jsonl',h=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'),v1h=h(V1);
const kp=crypto.randomBytes(24).toString('hex'),port=15443,B=`https://localhost:${port}`,A=B+'/api/v2';
const env={...process.env,STK_GUARDIAN_KEY_PASSWORD:kp,STK_GUARDIAN_DATA_KEY:crypto.randomBytes(32).toString('base64'),Guardian__DataDir:G+'/data',Guardian__CheckpointDir:G+'/ponto',Guardian__KeyPath:G+'/data/guardian-p256-private.pem',Guardian__V1LedgerPath:V1,ASPNETCORE_ENVIRONMENT:'Production',ASPNETCORE_URLS:B,ASPNETCORE_Kestrel__Certificates__Default__Path:G+'/tls.crt',ASPNETCORE_Kestrel__Certificates__Default__KeyPath:G+'/tls.k'};
for(const d of['data','ponto','shots'])fs.mkdirSync(G+'/'+d,{recursive:true});
if(!fs.existsSync(G+'/tls.crt'))spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',G+'/tls.k','-out',G+'/tls.crt'],{stdio:'ignore'});
const MY=process.env.STK_E2E_MYSQL_PORT,DB='e2e_'+crypto.randomBytes(6).toString('hex'),pw={app:crypto.randomBytes(16).toString('hex'),mig:crypto.randomBytes(16).toString('hex'),bk:crypto.randomBytes(16).toString('hex')};
const sql=(text,db)=>{const r=spawnSync(process.env.MYSQL||'mysql',['--no-defaults','-h','127.0.0.1','-P',MY,'-u','test_admin','-N','-B',...(db?[db]:[])],{env:{...process.env,MYSQL_PWD:process.env.STK_E2E_MYSQL_PASSWORD},input:text,encoding:'utf8'});if(r.status!==0)throw Error('mysql: '+r.stderr);return r.stdout};
const template=f=>fs.readFileSync(P+'/implantacao/mysql/'+f,'utf8').replaceAll('__BANCO_GRANT__',DB.replaceAll('_','\\_')).replaceAll('__BANCO__',DB).replaceAll('__ORIGEM_COPIA__','127.0.0.1').replaceAll('__ORIGEM__','127.0.0.1').replaceAll('__APP__',DB+'_a').replaceAll('__MIG__',DB+'_m').replaceAll('__COPIA__',DB+'_c').replace('__SENHA_APP__',pw.app).replace('__SENHA_MIG__',pw.mig).replace('__SENHA_COPIA__',pw.bk);
if(MY){Object.assign(env,{Guardian__Storage:'mysql',Guardian__MySql__Port:MY,Guardian__MySql__Database:DB,Guardian__MySql__User:DB+'_a',Guardian__MySql__MigrationUser:DB+'_m',STK_GUARDIAN_DB_PASSWORD:pw.app,STK_GUARDIAN_DB_MIGRATION_PASSWORD:pw.mig});
process.on('exit',()=>{try{sql(`DROP DATABASE IF EXISTS ${DB};DROP USER IF EXISTS '${DB}_a'@'127.0.0.1','${DB}_m'@'127.0.0.1','${DB}_c'@'127.0.0.1';`)}catch(e){console.log(e.message)}})}
const k=crypto.generateKeyPairSync('ec',{namedCurve:'P-256',privateKeyEncoding:{type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase:kp},publicKeyEncoding:{type:'spki',format:'pem'}});fs.writeFileSync(env.Guardian__KeyPath,k.privateKey,{mode:0o600});
const cli=(args,input)=>{const r=spawnSync('dotnet',['Stk.Api.VpsGuardian.dll',...args],{cwd:BIN,env,input,encoding:'utf8'});return{c:r.status,o:r.stdout+r.stderr}};
if(MY){sql(template('01-banco-e-usuarios.sql'));const m=cli(['migrar']);if(m.c!==0)throw Error(m.o);sql(template('02-permissoes.sql'))}
console.log('armazenamento: '+(MY?'mysql':'arquivo'));
let r=cli(['iniciar-livro']);ok('iniciar-livro',r.c===0,r.c);const kid=(r.o.match(/p256-[0-9a-f]{64}/)||[])[0];
const PW='senha-de-teste-integrado';r=cli(['criar-operador','teste'],PW+'\n'+PW+'\n');ok('criar-operador só com senha',r.c===0&&!r.o.includes('otpauth'),r.c);let sec='',frase='';
let lastStep=0;const totp=async()=>{let s;while((s=Math.max(Math.floor(Date.now()/30000),lastStep+1))>Math.floor(Date.now()/30000)+1)await sleep(500);lastStep=s;let b='';for(const c of sec)b+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0');const key=Buffer.from(b.match(/.{8}/g).map(x=>parseInt(x,2)));const m=Buffer.alloc(8);m.writeBigUInt64BE(BigInt(s));const d=crypto.createHmac('sha1',key).update(m).digest(),o=d[19]&15;return String((d.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,'0')};
let srv;const up=async()=>{srv=spawn('dotnet',['Stk.Api.VpsGuardian.dll','--urls',B],{cwd:BIN,env,stdio:['ignore',fs.openSync(G+'/api.log','a'),fs.openSync(G+'/api.log','a')]});for(let i=0;i<80;i++){try{await fetch(B+'/health/live',{signal:AbortSignal.timeout(2000)});return}catch{await sleep(250)}}throw Error('API não subiu')};
const down=async s=>{srv.kill(s||'SIGTERM');await new Promise(r=>srv.once('exit',r))};
await up();
const prof=fs.mkdtempSync(G+'/prof-'),ch=spawn('google-chrome',['--headless=new','--remote-debugging-port=0','--user-data-dir='+prof,'--no-first-run','--ignore-certificate-errors','about:blank'],{stdio:'ignore'});
const pf=prof+'/DevToolsActivePort';for(let i=0;i<100&&!fs.existsSync(pf);i++)await sleep(100);await sleep(300);const dp=fs.readFileSync(pf,'utf8').split('\n')[0];
const t=(await(await fetch(`http://127.0.0.1:${dp}/json/list`)).json()).find(x=>x.type==='page');const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let id=0;const pend=new Map(),prob=[];ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pend.get(m.id)(m.result??m.error);pend.delete(m.id)}else if(m.method==='Runtime.exceptionThrown')prob.push(m.params.exceptionDetails.exception?.description);else if(m.method==='Audits.issueAdded'&&/ContentSecurity/.test(m.params.issue.code))prob.push(JSON.stringify(m.params.issue.details))};
const cdp=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});for(const d of['Page','Runtime','Network','Audits'])await cdp(d+'.enable');
const js=async x=>{const r=await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(x+' '+r.exceptionDetails.exception?.description);return r.result.value},J=JSON.stringify;
const until=async(x,ms=8000)=>{const t=Date.now();while(Date.now()-t<ms){if(await js(x))return true;await sleep(100)}return false},has=(s,v,ms)=>until(`document.querySelector(${J(s)})?.textContent.includes(${J(v)})`,ms),click=s=>js(`document.querySelector(${J(s)}).click()`),set=(s,v)=>js(`{const e=document.querySelector(${J(s)});e.value=${J(v)};e.dispatchEvent(new Event('input',{bubbles:true}))}`),sub=s=>js(`document.querySelector(${J(s)}).requestSubmit()`),go=async v=>{await js(`location.hash='#/${v}'`);await sleep(500)},shot=async n=>fs.writeFileSync(`${G}/shots/${n}.png`,Buffer.from((await cdp('Page.captureScreenshot',{captureBeyondViewport:true})).data,'base64'));
const login=async pw=>{await set('#username','teste');await set('#password',pw);await sub('#login-form');
 if(!await until(`!document.querySelector('#mfa-form').hidden||!document.querySelector('#enroll-form').hidden`,4000))return;
 if(await js(`!document.querySelector('#mfa-form').hidden`)){await set('#totp',await totp());await sub('#mfa-form');return}
 sec=(await js(`document.querySelector('#enroll-key').textContent`)).replace(/\s/g,'');await set('#enroll-code',await totp());await sub('#enroll-form');
 await until(`document.querySelector('#words').open`);const w=await js(`[...document.querySelectorAll('#words-list li')].map(l=>l.textContent)`);frase=w.join(' ');
 for(let i=0;i<3;i++){const n=+(await js(`document.querySelector('#check-label-${i}').textContent`)).match(/\d+/)[0];await set('#check-'+i,w[n-1])}
 await sub('#words-show');await until(`!document.querySelector('#words').open`)};
// cliente
const C='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',b58=b=>{let n=BigInt('0x'+b.toString('hex')),s='';while(n){s=C[Number(n%58n)]+s;n/=58n}return s};
const ck=crypto.generateKeyPairSync('ed25519'),did='did:key:z'+b58(Buffer.concat([Buffer.from([0xed,1]),ck.publicKey.export({type:'spki',format:'der'}).subarray(-32)]));
const canon=o=>'{'+Object.keys(o).sort().map(k=>J(k)+':'+J(o[k])).join()+'}',rnd=()=>crypto.randomBytes(32).toString('hex');let gdid;
const ask=async(cred,over={},key=ck.privateKey)=>{const p={schema:'stk.vps-guardian.seal-request.v2',guardian_did:gdid,client_did:did,envelope_sha256:rnd(),vc_sha256:null,certificate_sha256:null,nonce:rnd(),requested_at_utc:new Date().toISOString(),...over};const r=await fetch(A+'/guardian/seals',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+cred},body:J({payload:p,client_signature_b64:crypto.sign(null,Buffer.from(canon(p)),key).toString('base64')})});return{s:r.status,b:await r.json().catch(()=>null)}};
const ver=(...a)=>{const r=spawnSync(G+'/venv/bin/python',['-B','-m','stk_guardian_verificador',...a],{cwd:P+'/stk-guardian-verificador',encoding:'utf8'});return{c:r.status,o:r.stdout+r.stderr}};
try{
await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await cdp('Page.navigate',{url:B+'/'});
ok('tela de entrada',await until(`document.querySelector('#login-view')&&!document.querySelector('#login-view').hidden`));
ok('sem login: 401',(await fetch(A+'/admin/status')).status===401);
ok('v1 e server.py desativados',(await fetch(B+'/api/v1/guardian/ledger/latest')).status===410&&(await fetch(B+'/.arquivo/server-1.x.py')).status===404);
await login('errada-errada-errada');ok('senha errada recusada',await has('#login-msg','não conferem'),await js(`document.querySelector('#login-msg').textContent`));
await login(PW);ok('usuário e senha, depois cadastro do MFA; livro íntegro',await has('#ledger-card','Livro íntegro',12000),await js(`document.querySelector('#login-msg').textContent`));
const cs=(await cdp('Network.getAllCookies')).cookies.find(c=>c.name==='__Host-stkg');ok('cookie __Host-, HttpOnly, Secure, Strict',cs&&cs.httpOnly&&cs.secure&&cs.sameSite==='Strict');
gdid=(await(await fetch(A+'/guardian/metadata')).json()).guardian_did;
await go('registrar');const e1=rnd();await set('#h-env',e1);await sub('#seal-form');ok('painel emite selo',await has('#seal-msg','Selo emitido'),await js(`document.querySelector('#seal-msg').textContent`));await shot('selo');
ok('sem CSRF: 403',await js(`fetch('/api/v2/admin/seals',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`)===403);
const ck2='__Host-stkg='+cs.value;ok('origem estranha: 403',(await fetch(A+'/admin/ledger/verify',{method:'POST',headers:{cookie:ck2,origin:'https://mal.example','x-csrf-token':'x'}})).status===403);
await go('clientes');await set('#c-name','Loja <img src=x onerror="window.__x=1">');await set('#c-did',did);await sub('#client-form');ok('credencial criada',await until(`document.querySelector('#cred-value').value.startsWith('stkg_')`));const cred=await js(`document.querySelector('#cred-value').value`);await click('#cred-done');
ok('HTML no nome fica como texto',await has('#clients-body','<img')&&!await js('!!window.__x'));
const s=await ask(cred);ok('cliente emite selo assinado',s.s===201,s.s);
const n=rnd();const a=await ask(cred,{nonce:n}),b=await ask(cred,{nonce:n});ok('nonce repetido: 409',a.s===201&&b.s===409,a.s+','+b.s);
ok('assinatura de outra chave: recusada',(await ask(cred,{},crypto.generateKeyPairSync('ed25519').privateKey)).s===403);
ok('pedido vencido: recusado',(await ask(cred,{requested_at_utc:new Date(Date.now()-6e5).toISOString()})).s===403);
ok('corpo grande: 413',(await fetch(A+'/guardian/seals',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+cred},body:J({x:'a'.repeat(2e4)})})).status===413);
// Clica no botão da linha do cliente criado aqui e espera mais que o prazo de 12 s do painel. Se falhar, diz por quê.
const linha=`[...document.querySelectorAll('#clients-body tr')].find(tr=>tr.cells[0]?.textContent.startsWith('Loja <img'))`;
const clicou=await js(`(()=>{const b=${linha}?.querySelector('button');b?.click();return !!b})()`),aberto=clicou&&await until(`document.querySelector('#revoke').open`);if(aberto)await click('#revoke-ok');
const revogou=aberto&&await until(`${linha}?.textContent.includes('Revogada em')`,20000);
ok('revogar no painel',revogou,revogou?'':await js(`JSON.stringify({botao:${clicou},dialogo:${!!aberto},aberto:document.querySelector('#revoke').open,enviando:document.querySelector('#revoke-ok').disabled,erro:document.querySelector('#revoke-msg').textContent,geral:document.querySelector('#global-msg').textContent,lista:document.querySelector('#clients-msg').textContent,linha:${linha}?.textContent??null,offline:document.querySelector('#offline').textContent})`));ok('credencial revogada: 401',(await ask(cred)).s===401);
await go('registros');ok('lista 3 selos e 5 registros v1',await until(`document.querySelectorAll('#seals-body tr').length===3&&document.querySelectorAll('#history-body tr').length===5`),await js(`document.querySelectorAll('#seals-body tr').length+'/'+document.querySelectorAll('#history-body tr').length`));
await js(`document.querySelector('#seals-body button').click()`);await until('detail.open');await click('#detail-verify');ok('painel verifica selo',await has('#detail-result','Selo válido.'));await click('#detail-close');
await js(`document.querySelector('#history-body button').click()`);await until('detail.open');await click('#detail-verify');ok('v1: não verificável',await has('#detail-result','não verificável'));await click('#detail-close');
await go('acessos');ok('acessos registrados',await has('#audit-body','teste'));await shot('acessos');
let codes=[];for(let i=0;i<70;i++)codes.push((await fetch(A+'/guardian/metadata')).status);ok('excesso de pedidos: 429',codes.includes(429));
const ring=()=>{if(!MY)return G+'/data/keyring.json';const d=G+'/chaveiro-'+DB;if(!fs.existsSync(d))cli(['exportar-livro',d]);return d+'/keyring.json'};
fs.writeFileSync(G+'/selo.json',J(s.b));// No MySQL o verificador independente lê a exportação do banco, feita na hora.
let exports=0;const L=()=>{let d=G+'/data';if(MY){d=G+'/exportado-'+(++exports)+'-'+DB;const x=cli(['exportar-livro',d]);if(x.c!==0)return{c:-1,o:x.o}}return ver('livro',d+'/ledger-v2.jsonl','--chaveiro',d+'/keyring.json','--checkpoint',G+'/ponto/checkpoint.json','--primeira-chave',kid)};
let v=ver('selo',G+'/selo.json','--chaveiro',ring());ok('verificador externo: selo válido',v.c===0,v.c);v=L();ok('verificador externo: livro válido',v.c===0,v.c);if(v.c)console.log(v.o);
const bad=structuredClone(s.b);bad.payload.envelope_sha256=rnd();fs.writeFileSync(G+'/ruim.json',J(bad));ok('verificador externo: selo adulterado recusado',ver('selo',G+'/ruim.json','--chaveiro',ring()).c===1);
await go('visao');await down('SIGKILL');ok('queda da API: painel avisa',await has('#offline','Sem conexão',16000));await shot('queda');
await up();ok('livro íntegro após morte forçada',(await fetch(B+'/health/ready')).status===200);await down();
// Adulteração feita por fora do serviço: no arquivo ou direto no banco (administrador).
const lf=G+'/data/ledger-v2.jsonl';let good,lines;if(MY)sql('CREATE TABLE copia_boa LIKE guardian_ledger;INSERT INTO copia_boa SELECT * FROM guardian_ledger;',DB);else{good=fs.readFileSync(lf);lines=good.toString().trimEnd().split('\n')}
const restore=()=>MY?sql('DELETE FROM guardian_ledger;INSERT INTO guardian_ledger SELECT * FROM copia_boa;',DB):fs.writeFileSync(lf,good);
const damage={
'alterado':()=>MY?sql(`UPDATE guardian_ledger SET payload=REPLACE(payload,'${e1}','${rnd()}');`,DB):fs.writeFileSync(lf,good.toString().replace(e1,rnd())),
'final cortado':()=>MY?sql('DELETE FROM guardian_ledger ORDER BY seq DESC LIMIT 1;',DB):fs.writeFileSync(lf,lines.slice(0,-1).join('\n')+'\n'),
'ordem invertida':()=>MY?sql('UPDATE guardian_ledger SET seq=-seq;SET @n=(SELECT COUNT(*) FROM guardian_ledger)+1;UPDATE guardian_ledger SET seq=@n+seq;',DB):fs.writeFileSync(lf,[...lines].reverse().join('\n')+'\n'),
'meio removido':()=>MY?sql('DELETE FROM guardian_ledger WHERE seq=2;',DB):fs.writeFileSync(lf,[lines[0],lines[2]].join('\n')+'\n')};
for(const nm of Object.keys(damage)){restore();damage[nm]();v=L();await up();const q=await fetch(B+'/health/ready');ok(`livro ${nm}: API e verificador acusam`,q.status===503&&v.c===1,q.status+','+v.c);
 if(nm==='alterado'){await cdp('Page.reload');await sleep(800);await login(PW);ok('painel mostra divergência e emissão parada',await has('#ledger-card','divergente',12000)&&await has('#k-issuing','Parada'));await shot('divergente');}await down()}
restore();await up();ok('livro correto de volta: íntegro',(await fetch(B+'/health/ready')).status===200);await down();
ok('sem erro de JS nem de CSP',prob.length===0,prob.slice(0,2).join('|'));
const all=fs.readFileSync(G+'/api.log','utf8')+(MY?['guardian_audit','guardian_client','guardian_operator'].map(t=>sql(`SELECT * FROM ${t};`,DB)).join(''):['audit.jsonl','clients.json','operators.json'].map(f=>fs.readFileSync(G+'/data/'+f,'utf8')).join(''));ok('segredos fora de log e arquivos',![kp,PW,cred,sec,frase,...(MY?[pw.app,pw.mig]:[])].some(x=>all.includes(x)));
ok('livro v1 original intacto',h(V1)===v1h&&v1h.startsWith('c10f8281'));
}catch(e){fail++;console.log('ERRO',e.stack)}finally{console.log(`TOTAL ${pass} passaram, ${fail} falharam`);ws.close();ch.kill();if(srv.exitCode===null&&!srv.signalCode)srv.kill();setTimeout(()=>process.exit(),500)}
