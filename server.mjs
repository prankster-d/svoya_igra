import http from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
process.chdir(import.meta.dirname);
const port=Number(process.env.PORT ?? 8080);
const publicOrigin=process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
function sameOrigin(req){
 const origin=req.headers.origin;
 return publicOrigin ? origin===publicOrigin :
  origin==='http://'+req.headers.host || origin==='https://'+req.headers.host;
}
function cookieOptions(req){
 return '; Path=/; HttpOnly; SameSite=Strict'+(req.headers.origin?.startsWith('https://')?'; Secure':'');
}
const cards=JSON.parse(fs.readFileSync('data/cards.json'));
const byId=new Map(cards.map(c=>[c.id,c]));
const rules=new Map();
function rule(ids,mode,amount=0,options=[]){
 for(const id of ids.split(' '))rules.set(id,{mode,amount,options,buzz:/первым нажать/i.test(byId.get(id)?.condition||'')});
}
rule('A46 E41 F38 G36 I43 J69 L54','invert');
rule('A48 L38','fixed',1000);
rule('A56 B59','fixed',-1000);
rule('H48','fixed',500);
rule('C42','fixed',-500);
rule('J75','fixed',1500);
rule('L73','fixed',-2000);
rule('A66 C59 G56 H71 I55 J79 K41 L37','transfer',1000);
rule('A79 E73','transfer',2000);
rule('D36 J40','transfer',500);
rule('B86 C45 D69 E52 F50 G52 H61 I71 K40','swap');
rule('B34','pair',1000,[-1000,1000]);
rule('A85','choice',3000,[3000,0]);
rule('G65','choice',2000,[2000,-1000]);
rule('L78','choice',2000,[2000,0]);
rule('D61 H64 J67','free');
rule('B47','manual');
rule('F76','roulette',2000);
rule('D74','threshold');
rule('I59','half');
rule('E45 G78 K61 K87','bonus');
rule('H77','bonus',1200);
for(const c of cards)if(c.kind==='modifier'&&!rules.has(c.id))throw Error('Missing modifier '+c.id);
const bonuses={E45:'Приблизительный ответ',H77:'Приблизительный ответ',G78:'Отвечать только неправильно',K61:'Отвечать только неправильно',K87:'Одна подсказка ведущей'};
function bonus(p){return (p?.perks||[]).map(id=>bonuses[id]).join(' · ')}
function stakes(c){
 const text=c.condition||'';
 const pair=text.match(/На выбор (\d+) или (\d+)/i);
 const fixed=text.match(/ставка (?:— )?(\d+) бал/i)||c.effect?.match(/игрок получает (\d+) бал/i);
 return pair?pair.slice(1).map(Number):fixed?[Number(fixed[1])]:text.includes('Помимо ставок')?[100,500,1000]:[];
}
function specialPass(){return active?.kind==='modifier'&&/с секретом/i.test(active.condition)}
function reward(){return race.stake??({D03:1000,D48:1000,B54:active.points+4000,E15:active.points+2000}[active.id]??active.points)}
function isPending(){
 return !shown && (specialPass()&&!race.order.size || active.kind==='secret'&&race.stake==null || active.kind==='final'&&!race.begun);
}
function memoryCard(){return /^C6[4-8]$/.test(active?.id)}
function preview(){return memoryCard()&&!race.begun&&!shown}
function accepting(){
 if(!active||active.pool==="winner"||shown||preview()||race.order.size)return false;
 return !active.kind||active.kind==='normal'||active.kind==='modifier'&&rules.get(active.id).buzz;
}
function fileMap(privileged){
 const media=new Map();
 if(!active||!privileged&&isPending())return media;
 if(!privileged&&memoryCard()&&race.begun&&!shown)return media;
 let files=active.images||[active.image].filter(Boolean);
 if(hints.has(active.id)&&!race.hint&&!privileged&&!shown)files=files.slice(0,1);
 const base='/api/image?id='+active.id;
 files.forEach((file,i)=>media.set(base+(i?'&i='+i:''),file));
 if(privileged||shown)(active.answerImages||[]).forEach((file,i)=>media.set(base+'&answer='+i,file));
 return media;
}
function onlinePlayer(id){return [...sessions.values()].find(p=>p.id===id&&online(p,Date.now()))}
function applyModifier({playerId,targetId,amount}){
 const {mode,amount:value,options,buzz}=rules.get(active.id);
 const p=onlinePlayer(playerId), other=onlinePlayer(targetId);
 if(!p||(buzz||specialPass())&&race.order.values().next().value!==p.id)return 'Выбери получателя модификатора.';
 if(['swap','transfer','pair'].includes(mode)&&(!other||p===other))return 'Выбери другого игрока.';
 if(options.length&&!options.includes(amount))return 'Выбери исход.';
 const members=[...sessions.values()].filter(x=>online(x,Date.now()));
 const low=Math.min(...members.map(x=>x.score)),high=Math.max(...members.map(x=>x.score));
 let a=p.score,b=other?.score,detail='',two=false;
 switch(mode){
 case 'fixed': a+=value;break;
 case 'invert': a=-a;break;
 case 'threshold': a+=a>5000?-1000:a<5000?2000:0;break;
 case 'half': a/=2;break;
 case 'free':
  if(!Number.isInteger(amount)||amount<0||amount>10000000)return 'Укажи сумму от 0 до 10 000 000.';
  a+=amount;break;
 case 'choice': a+=amount;break;
 case 'pair': a+=amount;if(amount>0){b+=amount;two=true}break;
 case 'swap':
  if(active.id==='D69'&&b!==low)return 'Выбери игрока на последнем месте.';
  [a,b]=[b,a];two=true;break;
 case 'transfer':{
  const reverse=['H71','J79'].includes(active.id)&&a===high;
  if(['H71','J79','C59'].includes(active.id)&&b!==(reverse?low:high))return reverse?'Выбери отстающего.':'Выбери лидера.';
  a+=reverse?-value:value;b+=reverse?value:-value;two=true;break;
 }
 case 'roulette':{
  if(![0,1].includes(amount))return 'Выбери цвет.';
  const color=randomBytes(1)[0]%2;
  detail=(color?'Чёрное':'Красное')+' · ';
  a+=amount===color?value:-value;break;
 }
 case 'bonus': a+=value;detail=bonuses[active.id]+' · ';break;
 default:return 'Внеси суммы вручную и заверши ход.';
 }
 if(Math.abs(a)>10000000||two&&Math.abs(b)>10000000)return 'Слишком большой счёт.';
 if(mode==='bonus')p.perks=[...new Set([...(p.perks||[]),active.id])];
 const result=(player,n)=>player.name+' '+player.score+' → '+n;
 race.outcome=detail+result(p,a)+(two?' · '+result(other,b):'');
 setScore(p,a);if(two)setScore(other,b);
 race.resolved=true;
 reveal();
}

