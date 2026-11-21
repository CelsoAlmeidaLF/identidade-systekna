/* ================= serviço ================= */
let st=null;
const APP={
  db:'systekna-cartorio',dominio:'governanca',label:'Governança',dataKeys:['state'],createdMsg:'Governança criada',autoDefault:10,
  importHint:'Substitui o livro e os registros desta Governança',
  howHtml:`<p><b>Papel.</b> A Governança é a raiz de confiança: aprova identidades (DID:KEY), credencia os serviços que emitem crachás e também verifica credenciais. Ela tem a própria identidade soberana, criada com 12 palavras como qualquer titular, e assina com a chave Ed25519 dela.</p>
  <p><b>Identidade e credenciamento.</b> A Identidade leva só o nome do titular; cada DID tem uma Identidade ativa, e a nova substitui a anterior. O credenciamento diz qual serviço pode emitir crachás. Os apps e as funcionalidades são do próprio serviço: a Governança não os aprova.</p>
  <p><b>Emissão.</b> Só emite para quem prova controlar um DID: o titular envia um pedido assinado pela carteira. A credencial leva o DID do titular, o nome do emissor e um número de status.</p>
  <p><b>Verificação.</b> O desafio é um número aleatório válido por 10 minutos e aceito uma única vez. Na apresentação, o emissor confere a assinatura do titular, o desafio, a assinatura de quem emitiu a credencial, se ela é do titular, se quem a emitiu é confiável, a revogação e a validade.</p>
  <p><b>Revogação.</b> Fica no registro deste emissor e vale para tudo o que ele verifica. Em produção, a lista de status é publicada para que qualquer verificador consulte.</p>
  <p><b>Livro.</b> Cada ato guarda o hash SHA-256 do ato anterior e é assinado pelo emissor. Alterar ou apagar um ato quebra a corrente, e a conferência de integridade mostra onde.</p>
  <p><b>Filas.</b> Pedidos e respostas passam pelo Firestore, sem copiar e colar: cada pedido vai cifrado para a chave de quem atende e cada resposta volta cifrada para quem pediu. O banco só transporta; quem confere a assinatura é este aparelho. Sem login (prova de conceito): alguém pode gravar lixo na fila, mas não forjar nem ler.</p>
  <p><b>Limite.</b> Os dados ficam cifrados neste aparelho. Num emissor real, o livro e a lista de status ficariam replicados em servidores, e a chave do emissor num módulo de hardware (HSM).</p>`,
  async load(){
    const r=await DB.get('state');
    st=r?await unseal(ses.vaultKey,r,'state'):null;
    if(!st){st={name:'Governança Systekna',issued:[],trust:[],book:[],challenges:[],seq:0,verifs:0};await ato('abertura','Livro aberto e Governança criada',ses.did);await save()}
  },
  enter(){$('#whoLabel').textContent=st.name;fillTypeSelects();mountCommonSettings($('#commonSet'));setView('vPanel');publicarGov();iniciarFilas(sincronizarGov)},
  onView(v){if(v==='vPanel')renderPanel();if(v==='vIssue')renderFila();if(v==='vGov')renderGov()},
  onLock(){
    pararFilas();st=null;pedido=null;itemFila=null;$('#iFilaV').hidden=false;
    ['#pAtos','#pBook','#iWho','#iClaims','#vpOut','#gTrust','#gIssued','#iOk','#iFila','#iqRes','#iqH'].forEach(s=>$(s).innerHTML='');
    ['#iJwt','#vChalT','#vpT'].forEach(s=>$(s).value='');
    ['#iForm','#iOut','#vChal'].forEach(s=>$(s).hidden=true);
    $('#whoLabel').textContent='Governança Systekna';
  },
  antesDeApagar:()=>st?desativarDiretorio('governanca',st.name):null,
  exportData:async()=>st,
  async importData(d){
    if(!d||!Array.isArray(d.book)||!d.book.length)return 'Backup sem livro de registros';
    // O livro do backup é conferido antes de substituir o estado: um backup adulterado não entra.
    const c=await checkBook(d.book,chaves(d));
    if(!c.ok)return `Backup recusado: o livro se rompe no ato nº ${c.at}. Nada foi alterado.`;
    st=d;await save();$('#whoLabel').textContent=st.name;renderPanel();
    return `Governança restaurada com ${st.book.length} atos`;
  }
};
const trustedName=did=>minhas().includes(did)?st.name:(st.trust.find(t=>t.did===did)||{}).name;
const CLOCK_SKEW=60;
// Credencial de outro emissor: a revogação não pode ser conferida aqui. A política decide (padrão: recusar).
const unverifiableStatus=()=>st.acceptUnverifiable?null:false;
const unverifiableMsg='Emitida por outro emissor: o status não pode ser conferido aqui.';

/* ================= painel ================= */
async function renderPanel(){
  if(!st)return;
  $('#pName').textContent=st.name;
  $('#sA').textContent=st.issued.filter(i=>issStatus(i)[0]==='ok').length;
  $('#sR').textContent=st.issued.filter(i=>i.revoked).length;
  $('#sT').textContent=st.trust.length;$('#sV').textContent=st.verifs;renderFila();
  $('#pAtos').innerHTML=st.book.slice(-6).reverse().map(e=>atoRow(e)).join('');
  const c=await checkBook();
  $('#pBook').innerHTML=c.ok?verdictHtml(true,'Livro íntegro',`${c.n} ${c.n===1?'ato encadeado e assinado':'atos encadeados e assinados'} pelo emissor.`)
    :verdictHtml(false,'Livro adulterado',`A corrente se rompe no ato nº ${c.at}. Restaure um backup.`);
  $('#pBook').firstElementChild.style.marginTop='0';
}
$('#pAll').onclick=showBook;

