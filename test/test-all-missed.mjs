import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('only the last online miss reveals the answer to every player', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-all-missed-'));
  let child, exited;
  t.after(async () => {
    child?.kill();
    await exited;
    rmSync(cwd, {recursive:true, force:true});
  });
  mkdirSync(join(cwd, 'data'));
  writeFileSync(join(cwd, 'data','cards.json'), JSON.stringify([1,2,3].map(id => ({
    id, category:'Test', points:id*100, question:'Q'+id, answer:'A'+id
  }))));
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
  const players = await Promise.all(Array.from({length:3}, async (_, i) => {
    const name = 'Игрок '+i;
    const {cookie, data} = await ok('join', null, {name});
    return {cookie, id:data.me, name};
  }));
  assert.equal(new Set(players.map(p => p.id)).size, players.length);
  const hostState = async () => (await ok('host/state', host)).data;
  async function act(action, fields = {}) {
    const {revision} = await hostState();
    return (await ok('host/action', host, {action, revision, ...fields})).data;
  }
  async function subscribe({cookie}) {
    const res = await fetch('http://127.0.0.1:'+port+'/api/events', {
      headers:{origin,cookie}, redirect:'error', signal:AbortSignal.timeout(5000)
    });
    assert.equal(res.status, 200);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    t.after(() => reader.cancel().catch(() => {}));
    let pending = '';
    return async () => {
      while (!pending.includes('\n\n')) {
        const {done,value} = await reader.read();
        assert.equal(done, false, 'player stream closed early');
        pending += value;
      }
      const end = pending.indexOf('\n\n');
      const event = pending.slice(0,end);
      pending = pending.slice(end+2);
      assert.ok(event.startsWith('data: '));
      return JSON.parse(event.slice(6));
    };
  }
  await act('prepare', {number:1});
  await act('toggle', {category:'Test'});
  await act('start');
  const streams = await Promise.all(players.map(subscribe));
  const scores = players.map(() => 0);
  const missed = [];
  async function check(id, revealed, first = null) {
    const events = await Promise.all(streams.map(next => next()));
    const reads = await Promise.all(players.map(async p => (await ok('state', p.cookie)).data));
    const state = await hostState();
    if (id) {
      assert.equal(state.current.revealed, revealed);
      assert.equal(state.current.answer, 'A'+id);
    }
    for (const [i,player] of players.entries()) {
      for (const snapshot of [events[i], reads[i]]) {
        assert.equal(snapshot.me, player.id);
        if (id) assert.equal(snapshot.current.answer, revealed ? 'A'+id : null);
      }
    }
    for (const snapshot of [state, ...events, ...reads]) {
      assert.deepEqual(players.map(p => snapshot.players.find(x => x.id===p.id).score), scores);
      if (!id) {
        assert.equal(snapshot.current, null);
        continue;
      }
      assert.equal(snapshot.current.id, id);
      assert.equal(snapshot.current.allMissed, revealed);
      assert.equal(snapshot.current.correct, null);
      assert.equal(snapshot.current.winner?.id ?? null, first?.id ?? null);
      assert.deepEqual(snapshot.current.missed, missed);
    }
  }
  await check(null);
  let {current:{round}} = await act('open', {id:1});
  await check(1, false);
  const [a,b,c] = players;
  await ok('buzz',a.cookie,{round});
  await check(1,false,a);
  async function miss(player, revealed, first) {
    const fields = {round, playerId:player.id, delta:-100};
    const result = await act('score', fields);
    round=result.current.round;
    missed.push(player.id);
    scores[players.indexOf(player)] -= 100;
    assert.equal(result.current.revealed, revealed);
    assert.equal(result.current.correct, null);
    await check(1, revealed, first);
    // Use the current revision so stale-write protection cannot mask a double deduction.
    assert.equal((await request('host/action', host, {
      action:'score', revision:result.revision, ...fields
    })).status, 409);
    assert.deepEqual(await hostState(), result);
  }
  await miss(a, false);
  await ok('buzz',b.cookie,{round});
  await check(1,false,b);
  await miss(b, false);
  await ok('buzz', c.cookie, {round});
  await check(1, false, c);
  await miss(c, true);
  assert.equal((await hostState()).board.find(x=>x.id===1).used, true);
  for (const p of players) {
    assert.equal((await request('buzz', p.cookie, {round})).status, 409);
  }
  await act('close');
  await check(null);
  missed.length = 0;
  const next = await act('open', {id:2});
  assert.notEqual(next.current.round, round);
  await check(2, false);
  await ok('buzz', a.cookie, {round:next.current.round});
  await check(2, false, a);
  await act('show');
  await act('close');
  let last=await act('open',{id:3});
  for(const p of players){
    await ok('buzz',p.cookie,{round:last.current.round});
    const result=await act('score',{round:last.current.round,playerId:p.id,delta:-300});
    last=result;
    assert.equal(result.current.revealed,p===c);
    assert.equal(result.stage.phase,p===c?'finished':'playing');
  }
  const end=await hostState();
  assert.equal(end.current.allMissed,true);
  assert.ok(end.board.every(x=>x.used));
  for(const p of players)assert.equal((await ok('state',p.cookie)).data.current.answer,'A3');
});