const winners=new Map(cards.filter(c=>c.pool==="winner").map(c=>[c.id,c]));
const extras=new Map(cards.filter(c=>['reserve','final'].includes(c.pool)).map(c=>[c.id,c]));
const championCards=new Map(cards.filter(c=>c.pool==='winner'||c.pool==='reserve').map(c=>[c.id,c]));
function eligible(id){return !race?.finalists||race.finalists.includes(id)}
const playedExtras=new Set();
const hints=new Set(['B37','G29','G76']);
const catalog=new Map();
for(const {id,category,points} of cards){
 if(extras.has(id)||winners.has(id))continue;
 if(!catalog.has(category))catalog.set(category,[]);
 catalog.get(category).push({id,category,points,label:byId.get(id).label??String(points)});
}
for(const group of catalog.values()) group.sort((a,b)=>a.points-b.points);
const counts=Object.fromEntries(Array.from(catalog,([key,group])=>[key,group.length]));
function initialStage(){
 return {counts,number:0,phase:'lobby',available:[...catalog.keys()],selected:[]};
}
let stage=initialStage(),board=[];
function prepare(number){
 for(const p of sessions.values()) p.perks=p.perks?.filter(id=>!['E45','H77'].includes(id));
 stage={counts,number,phase:'selecting',available:stage.available,selected:[]};
 board=[];
}
function start(){
 const selected=new Set(stage.selected);
 board=stage.selected.flatMap(key=>catalog.get(key).map(card=>({...card,used:false})));
 stage.available=stage.available.filter(key=>!selected.has(key));
 stage.phase='playing';
}
function reveal(){
 shown=true;
 if(extras.has(active.id)||winners.has(active.id)){playedExtras.add(active.id);return}
 board.find(card=>card.id===active.id).used=true;
 // Keep the final answer visible until the host dismisses it.
 if(board.every(card=>card.used))stage.phase='finished';
}
const sessions=new Map();
const cookie='quiz_player';
let active=null,shown=false,race=null,version=0;
const streams=new Set();
function setScore(p,score){
 p.score=score;
 if(score>=100)p.reached100=true;
}
function beginRace(){
 let seed;
 do {seed=randomBytes(4).readUInt32BE()} while(seed===race?.seed);
 race={openedAtMs:performance.now(),buzzes:[],round:randomUUID(),seed,startedAt:Math.max(Date.now(),(race?.startedAt??0)+1),answeredIds:[],allMissed:false,correctId:null,order:new Set()};
}
function push(client){
 const {res,key,host}=client;
 if(res.writableEnded||res.destroyed||res.writableLength>262144||
    (host ? !(authKeys.get(key)>Date.now()) : !activePlayer(key))){
  streams.delete(client);res.end();return;
 }
 const data=host ? String(version) : JSON.stringify(snapshot(sessions.get(key)));
 res.write('data: '+data+'\n\n');
}
function broadcast(){
 version++;
 for(const client of streams)push(client);
}
function subscribe(res,key,host,error){
 if(!key)return error(401,'Войди в комнату');
 if(streams.size>=220||[...streams].filter(x=>x.key===key).length>=3)return error(429,'Много подключений');
 res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
 const client={res,key,host};
 streams.add(client);
 const member=host?null:sessions.get(key);
 if(member){member.connections++;touch(member)}
 res.once('close',()=>{
  streams.delete(client);
  if(member&&!client.detached){
   member.connections--;
   member.last=Date.now();
  }
 });
 push(client);
}
setInterval(()=>{
 for(const c of streams){
  if(c.res.writableLength>262144 || (c.host ? !(authKeys.get(c.key)>Date.now()) : !activePlayer(c.key))){
   c.res.end();streams.delete(c);
  }else c.res.write(': keepalive\n\n');
 }
},12000).unref();
const presenceWindow=6500;
function activePlayer(key){
 const p=sessions.get(key);
 return p?.left?null:p;
}
function online(p,now){return !p.left&&(p.connections>0 || now-p.last<presenceWindow)}
function touch(p){
 p.last=Date.now();
 if(p.offline){p.offline=false;broadcast()}
}
function dropStreams(key,p){
 for(const client of streams)if(!client.host&&client.key===key){
  client.detached=true;
  streams.delete(client);
  client.res.end();
 }
 p.connections=0;
}
function restartBuzz(){
 race.round=randomUUID();
 race.startedAt=Math.max(Date.now(),race.startedAt+1);
}
function releaseTurn(p){
 if(!active||shown||!race.order.delete(p.id))return;
 if(active.kind==='secret')delete race.stake;
 else if(accepting())restartBuzz();
}
function refreshPresence(){
 const now=Date.now();
 let changed=false;
 for(const p of sessions.values()){
  if(p.offline||online(p,now))continue;
  changed=true;
  p.offline=true;
  releaseTurn(p);
 }
 if(!changed)return;
 if(active&&!shown&&accepting()&&race.answeredIds.length){
  const remaining=[...sessions.values()].filter(p=>online(p,now)&&eligible(p.id));
  if(remaining.length&&remaining.every(p=>race.answeredIds.includes(p.id))){
   race.allMissed=true;
   reveal();
  }
 }
 broadcast();
}
setInterval(refreshPresence,250).unref();
function snapshot(me){
 const now=Date.now();
 const players=[];
 for(const p of sessions.values()){
  const present=online(p,now);
  if(!present&&(me.id===null||!p.reached100))continue;
  players.push({id:p.id,name:p.name,score:p.score,online:present,bonus:present?bonus(p):'',
   ...(me.id===null?{perks:(p.perks||[]).map(id=>({id,name:bonuses[id]}))}:{})});
 }
 let current=null;
 if(active&&(active.pool!=="winner"||me.id===null||race.recipientId===me.id)){
  const {id,category,points,question,answer,image}=active;
  const {order,correctId,openedAtMs,buzzes,...timing}=race;
  const present=new Map(players.filter(p=>p.online).map(({id,name})=>[id,{id,name}]));
  // Keep each accepted click until the card closes, private to the host.
  const history=[];
  if(me.id===null)for(const {id,elapsedMs} of buzzes){
   const person=present.get(id);
   if(!person)continue;
   person.elapsedMs=elapsedMs;
   history.push({...person});
  }
  const queue=Array.from(order,id=>present.get(id)).filter(Boolean);
  const position=queue.findIndex(p=>p.id===me.id)+1;
  const host=me.id===null,kind=active.kind||'normal';
  const rule=rules.get(id),pending=isPending();
  const hidden=!host&&(pending||rule?.buzz&&!shown&&!order.size);
  const links=Array.from(fileMap(host).keys());
  const images=links.filter(x=>!x.includes('&answer='));
  const answerImages=links.filter(x=>x.includes('&answer='));
  current={...timing,missed:race.answeredIds,correct:present.get(correctId)??null,winner:queue[0]??null,
   ...(host?{queue,buzzes:history,rule,stakes:stakes(active),allIn:/ва-банк/i.test(active.condition||''),extraHint:hints.has(id)&&!race.hint&&!shown}:{position:position||null}),
   id,category:active.pool==="winner"?"":category,kind,pending,pool:active.pool||'main',pass:specialPass(),canBuzz:accepting()&&eligible(me.id)&&!race.answeredIds.includes(me.id),revealed:shown,resolved:!!race.resolved,
   preview:preview(),label:race.stake!=null?String(race.stake):active.label??String(points),
   points:race.stake??(id==='D03'?1000:points),reward:reward(),noRisk:id==='D03',bonus:bonus(me),
   question:!host&&preview()?'Запомни фотографию':hidden?(kind==='modifier'&&!pending?'Модификатор':''):question,
   condition:id==='D71'?'':!host&&hidden&&kind==='modifier'?'Первым нажать кнопку.':active.condition||'',
   effect:hidden?'':active.effect||'',answer:shown?answer:null,
   image:images[0]||null,images,answerImages};

 }
 return {me:me.id,players,stage,board,current,version,serverTime:Date.now()};
}
function prune(){
 for(const [key,p] of sessions)if(!p.reached100&&!p.connections&&Date.now()-p.last>21600000)sessions.delete(key);
}
setInterval(prune,60000).unref();
const authCookie='quiz_host';
const authKeys=new Map();
let revision=0;
function validHost(req){
 const token=(req.headers.cookie||'').split(/; */).find(v=>v.startsWith(authCookie+'='))?.slice(authCookie.length+1);
 return authKeys.get(token)>Date.now()?token:null;
}
function hostSnapshot(){
 const {players,board,current}=snapshot({id:null});
 if(current){current.answer=active.answer;current.revealed=shown}
 // Keep the final score available when a ranked player leaves before the award.
 const now=Date.now();
 const certificatePlayers=Array.from(sessions.values())
  .filter(p=>online(p,now)||p.reached100)
  .map(({id,name,score})=>({id,name,score}));
 return {players,certificatePlayers,stage,board,current,revision,
  championQuestions:Array.from(championCards.values(),({id,question,answer,category,label,points,pool,kind})=>({
   id,question,answer,category,label,points,pool,kind,used:playedExtras.has(id)
  })),
  winnerQuestions:Array.from(winners.values(),({id,question,answer})=>({id,question,answer,used:playedExtras.has(id)})),
  extras:Array.from(extras.values(),({id,pool,category,label})=>({
  id,pool,category,label,used:playedExtras.has(id)
 }))};
}
async function host(req,res,reply,error){
 const route=req.url.slice('/api/host/'.length);
 if(req.method==='GET'&&route==='events')return subscribe(res,validHost(req),true,error);
 if(req.method==='GET'&&route==='state')return validHost(req)?reply(200,hostSnapshot()):error(401,'Войди как ведущая');
 if(req.method!=='POST'||!['login','logout','action','branding'].includes(route))return error(404,'Нет такого запроса');
 if(!sameOrigin(req)||req.headers['content-type']?.split(';')[0]!=='application/json')return error(403,'Доступ запрещён');
 if(route==='branding'&&!validHost(req))return error(401,'Войди как ведущая');
 let raw='',body;
 req.setEncoding('utf8');
 for await(const part of req){raw+=part;if(raw.length>(route==='branding'?282000:route==='action'?5120:512))return error(400,'Слишком длинный запрос')}
 try{body=JSON.parse(raw)}catch{return error(400,'Некорректный запрос')}
 if(!body||typeof body!=='object')return error(400,'Некорректный запрос');
 if(route==='login'){
  if(validHost(req))return reply(200,hostSnapshot());
  if(authKeys.size>=8)authKeys.delete(authKeys.keys().next().value);
  const token=randomBytes(32).toString('hex');
  authKeys.set(token,Date.now()+12*3600000);
  res.setHeader('Set-Cookie',authCookie+'='+token+cookieOptions(req));
  return reply(200,hostSnapshot());
 }
 const token=validHost(req);
 if(!token)return error(401,'Войди как ведущая');
 refreshPresence();
 if(route==='branding'){
  const settings=validateBrand(body);
  if(!settings)return error(400,'Проверь название и логотип.');
  try{
   fs.mkdirSync(storage,{recursive:true});
   const temp=path.join(storage,'branding.tmp');
   fs.writeFileSync(temp,JSON.stringify(settings),{mode:0o600});
   fs.renameSync(temp,brandFile);
   branding=settings;
   return reply(200,branding);
  }catch{return error(500,'Не удалось сохранить оформление. Проверь права на папку данных.')}
 }
 if(route==='logout'){
  authKeys.delete(token);
  res.setHeader('Set-Cookie',authCookie+'='+cookieOptions(req)+'; Max-Age=0');
  return reply(200,{ok:true});
 }
 if(body.revision!==revision)return error(409,'Поле обновилось. Повтори действие.');
 const {action,id,playerId,delta}=body;
 if(action==='prepare'&&!active&&['lobby','finished'].includes(stage.phase)&&stage.available.length&&body.number===stage.number+1){
  prepare(body.number);
 }else if(action==='toggle'&&stage.phase==='selecting'&&stage.available.includes(body.category)){
  const index=stage.selected.indexOf(body.category);
  if(index===-1)stage.selected.push(body.category);
  else stage.selected.splice(index,1);
 }else if(action==='start'&&stage.phase==='selecting'&&stage.selected.length){
  start();
 }else if(action==='champions'&&!active&&championCards.has(id)&&!playedExtras.has(id)){
  const ids=body.playerIds;
  if(!Array.isArray(ids)||!ids.length||ids.length>100||new Set(ids).size!==ids.length||
     !ids.every(key=>typeof key==='string'&&onlinePlayer(key)))
   return error(400,'Выбери финалистов в сети.');
  active={...championCards.get(id),pool:'champions'};
  shown=false;beginRace();race.finalists=ids;
 }else if(action==='winner'&&!active&&winners.has(id)&&!playedExtras.has(id)){
  const recipient=onlinePlayer(playerId);
  if(!recipient)return error(400,'Выбери победителя в сети.');
  active=winners.get(id);shown=false;beginRace();
  race.recipientId=recipient.id;
  race.recipientName=recipient.name;
 }else if(action==='extra'&&!active&&stage.phase!=='selecting'&&extras.has(id)&&!playedExtras.has(id)){
  active=extras.get(id);shown=false;beginRace();
 }else if(action==='open'&&stage.phase==='playing'&&!active&&board.some(x=>x.id===id&&!x.used)){
  active=byId.get(id);shown=false;beginRace();
 }else if(action==='show'&&active&&!shown){
  reveal();
 }else if(action==='close'&&active&&shown){
  active=null;shown=false;
 }else if(action==='reset'){
  playedExtras.clear();
  active=null;shown=false;race=null;board=[];stage=initialStage();
  for(const [key,p] of sessions){
   if(p.offline){sessions.delete(key);continue}
   p.score=0;p.perks=[];p.reached100=false;
  }
 }else if(action==='assign'&&specialPass()&&isPending()){
  const p=onlinePlayer(playerId);
  if(!p)return error(400,'Выбери игрока в сети.');
  race.order=new Set([p.id]);
 }else if(action==='assign'&&active?.kind==='secret'&&isPending()){
  const p=onlinePlayer(playerId),v=body.stake,allowed=stakes(active),cond=active.condition;
  if(!p)return error(400,'Выбери игрока в сети.');
  if(!Number.isFinite(v)||v<0||(!v&&!/ва-банк/i.test(cond))||v>10000000||(/ва-банк/i.test(cond)?v!==Math.abs(p.score):!Number.isInteger(v))||
   (allowed.length&&!allowed.includes(v))||cond.includes('от 100 до 500')&&(v<100||v>500)||
   cond.includes('Максимум — 1400')&&v>1400)return error(400,'Проверь ставку по условиям вопроса.');
  race.stake=v;race.order=new Set([p.id]);
 }else if(action==='begin'&&(preview()||active?.kind==='final'&&isPending())){
  // Exclude the memory photo preview from the response time.
  if(preview())race.openedAtMs=performance.now();
  race.begun=true;
 }else if(action==='hint'&&hints.has(active?.id)&&!shown&&!race.hint){
  race.hint=true;
 }else if(action==='apply'&&active?.kind==='modifier'&&!shown){
  const message=applyModifier(body);
  if(message)return error(400,message);
 }else if(action==='adjust'&&active&&active.pool!=='winner'){
  const p=onlinePlayer(playerId);
  if(!p||!Number.isInteger(delta)||!delta||Math.abs(delta)>10000000||Math.abs(p.score+delta)>10000000)return error(400,'Проверь игрока и сумму.');
  setScore(p,p.score+delta);
 }else if(action==='clearBonus'&&onlinePlayer(playerId)?.perks?.length){
  const p=onlinePlayer(playerId);if(p)p.perks=p.perks.filter(id=>id!==body.perkId);
 }else if(action==='score'){
  if(!active||shown||(body.round!==undefined&&body.round!==race.round))
   return error(409,'Вопрос уже изменился.');
  if(preview()||isPending()||['modifier','final'].includes(active.kind))return error(409,'Сначала разыграй карточку.');
  const price=race.stake??(active.id==='D03'?1000:active.points);
  if(!Number.isFinite(delta)||Math.abs(delta)!==price||(!price&&typeof body.correct!=='boolean'))
   return error(400,'Сумма должна совпадать со стоимостью вопроса.');
  // Recheck who's first online at the instant the host decision is committed.
  const view=snapshot({id:null});
  const first=view.current.winner;
  if(!first||first.id!==playerId)return error(409,'Сейчас отвечает другой игрок.');
  const p=[...sessions.values()].find(player=>player.id===first.id);
  const missed=delta<0||(!price&&!body.correct);
  if(missed){
   race.order.delete(p.id);
   race.answeredIds.push(p.id);
   // Players who have not pressed the button still have a chance to answer.
   if(active.kind==='secret'||view.players.every(player=>!eligible(player.id)||race.answeredIds.includes(player.id))){
    race.allMissed=true;
    race.order.clear();
    reveal();
   }else restartBuzz();
  }else{
   reveal();
   race.correctId=p.id;
   race.order=new Set([p.id]);
  }
  if(!(missed&&active.id==='D03'))setScore(p,p.score+(missed?delta:reward()));
 }else return error(400,'Действие недоступно');
 revision++;broadcast();
 return reply(200,hostSnapshot());
}