/* ================= emissão ================= */
function fillTypeSelects(){
  const opts=Object.entries(VC_TYPES).filter(([,v])=>!v.servicos).map(([k,v])=>`<option value="${k}">${v.label}</option>`).join('');
  $('#iType').innerHTML=opts;
  $('#vType').innerHTML=`<option value="any">Qualquer credencial</option>`+Object.entries(VC_TYPES).filter(([,v])=>!v.servicos).map(([k,v])=>`<option value="${k}">${v.label}</option>`).join('');
}
let pedido=null;
const claimRow=(k,v)=>`<div class="claim"><label class="f"><span>Campo</span><input data-ck value="${esc(k)}" autocomplete="off" autocapitalize="none"></label><label class="f"><span>Valor</span><input data-cv value="${esc(v)}" autocomplete="off"></label><button class="mini" data-rm aria-label="Remover campo">${ic('minus')}</button></div>`;
// O pedido preenche o que já se sabe: o nome do titular ou do serviço.
function fromPedido(k,v){
  const p=pedido&&pedido.payload;if(!p)return v;
  if(k==='nome'||k==='servico')return p.name||'';
  return v;
}
function drawClaims(){
  $('#iClaims').innerHTML=VC_TYPES[$('#iType').value].claims.map(([k,v])=>claimRow(k,fromPedido(k,v))).join('');
}
$('#iType').onchange=drawClaims;
$('#iClaims').onclick=e=>{const b=e.target.closest('[data-rm]');if(b)b.closest('.claim').remove()};
$('#iAdd').onclick=()=>{$('#iClaims').insertAdjacentHTML('beforeend',claimRow('',''));$('#iClaims').lastElementChild.querySelector('input').focus()};
/* ================= fila de pedidos ================= */
// Os pedidos que chegam pela fila-solicitacao são conferidos e entram na fila local, guardada cifrada no estado.
// Cada um espera a decisão do gestor: aprovar (emite a credencial) ou reprovar (com motivo, no livro).
let filtro='aguardando',itemFila=null;
const fila=()=>st.fila||(st.fila=[]);
const ROTULO={IdentityCredential:'Identidade',ServiceAccreditationCredential:'Serviço',CustomCredential:'Personalizada'};
const PACOTES=/SYSTEKNA:[A-Z-]+:[A-Za-z0-9_.-]+|eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g;
const vencido=f=>f.status==='aguardando'&&!!f.exp&&f.exp<now();
async function conferirPedido(tok){
  const r=await verifyJWT(tok,undefined,{strictSignature:false,ignoreExp:true}),p=r.payload;
  if(r.header.typ!=='pedido+jwt')throw new Error('Isto não é um pedido. Na carteira: + › Solicitar aprovação de identidade. No Serviços: + › Solicitar aprovação de emissão.');
  if(!r.ok)throw new Error('A assinatura do pedido não confere: ele foi alterado ou não foi assinado por este DID.');
  if(p.exp&&p.exp<now())throw new Error('Este pedido expirou. Peça um novo ao titular.');
  // Pedido endereçado a um DID: só o emissor com esse DID atende. "emissor" (sem DID) vale para qualquer um.
  if(p.aud&&p.aud!=='emissor'&&p.aud!==ses.did)throw new Error('Este pedido foi feito para outro emissor. Peça ao titular um pedido para este emissor.');
  // Pedido de crachá é para o app Serviços, não para a Governança.
  if(VC_TYPES[p.wanted]&&VC_TYPES[p.wanted].servicos)throw new Error('Este é um pedido de crachá. Ele vai para o serviço que dá o acesso, não para a Governança.');
  if(!p.nonce)throw new Error('O pedido não tem número único. Peça um novo ao titular.');
  if(st.issued.some(i=>i.nonce&&i.nonce===p.nonce))throw new Error('Este pedido já foi atendido. Peça um novo ao titular.');
  if((st.recusas||[]).some(x=>x.nonce===p.nonce))throw new Error('Este pedido já foi recusado. A pessoa pode enviar um pedido novo.');
  if(fila().some(f=>f.nonce===p.nonce))throw new Error('Este pedido já está na fila.');
  return r;
}
const quemFila=f=>`${f.nome||shortDid(f.did)}${f.apelido?' ('+f.apelido+')':''}`;
// A Governança se publica no diretório (nome e chave de cifragem, assinados): é por ele que a carteira e o serviço
// encontram a quem pedir e para quem cifrar o pedido.
const publicarGov=()=>publicarDiretorio('governanca',st.name).catch(()=>{});
// Busca os pedidos endereçados a esta Governança, confere cada um e põe na fila. O item da fila remota é apagado
// depois de lido: daqui em diante ele vive cifrado no estado da Governança.
async function sincronizarGov(manual){
  if(!st)return;
  const H=$('#iqH'),erros=[];let n=0;
  for(const d of await buscarSolicitacoes()){
    if(d.erro){await fsApagar('fila-solicitacao',d.id);continue}
    try{
      const r=await conferirPedido(d.tok),p=r.payload;
      if(typeof p.x!=='string')throw new Error('O pedido não traz a chave de cifragem de quem pediu: a resposta não teria como voltar.');
      parseXKey(p.x);
      const f={nonce:p.nonce,tok:r.tok,did:r.did,x:p.x,tipo:VC_TYPES[p.wanted]?p.wanted:'IdentityCredential',nome:p.name||'',apelido:p.apelido||'',exp:p.exp||0,recebido:Date.now(),status:'aguardando'};
      fila().push(f);n++;
      await ato('pedido',`Pedido de ${ROTULO[f.tipo]||vcLabel(f.tipo)} recebido: ${quemFila(f)}`,r.did);
    }catch(e){erros.push(e.message)}
    await fsApagar('fila-solicitacao',d.id);
  }
  if(n)await save();
  if(n||erros.length||manual){
    H.textContent=n?`${n} ${n===1?'pedido novo':'pedidos novos'} na fila${erros.length?`; ${erros.length} recusado${erros.length===1?'':'s'} na conferência`:''}.`:erros.length?`${erros.length} pedido${erros.length===1?'':'s'} recusado${erros.length===1?'':'s'} na conferência.`:'Nenhum pedido novo.';
    H.classList.toggle('bad',!!erros.length);
    $('#iqRes').innerHTML=erros.map(m=>verdictHtml(false,'Pedido não entrou',esc(m))).join('');
  }
  renderFila();if($('#vPanel').classList.contains('on'))renderPanel();
  if(n)toast(n===1?'Pedido novo na fila':`${n} pedidos novos na fila`);
}
$('#iqGo').onclick=()=>sincronizarGov(true).catch(e=>{$('#iqH').textContent=e.message;$('#iqH').classList.add('bad')});
// Resposta para quem pediu, cifrada para a chave que veio no pedido.
const responder=(f,toks)=>enviarEmissao(f.did,f.x,f.nonce,toks);
function renderFila(){
  if(!st)return;
  const conta=k=>fila().filter(f=>f.status===k).length,ag=conta('aguardando');
  $('#pFilaN').textContent=ag?`${ag} ${ag===1?'pedido aguardando':'pedidos aguardando'}`:'Fila vazia';
  $('#iSeg').querySelectorAll('button').forEach(b=>{const k=b.dataset.f,c=conta(k);b.textContent=`${{aguardando:'Aguardando',aprovado:'Aprovados',reprovado:'Reprovados'}[k]}${c?' ('+c+')':''}`});
  const l=fila().filter(f=>f.status===filtro).slice().reverse();
  $('#iFila').innerHTML=l.length?l.map(f=>{
    const[c,lbl]=f.status==='aprovado'?['ok','Aprovado']:f.status==='reprovado'?['no','Reprovado']:vencido(f)?['no','Vencido']:['warn','Aguardando'];
    return `<button class="tx" data-fila="${esc(f.nonce)}"><span class="dot">${ic(f.tipo==='ServiceAccreditationCredential'?'gov':'badge')}</span><span class="t"><b>${esc(ROTULO[f.tipo]||vcLabel(f.tipo))}: ${esc(quemFila(f))}</b><small><span class="mono">${esc(shortDid(f.did))}</span> · ${fmtTime(f.recebido)}${f.motivo?' · '+esc(f.motivo):''}</small></span><span class="pill ${c}">${lbl}</span></button>`;
  }).join(''):`<div class="empty">${{aguardando:'Nenhum pedido aguardando.',aprovado:'Nenhum pedido aprovado.',reprovado:'Nenhum pedido reprovado.'}[filtro]}</div>`;
}
wireSeg($('#iSeg'),b=>{filtro=b.dataset.f;renderFila()});
function voltarFila(){
  pedido=null;itemFila=null;$('#iForm').hidden=true;$('#iOut').hidden=true;$('#iWho').innerHTML='';$('#iFilaV').hidden=false;renderFila();
}
$('#iBack').onclick=voltarFila;
$('#pFila').onclick=()=>setView('vIssue');
$('#iFila').onclick=async e=>{
  const b=e.target.closest('[data-fila]');if(!b)return;
  const f=fila().find(x=>x.nonce===b.dataset.fila);if(!f)return;
  if(f.status==='reprovado')return toast(`Reprovado: ${f.motivo}`);
  if(f.status==='aprovado'){
    $('#iJwt').value=f.aprovacao||'';itemFila=f;
    $('#iOk').innerHTML=verdictHtml(f.entregue!==false,f.tipo==='ServiceAccreditationCredential'?'Emissão aprovada':'Identidade aprovada',`${esc(quemFila(f))}, em ${fmtTime(f.decidido)}. ${f.entregue===false?'A aprovação ainda não foi entregue: toque em Reenviar.':'A aprovação foi enviada pela fila.'}`);
    $('#iFilaV').hidden=true;$('#iOut').hidden=false;return;
  }
  let r;try{r=await verifyJWT(f.tok,undefined,{strictSignature:false,ignoreExp:true})}catch(e){return toast(e.message,true)}
  pedido=r;itemFila=f;
  const ap=r.payload.apelido?` (${esc(r.payload.apelido)})`:'';
  $('#iWho').innerHTML=verdictHtml(true,'Pedido conferido',`${esc(r.payload.name||'Titular sem nome')}${ap} controla ${esc(shortDid(r.did))}.${r.payload.note?' Observação: '+esc(r.payload.note):''}`)
    +(vencido(f)?verdictHtml(false,'Pedido vencido',`Venceu em ${fmtDate(f.exp*1000)}. Reprove ou peça um pedido novo.`):'');
  $('#iType').value=f.tipo;
  modoCartao(f.tipo);
  drawClaims();
  $('#iGo').disabled=vencido(f);
  $('#iFilaV').hidden=true;$('#iForm').hidden=false;
};
// Pedido de identidade: um cartão de aprovação, sem tipo nem campos para editar. A identidade leva só o nome.
// Pedido de serviço: cartão de aprovação de emissão do serviço. Os apps são do serviço e não entram aqui.
function modoCartao(type){
  const ident=type==='IdentityCredential',srv=type==='ServiceAccreditationCredential',cartao=ident||srv;
  $('#iTypeF').hidden=cartao;$('#iClaims').hidden=cartao;$('#iAdd').hidden=cartao;$('#iRec').hidden=false;
  $('#iIdent').hidden=!ident;$('#iSrv').hidden=!srv;
  $('#iGo').textContent=ident?'Aprovar identidade':srv?'Aprovar emissão':'Emitir credencial';
  if(ident)modoIdentidade();
  if(srv)modoServico();
}
function modoServico(){
  const p=pedido.payload,ativa=maisLonga(st.issued.filter(i=>i.sub===pedido.did&&i.type==='ServiceAccreditationCredential'&&issStatus(i)[0]==='ok'));
  $('#iSrv').innerHTML=`<div class="list glass flat mt">
    <div class="kr"><div class="h"><small>Serviço</small></div><div class="v" id="iSrvNome">${esc(p.name||'')}</div></div>
    <div class="kr"><div class="h"><small>DID</small></div><div class="v mono">${esc(pedido.did)}</div></div></div>
    ${ativa?`<p class="note" id="iSrvAtiva">Este serviço já está aprovado${ativa.exp?' até '+fmtDate(ativa.exp*1000):', sem validade'}. Aprovar de novo renova a aprovação.</p>`:''}`;
}
const maisLonga=l=>l.slice().sort((x,y)=>(y.exp||Infinity)-(x.exp||Infinity))[0];
function modoIdentidade(){
  const p=pedido.payload,ativa=st.issued.find(i=>i.sub===pedido.did&&i.type==='IdentityCredential'&&issStatus(i)[0]==='ok');
  $('#iIdent').innerHTML=`<div class="list glass flat mt">
    <div class="kr"><div class="h"><small>Nome</small></div><div class="v" id="iIdNome">${esc(p.name||'')}</div></div>
    <div class="kr"><div class="h"><small>Perfil</small></div><div class="v" id="iIdApelido">${esc(p.apelido||'Identidade')}</div></div>
    <div class="kr"><div class="h"><small>DID</small></div><div class="v mono">${esc(pedido.did)}</div></div></div>
    ${ativa?`<p class="note">Este DID já tem uma identidade aprovada${ativa.exp?' até '+fmtDate(ativa.exp*1000):''}. Aprovar de novo substitui a anterior.</p>`:''}`;
}
// Um ativo por DID: a nova Identidade ou o novo credenciamento revoga o anterior do mesmo titular.
// A aprovação de emissão não é única: um serviço pode ter mais de uma ativa (a renovação soma uma nova).
const UNICO={IdentityCredential:'Substituída por nova Identidade'};
const soCampos=(claims,ok,quem)=>{const x=Object.keys(claims).find(k=>!ok.includes(k));if(x)throw new Error(`${quem} leva só ${ok.join(' e ')}. Tire o campo “${x}”.`)};
async function issue(sub,type,claims,days,holderName,nonce,apelido){
  const pii=piiProblem({...claims,...(holderName?{titular:holderName}:{})});if(pii)throw new Error(pii);
  if(!VC_TYPES[type]||VC_TYPES[type].servicos)throw new Error('A Governança não emite este tipo de credencial.');
  if(type==='IdentityCredential'){
    soCampos(claims,['nome'],'A Identidade');
    if(!String(claims.nome||'').trim())throw new Error('A Identidade precisa do nome do titular.');
  }
  if(type==='ServiceAccreditationCredential'){
    soCampos(claims,['servico'],'O credenciamento');
    if(sub===ses.did)throw new Error('A Governança não credencia a si mesma.');
    if(!String(claims.servico||'').trim())throw new Error('O credenciamento precisa do nome do serviço.');
    claims={servico:String(claims.servico).trim()};
  }
  const n=++st.seq,iat=now(),jti='urn:uuid:'+crypto.randomUUID();
  const payload={iss:ses.did,sub,iat,nbf:iat,jti,vc:{'@context':VC_CONTEXT,type:['VerifiableCredential',type],issuer:{id:ses.did,name:st.name},issuanceDate:new Date(iat*1000).toISOString(),credentialSubject:{id:sub,...claims},credentialStatus:{id:`${ses.did}#status-${n}`,type:'SysteknaStatusRegistry',statusListIndex:n}}};
  if(days)payload.exp=iat+days*86400;
  const jwt=await signJWT('vc+jwt',payload);
  const antigas=UNICO[type]?st.issued.filter(i=>i.sub===sub&&i.type===type&&!i.revoked&&!(i.exp&&i.exp<iat)):[];
  st.issued.push({n,jti,sub,type,claims,iat,exp:payload.exp||0,holderName:holderName||'',apelido:apelido||'',nonce:nonce||null,revoked:false});
  await ato('emissao',`${type==='IdentityCredential'?'Identidade aprovada':vcLabel(type)+' emitida'} para ${holderName||shortDid(sub)}${apelido?' ('+apelido+')':''}`,jti);
  for(const a of antigas){
    a.revoked=true;a.revokedAt=Date.now();a.reason=UNICO[type];
    await ato('revogacao',`${vcLabel(type)} nº ${a.n} de ${a.holderName||shortDid(a.sub)} revogada: ${UNICO[type]}`,a.jti);
  }
  await save();return jwt;
}
$('#iGo').onclick=async()=>{
  if(!pedido)return;
  const type=$('#iType').value,ident=type==='IdentityCredential',srv=type==='ServiceAccreditationCredential';
  let claims={};
  if(ident)claims={nome:String(pedido.payload.name||'').trim()};
  else if(srv)claims={servico:String(pedido.payload.name||'').trim()};
  else $('#iClaims').querySelectorAll('.claim').forEach(c=>{const k=c.querySelector('[data-ck]').value.trim().replace(/\s+/g,'_'),v=c.querySelector('[data-cv]').value.trim();if(k&&v)claims[k]=v==='true'?true:v==='false'?false:v});
  if(!Object.values(claims).some(Boolean)){toast(ident?'O pedido não traz o nome da pessoa':'Preencha ao menos um campo com valor',true);return}
  if(pedido.payload.exp&&pedido.payload.exp<now()){toast('Este pedido venceu. Reprove ou peça um novo.',true);return}
  try{$('#iJwt').value=embrulhar(await issue(pedido.did,type,claims,+$('#iDays').value,pedido.payload.name,pedido.payload.nonce,ident?pedido.payload.apelido:''))}catch(e){toast(e.message,true);return}
  const f=itemFila;let entregue=true;
  if(f){
    Object.assign(f,{status:'aprovado',decidido:Date.now(),aprovacao:$('#iJwt').value});
    try{await responder(f,[f.aprovacao])}catch(e){entregue=false;toast(e.message,true)}
    f.entregue=entregue;await save();
  }
  const quem=`${esc(pedido.payload.name||shortDid(pedido.did))}${ident&&pedido.payload.apelido?' ('+esc(pedido.payload.apelido)+')':''}`;
  const envio=entregue?'Enviada pela fila.':'Não foi possível enviar agora: toque em Reenviar.';
  $('#iOk').innerHTML=ident?verdictHtml(true,'Identidade aprovada',`Credencial emitida para ${quem}, registrada no livro. ${envio}`)
    :srv?verdictHtml(true,'Emissão aprovada',`Credencial emitida para ${quem}, registrada no livro. ${envio}`)
    :verdictHtml(true,'Credencial emitida',`${esc(vcLabel(type))} para ${quem}, registrada no livro.`);
  $('#iForm').hidden=true;$('#iOut').hidden=false;pedido=null;renderFila();if(entregue)toast('Credencial emitida e enviada');
};
$('#iCopy').onclick=async()=>{
  const f=itemFila;if(!f||!f.aprovacao)return;
  try{await responder(f,[f.aprovacao]);f.entregue=true;await save();toast('Aprovação reenviada')}
  catch(e){toast(/já está/.test(e.message)?'A aprovação já está na fila, esperando a carteira buscar.':e.message,true)}
};
// Recusa: fica só no livro, com o motivo (a carteira continua aguardando). O pedido recusado não volta.
$('#iRec').onclick=async()=>{
  if(!pedido)return;
  const p=pedido.payload,did=pedido.did,srv=$('#iType').value==='ServiceAccreditationCredential';
  openSheet(`<h3>Reprovar pedido</h3><p class="sub">A recusa fica registrada no livro e volta assinada pela fila, com o motivo. ${srv?'O serviço':'A pessoa'} pode enviar um pedido novo.</p>
    <label class="f"><span>Motivo</span><select id="rcM">${(srv?['Serviço não identificado','Serviço não autorizado','Pedido duplicado','Outro']:['Pessoa não identificada','Dados não conferem','Pedido duplicado','Outro']).map(m=>`<option>${m}</option>`).join('')}</select></label>
    <button class="btn danger" id="rcGo">Reprovar</button>`);
  $('#rcGo').onclick=async()=>{
    const motivo=$('#rcM').value;
    st.recusas=[...(st.recusas||[]),{nonce:p.nonce,sub:did,nome:p.name||'',apelido:p.apelido||'',motivo,at:Date.now()}];
    if(itemFila){
      Object.assign(itemFila,{status:'reprovado',decidido:Date.now(),motivo});
      const rec=await signJWT('recusa+jwt',{iss:ses.did,sub:did,nonce:p.nonce,motivo,iat:now()});
      try{await responder(itemFila,[rec])}catch(e){toast(e.message,true)}
    }
    await ato('recusa',srv?`Aprovação de emissão de ${p.name||shortDid(did)} recusada: ${motivo}`:`Identidade de ${p.name||shortDid(did)}${p.apelido?' ('+p.apelido+')':''} recusada: ${motivo}`,did);await save();
    closeSheet();voltarFila();
    $('#iqH').textContent=`Pedido recusado: ${motivo}. Registrado no livro.`;$('#iqH').classList.remove('bad');toast('Pedido recusado');
  };
};
$('#iNew').onclick=()=>{$('#iqH').textContent='';voltarFila()};

