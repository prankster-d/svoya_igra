import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('all categories, transition guards and reset', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-correct-'));
  let child, exited;
  t.after(async () => {
    child?.kill();
    await exited;
    rmSync(cwd, {recursive:true, force:true});
  });
  mkdirSync(join(cwd, 'data'));
  writeFileSync(join(cwd, 'data','cards.json'), readFileSync(new URL('../data/cards.json',import.meta.url)));
  writeFileSync(join(cwd, 'server.mjs'), source);
  child = fork(join(cwd, 'server.mjs'), [], {cwd, execArgv:[], env:{PORT:'0',BIND:'127.0.0.1'}});
  exited = once(child, 'exit');
  const [port] = await Promise.race([
    once(child, 'message', {signal:AbortSignal.timeout(5000)}),
    exited.then(([code]) => { throw Error('Server exited before startup: '+code); })
  ]);
  const origin='http://127.0.0.1:'+port;
  async function request(path, cookie, body) {
    const res = await fetch('http://127.0.0.1:'+port+'/api/'+path, {
      method:body ? 'POST' : 'GET', redirect:'error', signal:AbortSignal.timeout(5000),
      headers:{origin, 'content-type':'application/json', ...(cookie && {cookie})},
      body:JSON.stringify(body)
    });
    return {status:res.status, data:await res.json(), cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  async function ok(...args) {
    const result = await request(...args);
    assert.equal(result.status, 200, args[0]+': '+result.data.error);
    return result;
  }
  const host = (await ok('host/login', null, {})).cookie;
  const players = await Promise.all(Array.from({length:2}, async (_, i) => {
    const name = 'Игрок '+i;
    const {cookie, data} = await ok('join', null, {name});
    return {cookie, id:data.me, name};
  }));
  assert.equal(new Set(players.map(p => p.id)).size, players.length);
  const hostState = async () => (await ok('host/state', host)).data;

  async function act(action,fields={},expected=200){
    const before=await hostState();
    const body={revision:before.revision,action,...fields};
    const r=await request('host/action',host,body);
    assert.equal(r.status,expected,action);
    if(expected!==200)assert.deepEqual(await hostState(),before);
    return r.data;
  }
  const names=(await hostState()).stage.available;
  const seen=new Set();
  const sourceCards=JSON.parse(readFileSync(new URL('../data/cards.json',import.meta.url)));
  assert.equal(names.length,new Set(sourceCards.filter(c=>c.pool==='main').map(c=>c.category)).size);
  const tally={};
  for(const [i,category] of names.entries()){
    await act('prepare',{number:i+2},400);
    const pick=await act('prepare',{number:i+1});
    assert.deepEqual(pick.stage.available,names.slice(i));
    if(i)await act('toggle',{category:names[i-1]},400);
    await act('start',{},400);
    await act('toggle',{category});
    const {board}=await act('start');
    assert.equal(board.length,pick.stage.counts[category]);
    await act('toggle',{category},400);
    for(const [j,{id}] of board.entries()){
      assert.ok(!seen.has(id));seen.add(id);
      const card=sourceCards.find(c=>c.id===id);
      tally[card.kind]=(tally[card.kind]||0)+1;
      const opened=await act('open',{id}),q=opened.current;
      assert.equal(q.question,card.question);
      assert.equal(q.answer,card.answer);
      assert.equal(q.images.length,card.images.length);
      assert.equal(q.answerImages.length,card.answerImages.length);
      await act('close',{},400);
      const [a,b]=players;
      const state=async p=>(await ok('state',p.cookie)).data;
      const view=await state(a);
      assert.equal(view.current.answer,null);
      assert.ok(!view.current.source);
      if(q.pending)assert.ok(!view.current.question&&!view.current.images.length);
      let shown;
      if(q.kind==='secret'){
        const stake=q.allIn?Math.abs(view.players.find(p=>p.id===a.id).score):q.stakes[0]??100;
        const dealt=await act('assign',{playerId:a.id,stake});
        assert.equal(dealt.current.winner.id,a.id);
        assert.equal((await request('buzz',b.cookie,{round:q.round})).status,409);
        shown=await act('score',{playerId:a.id,delta:stake,round:q.round,correct:true});
      }else if(q.kind==='modifier'&&q.rule.mode!=='manual'){
        const ranks=view.players.slice().sort((x,y)=>x.score-y.score);
        let playerId=a.id,targetId=b.id;
        if(['C59','H71','J79'].includes(id)){playerId=ranks[0].id;targetId=ranks.at(-1).id}
        if(id==='D69'){playerId=ranks.at(-1).id;targetId=ranks[0].id}
        if(q.rule.buzz)await ok('buzz',a.cookie,{round:q.round});
        if(q.pass)await act('assign',{playerId});
        const fields={playerId,targetId,amount:q.rule.options[0]??(id==='F76'?1:100)};
        shown=await act('apply',fields);
        assert.ok(shown.current.resolved);
        await act('apply',fields,400);
      }else{
        if(q.kind==='final')await act('begin');
        if(q.extraHint)await act('hint');
        if(q.preview){
          assert.notEqual(view.current.question,card.question);
          assert.ok(!view.current.canBuzz&&view.current.images.length);
          await act('begin');
          const after=await state(b);
          assert.equal(after.current.images.length,0);
          assert.equal(after.current.question,card.question);
        }
        shown=await act('show');
      }
      assert.equal(shown.stage.phase,j===board.length-1?'finished':'playing');
      assert.equal((await state(b)).current.answer,card.answer);
      await act('prepare',{number:i+2},400);
      await act('close');
      await act('open',{id},400);
    }
  }
  assert.equal(seen.size,sourceCards.filter(c=>c.pool==='main').length);
  await act('prepare',{number:names.length+1},400);
  console.log(tally);
  const clean=await act('reset');
  assert.deepEqual(clean.stage.available,names);
  assert.equal(clean.stage.phase,'lobby');
});
