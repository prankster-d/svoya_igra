import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('only fresh catches after a miss count and a correct answer ends the question', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-retry-'));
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
  const identity = ({id,name}) => ({id,name});
  const scores = new Map(players.map(p => [p.id, 0]));
  function checkScores(state) {
    assert.deepEqual(new Map(state.players.map(p => [p.id,p.score])), scores);
  }
  async function buzz(player, round, expected = 200) {
    const {status, data} = await request('buzz', player.cookie, {round});
    assert.equal(status, expected, player.name+' buzz');
    return data.current;
  }
  async function rejectScore(player, delta, round) {
    const before = await hostState();
    const result = await request('host/action', host, {
      action:'score', revision:before.revision, playerId:player.id, delta, round
    });
    assert.ok([400,409].includes(result.status), 'unexpected score status '+result.status);
    assert.deepEqual(await hostState(), before);
  }
  async function judge(player, delta, round) {
    const {revision} = await hostState();
    const body = {action:'score', revision, playerId:player.id, delta, round};
    // A double click with the same revision must only count once.
    const results = await Promise.all([1,2].map(() => request('host/action', host, body)));
    assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
    scores.set(player.id, scores.get(player.id)+delta);
    const state = await hostState();
    assert.equal(state.revision, revision+1);
    checkScores(state);
  }
  async function checkQuestion(initial, queue, missed, correct = null) {
    const state = await hostState();
    checkScores(state);
    assert.equal(state.current.revealed, !!correct);
    if (!correct) assert.deepEqual(state.current.queue.map(identity), queue.map(identity));
    function check(current) {
      for (const field of ['id','round','startedAt','seed']) assert.equal(current[field], initial[field]);
      assert.deepEqual(current.answeredIds, missed.map(p => p.id));
      assert.deepEqual(current.missed, missed.map(p => p.id));
      assert.deepEqual(current.correct && identity(current.correct), correct && identity(correct));
      if (!correct) assert.deepEqual(current.winner && identity(current.winner), queue.length ? identity(queue[0]) : null);
    }
    check(state.current);
    for (const player of players) {
      const {data} = await ok('state', player.cookie);
      checkScores(data);
      check(data.current);
      assert.equal(data.current.answer, correct ? 'A'+initial.id : null);
      if (!correct) assert.equal(data.current.position, queue.indexOf(player)+1 || null);
    }
  }

  const first = (await act('open', {id:1})).current;
  await checkQuestion(first, [], []);
  await rejectScore(players[0], 100, first.round);
  const [a,b,c,d]=players;
  await buzz(a,first.round);
  await Promise.all([b,c,d].map(p=>buzz(p,first.round,409)));
  await checkQuestion(first,[a],[]);
  await rejectScore(b,100,first.round);
  await judge(a,-100,first.round);
  const retry=(await hostState()).current;
  assert.notEqual(retry.round,first.round);
  assert.equal(retry.id,first.id);
  await checkQuestion(retry,[],[a]);
  await buzz(a,retry.round,409);
  await buzz(b,first.round,409);
  await buzz(b,retry.round);
  await checkQuestion(retry,[b],[a]);
  await judge(b,100,retry.round);
  await checkQuestion(retry,[],[a],b);
  await Promise.all(players.map(p=>buzz(p,retry.round,409)));
  await rejectScore(b,100,retry.round);
  await act('close');
  let second=(await act('open',{id:2})).current;
  for(const p of [a,d]){
    await buzz(p,second.round);
    await rejectScore(p,-200,first.round);
    await judge(p,-200,second.round);
    second=(await hostState()).current;
    await checkQuestion(second,[],p===a?[a]:[a,d]);
    await buzz(p,second.round,409);
  }
  await buzz(a,second.round,409);
  await buzz(c,second.round);
  const reset = await act('reset');
  assert.equal(reset.current, null);
  assert.ok(reset.board.every(card => !card.used));
  for (const p of players) scores.set(p.id, 0);
  checkScores(reset);
  await startGame();
  const reopened = (await act('open', {id:2})).current;
  assert.notEqual(reopened.round, second.round);
  await checkQuestion(reopened, [], []);
  await buzz(a, second.round, 409);
  assert.equal((await buzz(a, reopened.round)).position, 1);
  const shown = (await act('show')).current;
  assert.equal(shown.revealed, true);
  await rejectScore(a, -200, reopened.round);
  await buzz(b, reopened.round, 409);
});
