import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('leave releases the turn, preserves earned places and supports rejoining until reset', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-leave-'));
  let child, exited;
  t.after(async () => {
    child?.kill();
    await exited;
    rmSync(cwd, {recursive:true, force:true});
  });
  mkdirSync(join(cwd, 'data'));
  writeFileSync(join(cwd, 'data','cards.json'), JSON.stringify([1,2,3].map(id => ({
    id, kind:id===3?'secret':'normal', condition:'', category:'Test', points:id*100, question:'Q'+id, answer:'A'+id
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
  const state = async p => (await ok('state', p.cookie)).data;
  const hostState = async () => (await ok('host/state', host)).data;
  async function act(action, fields = {}) {
    const {revision} = await hostState();
    return (await ok('host/action', host, {action, revision, ...fields})).data;
  }
  async function enter(name, previous) {
    const {cookie, data} = await ok('join', previous?.cookie, {name});
    if (previous) assert.equal(data.me, previous.id);
    return {name, id:data.me, cookie:cookie ?? previous?.cookie};
  }
  async function leave(p) {
    const result = await ok('leave', p.cookie, {});
    assert.equal(result.data.ok, true);
    if (result.cookie) p.cookie = result.cookie;
    assert.equal((await request('state', p.cookie)).status, 401);
    assert.equal((await request('events', p.cookie)).status, 401);
    assert.ok(!(await hostState()).players.some(x => x.id === p.id));
  }
  const observer = await enter('Игрок 1');
  async function check(p, score, online) {
    const rows = (await state(observer)).players.filter(x => x.id === p.id);
    assert.deepEqual(rows.map(x => [x.name, x.score, x.online]),
      score === undefined ? [] : [[p.name, score, online]]);
  }
  let first = await enter('Игрок 2');
  const events = await fetch('http://127.0.0.1:'+port+'/api/events', {
    headers:{cookie:first.cookie}, signal:AbortSignal.timeout(5000)
  });
  assert.equal(events.status, 200);
  await leave(first);
  // A previously open stream must finish without keeping the player online.
  assert.match(await events.text(), /^data: /);
  await check(first);
  first = await enter(first.name, first);
  const second = await enter('Игрок 3');
  await act('prepare', {number:1});
  await act('toggle', {category:'Test'});
  await act('start');
  let {round} = (await act('open', {id:1})).current;
  await act('adjust', {playerId:first.id, delta:99});
  await ok('buzz',first.cookie,{round});
  await leave(first);
  await check(first);
  assert.equal((await request('buzz', first.cookie, {round})).status, 401);
  assert.equal((await state(observer)).current.winner,null);
  round=(await hostState()).current.round;
  await ok('buzz',second.cookie,{round});
  first = await enter(first.name, first);
  await check(first, 99, true);
  assert.equal((await state(first)).current.position, null);
  assert.deepEqual((await hostState()).current.queue.map(x => x.id), [second.id]);
  await act('score', {round, playerId:second.id, delta:100});
  await leave(second);
  await check(second, 100, false);
  assert.deepEqual((await hostState()).certificatePlayers.find(p=>p.id===second.id),
    {id:second.id,name:second.name,score:100});
  assert.ok(!('certificatePlayers' in await state(observer)));
  assert.equal((await request('join', null, {name:second.name})).status, 409);
  const back = await enter(second.name, second);
  await check(back, 100, true);
  await act('close');

  let next = (await act('open', {id:2})).current.round;
  await ok('buzz', back.cookie, {round:next});
  await act('score', {round:next, playerId:back.id, delta:-200});
  await leave(back);
  await check(back, -100, false);
  await act('adjust', {playerId:first.id, delta:2});
  next=(await hostState()).current.round;
  await ok('buzz', first.cookie, {round:next});
  await leave(first);
  await check(first, 101, false);
  assert.equal((await state(observer)).current.winner, null);
  next=(await hostState()).current.round;
  await ok('buzz', observer.cookie, {round:next});
  const result = await act('score', {round:next, playerId:observer.id, delta:-200});
  assert.equal(result.current.revealed, true, 'offline players must not block automatic reveal');
  await act('close');

  first = await enter(first.name, first);
  await act('open', {id:3});
  await act('assign', {playerId:first.id, stake:300});
  await leave(first);
  assert.equal((await hostState()).current.pending, true);
  await act('assign', {playerId:observer.id, stake:100});
  first = await enter(first.name, first);
  await check(first, 101, true);
  await act('reset');
  await check(back);
  await check(first, 0, true);
  await leave(first);
  await check(first);
  const fresh = await enter(back.name);
  await check(fresh, 0, true);
});