/* ================= verificação ================= */
$('#vGen').onclick=async()=>{
  const nonce=b64u.enc(rnd(18)),iat=now(),type=$('#vType').value,purpose=$('#vPurpose').value.trim()||'Verificação';
  $('#vChalT').value=embrulhar(await signJWT('desafio+jwt',{iss:ses.did,name:st.name,nonce,purpose,accept:type,iat,exp:iat+600}));
  st.challenges=st.challenges.filter(c=>c.exp>iat-86400);
  st.challenges.push({nonce,type,purpose,iat,exp:iat+600,used:false});await save();
  $('#vChal').hidden=false;toast('Desafio gerado');
};
$('#vChalC').onclick=()=>copy($('#vChalT').value,'Desafio copiado');
async function checkVP(tok){
  const checks=[],add=(ok,label,detail)=>checks.push({ok,label,detail});
  let vp;
  try{vp=await verifyJWT(tok,undefined,{strictSignature:false,ignoreExp:true})}catch(e){add(false,'Formato',esc(e.message));return{checks}}
  if(vp.header.typ!=='vp+jwt'){
    add(false,'Formato',vp.payload.vc?'Isto é uma credencial sozinha, sem apresentação. Peça ao titular para responder a um desafio: só assim ele prova que é o dono.':'Isto não é uma apresentação.');
    return{checks};
  }
  const p=vp.payload;
  add(vp.ok,'Assinatura do titular',vp.ok?`Assinada pela chave de ${esc(shortDid(vp.did))}.`:'A apresentação foi alterada ou não foi assinada por este titular.');
  const ch=st.challenges.find(c=>c.nonce===p.nonce);
  const chOk=!!ch&&p.aud===ses.did&&!ch.used;
  add(chOk,'Desafio deste emissor',!ch?'O desafio não foi gerado aqui.':p.aud!==ses.did?'A apresentação foi feita para outro verificador.':ch.used?'Este desafio já foi usado. Pode ser uma cópia sendo reaproveitada.':`Responde ao desafio “${esc(ch.purpose)}”.`);
  add(!!ch&&ch.exp>now()&&p.exp>now(),'Dentro do prazo',p.exp<=now()?'A apresentação expirou. Gere um novo desafio.':ch&&ch.exp<=now()?'O desafio expirou.':'Apresentada dentro dos prazos.');
  const vcTok=p.vp&&p.vp.verifiableCredential&&p.vp.verifiableCredential[0];
  if(!vcTok){add(false,'Credencial','A apresentação não contém credencial.');return{checks,ch}}
  let vc;
  try{vc=await verifyJWT(vcTok,'vc+jwt',{strictSignature:false,ignoreExp:true,ignoreNbf:true})}catch(e){add(false,'Credencial',esc(e.message));return{checks,ch}}
  const q=vc.payload,t=vcType(q);
  add(vc.ok,'Assinatura do emissor',vc.ok?`Assinada por ${esc(vcIssuerName(q))}.`:'A credencial foi alterada depois de emitida.');
  add(q.sub===vp.did,'Credencial pertence ao titular',q.sub===vp.did?'O DID da credencial é o mesmo de quem apresentou.':'A credencial é de outra pessoa.');
  const tn=trustedName(vc.did);
  add(!!tn,'Emissor confiável',tn?`${esc(tn)} está na lista de confiança.`:'Este emissor não está na sua lista de confiança.');
  if(minhas().includes(vc.did)){const rec=st.issued.find(i=>i.jti===q.jti);add(!!rec&&!rec.revoked,'Não revogada',!rec?'Não consta no registro de emissões.':rec.revoked?`Revogada em ${fmtDate(rec.revokedAt)}: ${esc(rec.reason)}.`:'Ativa no registro de emissões.')}
  else add(unverifiableStatus(),'Não revogada',unverifiableMsg);
  // 1.2: além do exp, confere o nbf (com folga de relógio entre aparelhos).
  const t0=now(),early=q.nbf&&q.nbf>t0+CLOCK_SKEW,late=q.exp&&q.exp<=t0;
  add(!early&&!late,'Dentro da validade',early?`Só vale a partir de ${fmtDate(q.nbf*1000)}.`:q.exp?(late?`Expirou em ${fmtDate(q.exp*1000)}.`:`Válida até ${fmtDate(q.exp*1000)}.`):'Sem data de validade.');
  if(ch&&ch.type!=='any')add(t===ch.type,'Tipo exigido',t===ch.type?`${esc(vcLabel(t))}, como pedido.`:`O desafio pedia ${esc(vcLabel(ch.type))} e veio ${esc(vcLabel(t))}.`);
  return{checks,ch,q,holder:vp.did,chOk};
}
const chkRow=c=>`<div class="chk ${c.ok===true?'ok':c.ok===false?'no':'na'}"><span class="ci">${ic(c.ok===true?'check':c.ok===false?'x':'minus')}</span><div><b>${c.label}</b><small>${c.detail}</small></div></div>`;
$('#vpGo').onclick=async()=>{
  if(!$('#vpT').value.trim()){shake($('#vpF'));return}
  const r=await checkVP($('#vpT').value),ok=r.checks.every(c=>c.ok!==false);
  if(r.chOk)r.ch.used=true;
  const who=r.q?(vcClaims(r.q).find(c=>c[0]==='nome')||[])[1]||shortDid(r.holder):'';
  $('#vpOut').innerHTML=verdictHtml(ok,ok?'Apresentação aprovada':'Apresentação recusada',ok?`${esc(vcLabel(vcType(r.q)))} de ${esc(who)} conferida em ${r.checks.length} pontos.`:'Veja abaixo o que não passou.')
    +`<div class="list glass flat mt">${r.checks.map(chkRow).join('')}</div>`
    +(r.q?`<div class="sec-h">Afirmações apresentadas</div><div class="list glass flat">${vcClaims(r.q).map(([k,v])=>`<div class="kr"><div class="h"><small>${esc(k)}</small></div><div class="v">${esc(fmtVal(v))}</div></div>`).join('')}</div>`:'');
  st.verifs++;await ato('verificacao',`Apresentação ${ok?'aprovada':'recusada'}${r.q?': '+vcLabel(vcType(r.q))+' de '+who:''}`,r.holder||null);await save();
};

