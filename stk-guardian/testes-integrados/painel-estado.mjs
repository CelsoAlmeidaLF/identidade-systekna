// Uso: node --experimental-websocket (Node 20) <projeto>/testes-integrados/painel-estado.mjs <projeto> [pasta de trabalho]
// Painel real (stk-vps-guardian-ui) contra uma API falsa que controla a ordem e o conteúdo das respostas:
// o estado mostrado acompanha a saúde do serviço e resposta antiga nunca sobrescreve a nova. Requer google-chrome.
import {spawn} from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
process.removeAllListeners('warning'); process.on('warning',()=>{});
const P=process.argv[2],UI=path.join(P,'stk-vps-guardian-ui'),G=process.argv[3]||fs.mkdtempSync(os.tmpdir()+'/painel-'),sleep=ms=>new Promise(r=>setTimeout(r,ms));
let pass=0,fail=0;const ok=(n,c,x='')=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n+(!c&&x!==''?' ['+x+']':''))};
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};

// ---------- API falsa ----------
const state={health:'ready',issuing:true,statusDown:false},plan={};
const ledger=s=>({status:s,records:3,first_divergent_sequence:null,reason_code:s==='intact'?null:'storage_unavailable',message:s==='intact'?'Livro íntegro.':'Banco de dados indisponível.',checkpoint_status:'match',checkpoint_sequence:3,last_verified_at_utc:new Date().toISOString(),duration_ms:5});
const status=(issuing,records=3)=>({server_time_utc:new Date().toISOString(),version:'teste',service_id:'s',guardian_did:'did:web:guardian.example.com',active_key_id:'k',ledger:{...ledger('intact'),records},head_hash:'0',issuing_enabled:issuing,clients_active:1});
const client=name=>({items:[{credential_id:'c1',name,client_did:'did:key:z',status:'active',created_at_utc:new Date().toISOString(),revoked_at_utc:null,last_used_at_utc:null}]});
const seal=id=>({items:[{payload:{ledger_sequence:1,protocol_id:id,issued_at_utc:new Date().toISOString(),origin:'operator'}}],next_before:null});
const history=id=>({items:[{protocol_id:id,issued_at_utc:new Date().toISOString(),ledger_sequence:1}],record_hash_ok:true,chain_ok:true});
const audit=who=>({items:[{at_utc:new Date().toISOString(),actor:who,action:'a',target:null,result:'ok',remote_ip:'-'}]});
const defaults={clients:()=>client('atual'),seals:()=>seal('VG-ATUAL'),history:()=>history('VG-V1-ATUAL'),audit:()=>audit('atual')};
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),send=(code,body)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body))};
  if(state.health==='dead'&&(url.pathname.startsWith('/api/')||url.pathname.startsWith('/health')))return req.socket.destroy();
  if(url.pathname==='/api/v2/admin/ledger/verify')return send(200,ledger('intact'));
  if(url.pathname==='/health/ready'){
    if(state.health==='limited')return send(429,{error:{code:'rate_limited',message:'x'}});
    const ready=state.health==='ready';return send(ready?200:503,{status:ready?'ready':'not_ready',ledger_status:state.health==='down'?'unavailable':'intact',version:'teste'})}
  if(url.pathname.startsWith('/api/v2/admin/')){
    const name=url.pathname.split('/').pop(),next=plan[name]?.shift();
    if(next){await sleep(next.delay||0);return send(next.code||200,next.body)}
    if(name==='session')return send(200,{username:'teste',csrf_token:'t',expires_at_utc:new Date(Date.now()+6e5).toISOString()});
    if(name==='status')return state.statusDown?send(503,{error:{code:'storage_unavailable',message:'Banco de dados indisponível.'}}):send(200,status(state.issuing));
    if(defaults[name])return send(200,defaults[name]())}
  const file=path.join(UI,url.pathname==='/'?'index.html':path.normalize(url.pathname));
  if(!file.startsWith(UI)||!fs.existsSync(file)){res.writeHead(404);return res.end()}
  res.writeHead(200,{'content-type':TYPES[path.extname(file)]||'application/octet-stream'});res.end(fs.readFileSync(file))});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const B='http://localhost:'+server.address().port;

// ---------- Navegador ----------
const prof=fs.mkdtempSync(G+'/prof-'),ch=spawn('google-chrome',['--headless=new','--remote-debugging-port=0','--user-data-dir='+prof,'--no-first-run','about:blank'],{stdio:'ignore'});
const pf=prof+'/DevToolsActivePort';for(let i=0;i<100&&!fs.existsSync(pf);i++)await sleep(100);await sleep(300);const dp=fs.readFileSync(pf,'utf8').split('\n')[0];
const t=(await(await fetch(`http://127.0.0.1:${dp}/json/list`)).json()).find(x=>x.type==='page');const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let id=0;const pend=new Map(),prob=[];ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pend.get(m.id)(m.result??m.error);pend.delete(m.id)}else if(m.method==='Runtime.exceptionThrown')prob.push(m.params.exceptionDetails.exception?.description)};
const cdp=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});for(const d of['Page','Runtime'])await cdp(d+'.enable');
const js=async x=>{const r=await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(x+' '+r.exceptionDetails.exception?.description);return r.result.value},J=JSON.stringify;
const until=async(x,ms=5000)=>{const s=Date.now();while(Date.now()-s<ms){if(await js(x))return true;await sleep(100)}return false};
const text=s=>js(`document.querySelector(${J(s)})?.textContent`),click=s=>js(`document.querySelector(${J(s)}).click()`),go=v=>js(`location.hash='#/${v}'`);
const green=`(document.querySelector('#k-issuing')?.className.includes('tone-up')||document.querySelector('#ledger-card')?.className.includes('tone-up'))`;
const on=`document.querySelector('#k-issuing')?.textContent==='Ligada'&&${green}`;
const panel=async()=>J({emissao:await text('#k-issuing'),livro:await text('#ledger-card strong'),verde:await js(green)});
const BEAT=14000; /* um batimento (8 s) mais a espera dele (5 s) */