const storage=path.resolve(process.env.DATA_DIR || 'runtime');
const brandFile=path.join(storage,'branding.json');
function validateBrand({name,logo}){
 if(typeof name!=='string'||name.length>80||/[\x00-\x1f\x7f]/.test(name)||typeof logo!=='string')return null;
 if(logo){
  const prefix='data:image/png;base64,';
  if(!logo.startsWith(prefix)||logo.length>280000)return null;
  const encoded=logo.slice(prefix.length);
  const data=Buffer.from(encoded,'base64');
  if(data.length>204800||data.length<45||data.toString('base64')!==encoded||
    data.subarray(0,16).toString('hex')!=='89504e470d0a1a0a0000000d49484452'||
    data.subarray(-12).toString('hex')!=='0000000049454e44ae426082')return null;
  for(const offset of [16,20]){
   const side=data.readUInt32BE(offset);
   if(!side||side>2048)return null;
  }
 }
 return {name:name.trim(),logo};
}
let branding={name:'',logo:''};
if(fs.existsSync(brandFile)){
 branding=validateBrand(JSON.parse(fs.readFileSync(brandFile,'utf8')));
 if(!branding)throw Error('Invalid branding.json');
}
const assets=new Map([
 ['/', 'web/index.html'], ['/index.html','web/index.html'], ['/app.js','web/app.js'],
 ['/chase.js','web/chase.js'], ['/style.css','web/style.css'],
 ['/host/','host/index.html'], ['/host/index.html','host/index.html'],
 ['/host/certificate.js','host/certificate.js'], ['/host/certificate.svg','host/certificate.svg'],
 ['/host/host.js','host/host.js'], ['/host/host.css','host/host.css']
]);
const contentTypes={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
async function request(req,res){
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

 res.setHeader('Cache-Control','no-store');
 const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data))};
 const error=(status,message)=>reply(status,{error:message});
 if(req.url==='/health'&&req.method==='GET')return reply(200,{ready:true});
 if(req.headers.origin && !sameOrigin(req))return error(403,'Доступ запрещён');
 if(req.method==='GET'||req.method==='HEAD'){
  const url=req.url.split('?')[0];
  if(url==='/host'){res.writeHead(308,{Location:'/host/'});return res.end()}
  if(url==='/api/branding')return reply(200,branding);
  const asset=assets.get(url);
  if(asset){
   res.writeHead(200,{'Content-Type':contentTypes[path.extname(asset)]+'; charset=utf-8'});
   return res.end(fs.readFileSync(asset));
  }
 }
 refreshPresence();
 if(req.url.startsWith('/api/host/'))return host(req,res,reply,error);
 const key=(req.headers.cookie||'').split(/; */).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
 let player=activePlayer(key);
 if(req.url==='/api/events'&&req.method==='GET')return subscribe(res,player&&key,false,error);
 if(req.url==='/api/leave'&&req.method==='POST'){
  if(!sameOrigin(req)||req.headers['content-type']?.split(';')[0]!=='application/json')return error(403,'Доступ запрещён');
  if(!player)return error(401,'Войди в комнату');
  req.resume();
  player.left=true;
  player.epoch++;
  player.last=Date.now();
  dropStreams(key,player);
  releaseTurn(player);
  refreshPresence();
  return reply(200,{ok:true});
 }
 if(req.url==='/api/buzz'&&req.method==='POST'){
  if(!player)return error(401,'Войди в комнату');
  const epoch=player.epoch;
  if(!sameOrigin(req)||req.headers['content-type']?.split(';')[0]!=='application/json')return error(403,'Доступ запрещён');
  let raw='',body;
  req.setEncoding('utf8');
  for await(const part of req){raw+=part;if(raw.length>150)return error(400,'Некорректный запрос')}
  try{body=JSON.parse(raw)}catch{return error(400,'Некорректный запрос')}
  // No async boundary between checking eligibility and reserving the answer.
  if(activePlayer(key)!==player||epoch!==player.epoch)return error(401,'Войди в комнату');
  refreshPresence();
  touch(player);
  if(!accepting()||!race||!eligible(player.id)||body?.round!==race.round||race.answeredIds.includes(player.id)||race.order.has(player.id))
   return reply(409,snapshot(player));
  race.buzzes.push({id:player.id,elapsedMs:Math.round(performance.now()-race.openedAtMs)});
  race.order.add(player.id);
  broadcast();
  return reply(200,snapshot(player));
 }
 if(req.url==='/api/join'&&req.method==='POST'){
  if(!sameOrigin(req)||req.headers['content-type']?.split(';')[0]!=='application/json')return error(403,'Доступ запрещён');
  let text='';
  req.setEncoding('utf8');
  for await(const part of req){text+=part;if(text.length>512)return error(413,'Слишком длинное имя')}
  let body;
  try{body=JSON.parse(text)}catch{return error(400,'Проверь имя')}
  if(typeof body?.name!=='string'||Object.keys(body).length!==1)return error(400,'Проверь имя');
  const name=body.name.normalize('NFC').trim().replace(/ +/g,' ');
  if(name.length>24||!/[\p{L}\p{N}]/u.test(name)||!/^[\p{L}\p{M}\p{N} ._'’\-]+$/u.test(name))return error(400,'Введи имя буквами или цифрами, до 24 символов');
  refreshPresence();
  prune();
  player=sessions.get(key);
  if(player){
   if(player.name.toLowerCase()!==name.toLowerCase())return error(409,'Введи имя, с которым ты вошёл в игру.');
   player.left=false;
  }else{
   if([...sessions.values()].some(p=>p.name.toLowerCase()===name.toLowerCase()))return error(409,'Это имя уже занято');
   if(sessions.size>=100)return error(503,'В комнате нет мест');
   const secret=randomBytes(32).toString('hex');
   player={id:randomUUID(),name,score:0,last:Date.now(),connections:0,epoch:0};
   sessions.set(secret,player);broadcast();
   res.setHeader('Set-Cookie',cookie+'='+secret+cookieOptions(req));
  }
 }else if(req.method!=='GET'||(req.url!=='/api/state'&&!req.url.startsWith('/api/image?')))return error(404,'Нет такого запроса');
 if(!player&&!(req.url.startsWith('/api/image?')&&validHost(req)))return error(401,'Войди в комнату');
 if(req.url.startsWith('/api/image?')){
  const privileged=!!validHost(req);
  if(active?.pool==='winner'&&!privileged&&player?.id!==race.recipientId)return error(404,'Нет изображения');
  const file=fileMap(privileged).get(req.url);
  if(!file)return error(404,'Нет изображения');
  const data=fs.readFileSync(path.join('data',file));
  res.writeHead(200,{'Content-Type':'image/jpeg'});return res.end(data);
 }
 touch(player);
 reply(200,snapshot(player));
}
const server=http.createServer({requestTimeout:8000,headersTimeout:5000,maxHeaderSize:8192},(req,res)=>request(req,res).catch(()=>res.destroy()));
server.maxConnections=480;
server.listen(port,process.env.BIND || '0.0.0.0',()=>{
 const bound=server.address().port;
 if(process.send)process.send(bound);
 else console.log('Игра запущена на порту '+bound+'.');
});
