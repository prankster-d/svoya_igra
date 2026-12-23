import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('one winner per round, shared timing and no stale buzzes', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-buzz-'));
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
  const players = await Promise.all(Array.from({length:12}, async (_, i) => {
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
  async function act(action, id) {
    const {revision} = await hostState();
    return (await ok('host/action', host, {action, id, revision})).data.current;
  }
  async function verifyShared(expected, winner) {
    const states = await Promise.all([hostState(), ...players.map(async p =>
      (await ok('state', p.cookie)).data)]);
    for (const {current} of states) {
      if (!expected) { assert.equal(current, null); continue; }
      for (const key of ['id','seed','startedAt','round']) {
        assert.ok(current[key] != null, 'missing '+key);
        assert.equal(current[key], expected[key], key);
      }
      assert.deepEqual(current.winner && {id:current.winner.id,name:current.winner.name}, winner);
    }
  }
  const buzz = (cookie, round) => request('buzz', cookie, {round});
  const blocked = async round => assert.equal((await buzz(players[0].cookie, round)).status, 409);
  const first = await act('open', 1);
  await verifyShared(first, null);
  assert.equal((await buzz(null, first.round)).status, 401);
  assert.equal((await buzz(host, first.round)).status, 401);
  const results = await Promise.all(players.map(p => buzz(p.cookie, first.round)));
  const codes = results.map(r => r.status);
  assert.equal(codes.filter(code=>code===200).length,1);
  assert.equal(codes.filter(code=>code===409).length,players.length-1);
  const {id,name,cookie}=players[codes.indexOf(200)];
  for (const r of results) {
    assert.equal(r.data.current.winner.id,id);
    assert.equal(r.data.current.canBuzz,false);
    assert.ok(!('queue' in r.data.current));
  }
  assert.equal((await buzz(cookie, first.round)).status, 409);
  await verifyShared(first, {id, name});
  await act('show');
  await act('close');
  await blocked(first.round);
  await verifyShared(null);

  // Reveal without a winner so a duplicate-winner guard cannot mask a late buzz.
  const second = await act('open', 2);
  for (const key of ['seed','startedAt','round']) assert.notEqual(first[key], second[key], key);
  await blocked(first.round);
  await verifyShared(second, null);
  await act('show');
  await blocked(second.round);
  await verifyShared(second, null);
  await act('reset');
  await blocked(second.round);
  await verifyShared(null);
  await startGame();
  const reopened = await act('open', 2);
  assert.notEqual(reopened.round, second.round);
  await blocked(second.round);
  await verifyShared(reopened, null);
  const next = players.find(p => p.id !== id);
  assert.equal((await buzz(next.cookie, reopened.round)).status, 200);
  await verifyShared(reopened, {id:next.id, name:next.name});
  await new Promise(resolve=>setTimeout(resolve,7000));
  assert.equal((await hostState()).players.length,0);
  const retry=(await hostState()).current;
  assert.equal(retry.winner,null);
  assert.notEqual(retry.round,reopened.round);
  assert.equal((await buzz(cookie,reopened.round)).status,409);
  await ok('buzz',cookie,{round:retry.round});
  await ok('state',next.cookie);
  assert.equal((await hostState()).current.winner.id,id);
});