/* ================= governança ================= */
function renderGov(){
  if(!st)return;
  $('#gName').value=st.name;$('#gDid').textContent=ses.did;$('#gRotAv').hidden=!(st.rotations||[]).length;$('#gLeg').hidden=!!ses.dom;
  $('#gPolV').textContent=st.acceptUnverifiable?'Aceitar':'Recusar';
  $('#gTrust').innerHTML=`<div class="tx"><span class="dot">${ic('gov')}</span><span class="t"><b>${esc(st.name)}</b><small>Este emissor</small></span><span class="pill ok">Você</span></div>`
    +st.trust.map((t,i)=>`<div class="tx"><span class="dot">${ic('shield')}</span><span class="t"><b>${esc(t.name)}</b><small class="mono">${esc(shortDid(t.did))}</small></span><button class="mini sm" data-untrust="${i}" aria-label="Remover emissor">${ic('trash')}</button></div>`).join('');
  const list=st.issued.slice().reverse();
  $('#gIssN').textContent=list.length?`${list.length} no total`:'';
  $('#gIssued').innerHTML=list.length?list.slice(0,40).map(i=>{const[c,l]=issStatus(i);return `<button class="tx" data-iss="${i.n}"><span class="dot">${ic('badge')}</span><span class="t"><b>${esc(vcLabel(i.type))}</b><small>${esc(i.holderName||shortDid(i.sub))}, ${fmtDate(i.iat*1000)}</small></span><span class="pill ${c}">${l}</span></button>`}).join('')
    :'<div class="empty">Nenhuma credencial emitida ainda.</div>';
}
$('#gNameS').onclick=async()=>{
  const n=$('#gName').value.trim();if(!n||n===st.name)return;
  st.name=n;await ato('nome',`Nome público alterado para ${n}`);await save();$('#whoLabel').textContent=n;publicarGov();toast('Nome salvo');
};
$('#gDidC').onclick=()=>copy(ses.did,'DID copiado');