try{
await cdp('Page.navigate',{url:B+'/'});
ok('painel aberto: ligada',await until(on),await panel());

// Emissão parada com o livro ainda "intact": a saúde é a mesma fonte da emissão.
state.health='stopped';
ok('emissão parada aparece em um batimento',await until(`document.querySelector('#k-issuing')?.textContent==='Parada'&&!${green}`,BEAT),await panel());
state.health='ready';
ok('volta aparece em um batimento',await until(on,BEAT),await panel());

state.health='down';state.statusDown=true;
ok('banco fora: livro indisponível, parada e sem verde',await until(`document.querySelector('#k-issuing')?.textContent==='Parada'&&document.querySelector('#ledger-card strong').textContent==='Livro indisponível'&&!${green}`,BEAT),await panel());
state.health='ready';state.statusDown=false;
ok('banco de volta: ligada',await until(on,BEAT),await panel());

state.health='limited';
ok('sem confirmação recente: nada verde',await until(`!${green}`,BEAT+8000),await panel());
state.health='ready';
ok('confirmação de volta: verde',await until(on,BEAT),await panel());

// Com a emissão parada o quadro do ponto não fica verde.
const verde=s=>js(`!!document.querySelector('${s}')?.className.includes('tone-up')`);
ok('ponto verde com tudo certo',await verde('#k-checkpoint'));
state.health='stopped';state.issuing=false; /* saúde e status dizem o mesmo, como no serviço */
await until(`document.querySelector('#k-issuing')?.textContent==='Parada'`,BEAT);await sleep(500);
ok('emissão parada: ponto sem verde',!await verde('#k-checkpoint'),await text('#k-checkpoint'));
state.health='ready';state.issuing=true;await until(on,BEAT);

// O aviso da verificação perde o verde quando a API cai, e diz a hora.
await click('#verify-ledger');
ok('verificação concluída em verde',await until(`document.querySelector('#overview-msg .notice')?.className.includes('tone-up')`),await text('#overview-msg'));
state.health='dead';
ok('API caída: aviso da verificação sem verde e com a hora',await until(`(()=>{const n=document.querySelector('#overview-msg .notice');return !!n&&!n.className.includes('tone-up')&&/\\d\\d:\\d\\d:\\d\\d/.test(n.textContent)})()`,BEAT),await js(`document.querySelector('#overview-msg').innerHTML`));
state.health='ready';ok('API de volta: ligada',await until(on,BEAT),await panel());

// Revogação ainda não gravada: nunca aparece como "Revogada" e o painel acompanha até confirmar.
const pending=client('Pendente');pending.items[0].status='revocation_pending';
const done=client('Pendente');done.items[0].status='revoked';done.items[0].revoked_at_utc=new Date().toISOString();
defaults.clients=()=>pending;await go('clientes');
ok('pendente aparece como pendente',await until(`document.querySelector('#clients-body').textContent.includes('Revogação pendente de gravação')`),await text('#clients-body'));
ok('pendente não diz "Revogada" e permite repetir',!/Revogada/.test(await text('#clients-body'))&&await js(`!!document.querySelector('#clients-body button')`),await text('#clients-body'));
defaults.clients=()=>done;
ok('confirmada: passa a "Revogada" sozinha',await until(`document.querySelector('#clients-body').textContent.includes('Revogada em')`,BEAT),await text('#clients-body'));
defaults.clients=()=>client('atual');await go('visao');await sleep(300);

// Resposta antiga chegando depois da nova.
plan.status=[{delay:1500,body:status(true,111)},{body:status(false,222)}];state.issuing=false;
await click('#refresh');await sleep(100);await click('#refresh');await sleep(2200);
ok('estado: resposta antiga descartada',await text('#k-records')==='222'&&await text('#k-issuing')==='Parada',await panel()+await text('#k-records'));
state.issuing=true;

const late=async(view,name,old,current,selector,label)=>{
  plan[name]=[{delay:1500,body:old},{body:current}];
  await go(view);await sleep(200);await go('visao');await sleep(100);await go(view);await sleep(2200);
  const shown=await text(selector);ok(label+': resposta antiga descartada',/NOVA/.test(shown)&&!/ANTIGA/.test(shown),shown);await go('visao');await sleep(200)};
await late('clientes','clients',client('ANTIGA'),client('NOVA'),'#clients-body','clientes');
await late('acessos','audit',audit('ANTIGA'),audit('NOVA'),'#audit-body','acessos');
await late('registros','seals',seal('VG-ANTIGA'),seal('VG-NOVA'),'#seals-body','selos');
await late('registros','history',history('VG-ANTIGA'),history('VG-NOVA'),'#history-body','histórico v1');
// Falha antiga também não apaga a lista nova.
plan.clients=[{delay:1500,code:500,body:{error:{code:'internal_error',message:'FALHA ANTIGA'}}},{body:client('NOVA')}];
await go('clientes');await sleep(200);await go('visao');await sleep(100);await go('clientes');await sleep(2200);
ok('clientes: erro antigo descartado',/NOVA/.test(await text('#clients-body'))&&!/ANTIGA/.test(await text('#clients-msg')),await text('#clients-msg'));
ok('sem erro de JS',prob.length===0,prob.slice(0,2).join('|'));
}catch(e){fail++;console.log('ERRO',e.stack)}finally{console.log(`TOTAL ${pass} passaram, ${fail} falharam`);ws.close();ch.kill();server.close();setTimeout(()=>process.exit(fail?1:0),500)}
