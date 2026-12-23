import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('a correct judgment reveals the answer to every subscriber exactly once', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-correct-'));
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
  const players = await Promise.all(Array.from({length:4}, async (_, i) => {
    const name = 'Игрок '+i;
    const {cookie, data} = await ok('join', null, {name});
    return {cookie, id:data.me, name};
  }));
  assert.equal(new Set(players.map(p => p.id)).size, players.length);
  const hostState = async () => (await ok('host/state', host)).data;
  async function startGame(){
    for(const data of [{action:'prepare',number:1},{action:'toggle',category:'Test'},{action:'start'}]){
      await ok('host/action',host,{...data,revision:(await hostState()).revision});
    }
  }
  await startGame();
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
  const streams = await Promise.all(players.map(subscribe));
  async function checkEvent(id, answer, correctId, scores) {
    const snapshots = await Promise.all(streams.map(next => next()));
    for (const [i,state] of snapshots.entries()) {
      assert.equal(state.me, players[i].id);
      assert.equal(state.current?.id, id);
      assert.equal(state.current?.answer, answer);
      assert.equal(state.current?.correct?.id, correctId);
      assert.deepEqual(players.map(p => state.players.find(x => x.id===p.id).score), scores);
    }
  }
  const scores = players.map(() => 0);
  await checkEvent(undefined, undefined, undefined, scores);
  let lastRound;
  for (const id of [1,2]) {
    const {current} = await act('open', {id});
    const {round,points} = current;
    assert.notEqual(round, lastRound);
    if (lastRound) {
      assert.equal((await request('buzz', players[0].cookie, {round:lastRound})).status, 409);
    }
    lastRound = round;
    assert.equal(current.revealed, false);
    assert.equal(current.winner, null);
    await checkEvent(id, null, undefined, scores);
    const player = players[id-1];
    await ok('buzz', player.cookie, {round});
    await checkEvent(id, null, undefined, scores);
    const {revision} = await hostState();
    const body = {action:'score', playerId:player.id, delta:points, round, revision};
    const attempts = await Promise.all([1,2].map(() => request('host/action', host, body)));
    assert.deepEqual(attempts.map(r => r.status).sort(), [200,409]);
    const result = attempts.find(r => r.status===200).data;
    assert.equal(result.revision, revision+1);
    assert.equal(result.current.revealed, true);
    assert.equal(result.current.answer, 'A'+id);
    assert.equal(result.current.round, round);
    scores[id-1] += points;
    await checkEvent(id, 'A'+id, player.id, scores);
    for (const p of players) {
      assert.equal((await request('buzz', p.cookie, {round})).status, 409);
      assert.equal((await ok('state', p.cookie)).data.current.answer, 'A'+id);
    }
    const minus = await request('host/action', host, {...body, revision:result.revision, delta:-points});
    assert.equal(minus.status, 409);
    assert.deepEqual(await hostState(), result);
    await act('close');
    await checkEvent(undefined, undefined, undefined, scores);
  }
});
