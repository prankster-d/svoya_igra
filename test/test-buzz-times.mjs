import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('host sees exact online buzz times through judgments and players never see them', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-times-'));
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
  // Control only the child clock. No timer sleeps or HTTP latency tolerances.
  let now = Date.now();
  writeFileSync(join(cwd, 'server.mjs'), source + `
    let clock = Date.now();
    Date.now = () => Math.floor(clock);
    performance.now = () => clock - ${now};
    server.prependListener('request', req => { clock = Number(req.headers['x-test-time']); });
  `);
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
      headers:{origin, 'x-test-time':String(now), 'content-type':'application/json', ...(cookie && {cookie})},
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
  const players = [];
  for (const name of ['Alpha','Beta']) {
    const {data,cookie} = await ok('join', null, {name});
    players.push({id:data.me,name,cookie});
  }
  const [a,b] = players;
  const hostState = async () => (await ok('host/state', host)).data;
  async function act(action, fields = {}) {
    const {revision} = await hostState();
    return (await ok('host/action', host, {action,revision,...fields})).data.current;
  }
  function privateFieldsAbsent(data) {
    assert.ok(data.current);
    assert.doesNotMatch(JSON.stringify(data), /"(buzzes|queue|elapsedMs|openedAtMs)":/);
  }
  async function checkPlayers() {
    for (const {cookie} of players) privateFieldsAbsent((await ok('state', cookie)).data);
  }
  async function buzz(player, question, elapsedMs, status = 200, round = question.round) {
    now = question.startedAt + elapsedMs;
    const response = await request('buzz', player.cookie, {round});
    assert.equal(response.status, status);
    privateFieldsAbsent(response.data);
  }
  await act('prepare', {number:1});
  await act('toggle', {category:'Test'});
  await act('start');
  now += 731;
  const q = await act('open', {id:1});
  assert.equal(q.startedAt, now);
  assert.deepEqual(q.buzzes, []);
  // Buzz in reverse join order.
  const first = {id:b.id,name:b.name,elapsedMs:37};
  const second = {id:a.id,name:a.name,elapsedMs:1234};
  await buzz(b,q,36.75);
  assert.deepEqual((await hostState()).current.buzzes, [first]);
  await buzz(a,q,219,409);
  await buzz(b,q,401,409);
  const locked = (await hostState()).current;
  assert.deepEqual(locked.buzzes, [first]);
  assert.equal(locked.winner.id, b.id);
  if ('queue' in locked) assert.deepEqual(locked.queue, [first]);
  await checkPlayers();

  now += 100;
  const minus = await act('score', {round:q.round,playerId:b.id,delta:-q.points});
  assert.deepEqual(minus.buzzes, [first]);
  assert.equal(minus.winner, null);
  assert.notEqual(minus.round, q.round);
  assert.equal(minus.startedAt, now);
  await checkPlayers();
  // The race restarts, but reaction times still refer to the original opening.
  await buzz(a,q,719,409);
  await buzz(a,q,1234.25,200,minus.round);
  const retry = (await hostState()).current;
  assert.deepEqual(retry.buzzes, [first,second]);
  assert.equal(retry.winner.id, a.id);
  if ('queue' in retry) assert.deepEqual(retry.queue, [second]);
  await checkPlayers();
  now += 200;
  const plus = await act('score', {round:minus.round,playerId:a.id,delta:q.points});
  assert.deepEqual(plus.buzzes, [first,second]);
  assert.deepEqual(plus.correct, second);
  await checkPlayers();
  await act('close');
  now += 300;
  const next = await act('open', {id:2});
  assert.deepEqual(next.buzzes, []);
  assert.deepEqual(next.queue, []);
  assert.equal(next.correct, null);
  await buzz(a,next,0);
  const immediate = {id:a.id,name:a.name,elapsedMs:0};
  assert.deepEqual((await hostState()).current.buzzes, [immediate]);
  now += 7000;
  assert.deepEqual((await hostState()).current.buzzes, []);
  privateFieldsAbsent((await ok('state',a.cookie)).data);
  assert.deepEqual((await hostState()).current.buzzes, [immediate]);
});
