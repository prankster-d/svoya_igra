import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';

test('all game files are local and every regular category has five cards',()=>{
 const data=new URL('../data/',import.meta.url);
 const cards=JSON.parse(readFileSync(new URL('cards.json',data)));
 assert.equal(new Set(cards.map(c=>c.id)).size,cards.length);
 const images=new Set(),groups=new Map();
 for(const c of cards){
  assert.match(c.id,/^[A-Z]\d+$/);
  assert.ok(['main','winner','final','reserve'].includes(c.pool));
  assert.ok(c.question && c.category && (c.answer || c.effect));
  assert.ok(!Object.hasOwn(c,'source')&&!/https?:\/\//i.test(JSON.stringify(c)));
  if(c.pool==='main'){
   if(!groups.has(c.category))groups.set(c.category,[]);
   groups.get(c.category).push(c.points);
  }
  for(const f of [...c.images,...c.answerImages]){
   assert.match(f,/^images\/[A-Za-z0-9_-]+\.jpg$/);
   images.add(f.slice(7));
   assert.equal(readFileSync(new URL(f,data)).readUInt16BE(),0xffd8);
  }
 }
 assert.ok(groups.size>0);
 for(const row of groups.values())assert.deepEqual(row.sort((a,b)=>a-b),[100,200,300,400,500]);
 assert.deepEqual(new Set(readdirSync(new URL('images/',data))),images);
});

test('host entry, asset isolation, branding persistence and removal', async t=>{
 const storage=mkdtempSync(join(tmpdir(),'quiz-brand-'));
 let app,origin;
 async function start(){
  app=fork(new URL('../server.mjs',import.meta.url),[],{
   execArgv:[],env:{PORT:'0',BIND:'127.0.0.1',DATA_DIR:storage}
  });
  const [port]=await once(app,'message',{signal:AbortSignal.timeout(5000)});
  origin='http://127.0.0.1:'+port;
 }
 async function stop(){
  if(!app||app.exitCode!==null)return;
  const exited=once(app,'exit');
  app.kill();await exited;
 }
 t.after(async()=>{await stop();rmSync(storage,{recursive:true,force:true})});
 const get=path=>fetch(origin+path);
 const send=(path,body,cookie='',from=origin)=>fetch(origin+'/api/host/'+path,{
  method:'POST',headers:{origin:from,cookie,'content-type':'application/json'},body:JSON.stringify(body)
 });
 await start();
 for(const path of ['/','/host/','/host/host.js','/host/certificate.js','/host/certificate.svg','/app.js','/health'])assert.equal((await get(path)).status,200);
 for(const path of ['/server.mjs','/data/cards.json','/images/A01.jpg','/data/images/A01.jpg','/runtime/branding.json','/api/host/state']){
  assert.ok([401,404].includes((await get(path)).status));
 }
 const empty={name:'',logo:''};
 assert.deepEqual(await (await get('/api/branding')).json(),empty);
 assert.equal((await send('branding',empty)).status,401);
 assert.equal((await send('login',{},'','https://other.invalid')).status,403);
 const login=async()=> (await send('login',{})).headers.get('set-cookie').split(';')[0];
 const key=await login();
 for(const logo of ['https://other.invalid/','data:image/svg+xml;base64,AAAA','data:image/png;base64,AAAA'])
  assert.equal((await send('branding',{name:'test',logo},key)).status,400);
 const company={name:'Клуб',logo:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
 assert.deepEqual(await (await send('branding',company,key)).json(),company);
 await stop();await start();
 assert.deepEqual(await (await get('/api/branding')).json(),company);
 assert.equal((await send('branding',empty,key)).status,401);
 const fresh=await login();
 assert.deepEqual(await (await send('branding',empty,fresh)).json(),empty);
 assert.equal((await send('logout',{},fresh)).status,200);
 assert.equal((await send('branding',company,fresh)).status,401);
});