/* ================= troca da chave (DP-09) ================= */
// A Governança passa a assinar com uma identidade nova, de 12 palavras novas. A chave antiga assina o aviso
// de troca e a nova assina junto, provando que aceita. O livro, as emissões e a confiança continuam; cada ato
// é conferido com a chave da época dele, e credenciais da chave antiga continuam sendo desta Governança.
let rot=null;
$('#gRot').onclick=async()=>{
  if(!await confirmSheet('Trocar a chave da Governança','A Governança passa a assinar com 12 palavras novas. As palavras atuais deixam de abrir esta Governança, a biometria precisa ser ativada de novo e quem confia nela deve importar o aviso de troca. O livro e as emissões continuam.','Continuar',true))return;
  if(!await reauth('Trocar a chave'))return;
  const ent=rnd(16),words=await entropyToWords(ent,'pt'),pos=[];
  while(pos.length<3){const p=1+crypto.getRandomValues(new Uint32Array(1))[0]%12;if(!pos.includes(p))pos.push(p)}
  rot={ent,words,check:pos.sort((a,b)=>a-b),pin:null};
  openSheet(`<h3>As 12 palavras novas</h3><p class="sub">Anote em papel, nesta ordem. Elas passam a ser a identidade da Governança.</p>
    <ol class="words glass veil" id="rtWords">${words.map(w=>`<li>${w}</li>`).join('')}</ol><div class="reveal"><button class="link" id="rtVeil" style="margin:0">Mostrar palavras</button></div>
    <div id="rtConf">${rot.check.map(p=>`<label class="f" data-p="${p}"><span>Palavra nº ${p}</span><input autocomplete="off" autocapitalize="none" spellcheck="false"></label>`).join('')}</div>
    <p class="hint" id="rtH"></p><button class="btn" id="rtGo">Conferir e criar o PIN</button>`,()=>{if(rot&&rot.ent)rot.ent.fill(0);rot=null});
  $('#rtVeil').onclick=()=>{const g=$('#rtWords');g.classList.toggle('veil');$('#rtVeil').textContent=g.classList.contains('veil')?'Mostrar palavras':'Esconder palavras'};
  $('#rtGo').onclick=()=>{
    let ok=true;
    $('#rtConf').querySelectorAll('.f').forEach(f=>{const good=normWords(f.querySelector('input').value)[0]===rot.words[f.dataset.p-1];f.classList.toggle('bad',!good);if(!good)ok=false});
    if(!ok){$('#rtH').textContent='Alguma palavra não confere. Confira a anotação.';$('#rtH').classList.add('bad');return}
    $('#sheetBody').innerHTML=`<div style="text-align:center"><h3 id="rtT">PIN da chave nova</h3><p class="sub">Seis dígitos, sem sequências. Ele abre a Governança neste aparelho.</p><div id="rtPad"></div></div>`;
    let first=null;
    makePad($('#rtPad'),{onPin:async(pin,a)=>{
      if(!first){if(weakPin(pin))return a.reset(WEAK_MSG,true);first=pin;$('#rtT').textContent='Repita o PIN';return a.reset()}
      if(pin!==first){first=null;$('#rtT').textContent='PIN da chave nova';return a.reset('Os PINs não conferem. Comece de novo.',true)}
      a.say('Trocando a chave…');
      await trocarChave(pin);
    }});
  };
};
async function trocarChave(pin){
  const velho=ses.did,seed=await wordsToSeed(rot.words),novo=await deriveIdentity(seed,APP.dominio);seed.fill(0);
  const aceite=b64u.enc(await S.sign({name:'Ed25519'},novo.edPriv,te.encode(`${velho}>${novo.did}`)));
  // A chave antiga sai do diretório (assinado por ela, antes de ser trocada): a carteira não pede mais a ela.
  await desativarDiretorio('governanca',st.name,{novo:novo.did}).catch(()=>{});
  const iat=now(),aviso=await signJWT('rotacao+jwt',{iss:velho,novo:novo.did,name:st.name,aceite,iat});
  if(!st.keys)st.keys=[{did:velho,from:1}];
  await ato('rotacao',`Chave trocada: ${shortDid(velho)} → ${shortDid(novo.did)}`,novo.did);
  st.keys.push({did:novo.did,from:st.book.length+1});
  st.rotations=[...(st.rotations||[]),aviso];
  // Daqui em diante, tudo é assinado e cifrado com a identidade nova.
  ses.ent.fill(0);
  ses={...novo,ent:new Uint8Array(rot.ent),lang:'pt',dom:APP.dominio};
  rot.ent.fill(0);rot=null;
  await ato('rotacao','Nova chave em uso: este ato já é assinado por ela',velho);
  // O cadeado e o estado mudam juntos: a entropia nova com o PIN novo e o estado cifrado com a chave nova.
  await writeLock(ses.ent,pin);await DB.set('guard',{fails:0,until:0});
  await save();
  await DB.set('meta',{did:ses.did,lang:'pt',dom:APP.dominio,created:Date.now()});
  const bio=await DB.get('bioLock');if(bio){forgetPasskey(b64u.dec(bio.cred));await DB.del('bioLock')}
  sheetClose=null;closeSheet();
  $('#didShort').textContent=shortDid(ses.did);renderGov();refreshBio();publicarGov();
  toast('Chave trocada. Copie o aviso para quem confia na Governança');
}
$('#gRotAv').onclick=()=>{const a=(st.rotations||[]).at(-1);if(a)copy(embrulhar(a),'Aviso de troca copiado')};
$('#gTrustRot').onclick=()=>{
  openSheet(`<h3>Importar troca de chave</h3><p class="sub">Cole o aviso de troca de um emissor em que você confia. Ele passa a ser reconhecido pela chave nova.</p>
    <label class="f" id="irF"><span>Aviso de troca</span><textarea class="mono" id="irT" rows="5" spellcheck="false" placeholder="SYSTEKNA:ROTACAO:…"></textarea></label><p class="hint" id="irH"></p>
    <button class="btn" id="irGo">Conferir e importar</button>`);
  $('#irGo').onclick=async()=>{
    const H=$('#irH'),fail=m=>{H.textContent=m;H.classList.add('bad');shake($('#irF'))};
    let r;try{r=await avisoValido($('#irT').value)}catch(e){return fail(e.message)}
    const t=st.trust.find(x=>x.did===r.payload.iss);
    if(!t)return fail(st.trust.some(x=>x.did===r.payload.novo)?'Esta troca já foi importada.':'O emissor da chave antiga não está na sua lista de confiança.');
    t.did=r.payload.novo;t.at=Date.now();
    await ato('confianca',`${t.name} trocou de chave: ${shortDid(r.payload.iss)} → ${shortDid(r.payload.novo)}`,r.payload.novo);await save();
    closeSheet();renderGov();toast('Troca de chave importada');
  };
};
$('#gPol').onclick=async()=>{
  const accept=!st.acceptUnverifiable;
  if(accept&&!await confirmSheet('Aceitar status não verificável','Credenciais de emissores confiáveis passam a ser aprovadas mesmo sem conferir se foram revogadas. Uma credencial revogada por outro emissor pode passar.','Aceitar',true))return;
  st.acceptUnverifiable=accept;
  await ato('politica',accept?'Política: aceitar credenciais de outros emissores sem status verificável':'Política: recusar credenciais de outros emissores sem status verificável');
  await save();renderGov();toast('Política alterada');
};
$('#gTrustAdd').onclick=()=>{
  openSheet(`<h3>Adicionar emissor confiável</h3><p class="sub">Credenciais assinadas por este DID passam a ser aceitas nas verificações deste emissor.</p>
    <label class="f" id="tnF"><span>Nome</span><input id="tn" autocomplete="off" placeholder="Ex.: Universidade de Campinas"></label>
    <label class="f" id="tdF"><span>DID do emissor</span><input id="td" class="mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="did:key:z6Mk…"></label><p class="hint" id="tH"></p>
    <button class="btn" id="tGo">Adicionar à lista</button>`);
  $('#tGo').onclick=async()=>{
    const name=$('#tn').value.trim(),did=$('#td').value.trim(),H=$('#tH');
    if(!name)return shake($('#tnF'));
    try{await didToEdKey(did)}catch(e){H.textContent=e.message;H.classList.add('bad');return shake($('#tdF'))}
    if(did===ses.did||st.trust.some(t=>t.did===did)){H.textContent='Este DID já é confiável.';H.classList.add('bad');return}
    st.trust.push({name,did,at:Date.now()});await ato('confianca',`${name} adicionado aos emissores confiáveis`,did);await save();
    closeSheet();renderGov();toast('Emissor adicionado');
  };
};
$('#gTrust').onclick=async e=>{
  const b=e.target.closest('[data-untrust]');if(!b)return;
  const t=st.trust[+b.dataset.untrust];
  if(!await confirmSheet('Remover emissor',`Credenciais de ${esc(t.name)} deixam de ser aceitas aqui.`,'Remover',true))return;
  st.trust.splice(+b.dataset.untrust,1);await ato('confianca',`${t.name} removido dos emissores confiáveis`,t.did);await save();renderGov();toast('Emissor removido');
};
$('#gIssued').onclick=e=>{const b=e.target.closest('[data-iss]');if(b)showIssued(+b.dataset.iss,renderGov)};

boot();
