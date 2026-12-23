import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('champions share a public card but only finalists can answer and score', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-champions-'));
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
  const players = await Promise.all(Array.from({length:4}, async (_, i) => {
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
  const [first, second, spectator, departed] = players;
  await ok('leave', departed.cookie, {});
  const playerIds = [first.id, second.id];
  const cards = JSON.parse(readFileSync(join(cwd, 'data','cards.json')));
  const initial = await hostState();
  assert.equal(initial.stage.phase, 'lobby');
  const view = async player => (await ok('state', player.cookie)).data.current;
  const score = (state, player) => state.players.find(p => p.id === player.id).score;
  async function buzz(player, round, expected) {
    const result = await request('buzz', player.cookie, {round});
    assert.equal(result.status, expected, 'buzz by '+player.name);
    if (expected === 200) assert.equal(result.data.current.winner.id, player.id);
  }
  for (const invalid of [undefined, [], [first.id, departed.id], [second.id, randomUUID()]]) {
    await act('champions', {id:'A64', playerIds:invalid}, 400);
  }
  for (const id of ['A64', 'A04']) {
    const card = cards.find(c => c.id === id);
    assert.equal(card.pool, id === 'A64' ? 'winner' : 'reserve');
    const before = await hostState();
    const opened = await act('champions', {id, playerIds});
    const {round, points} = opened.current;
    assert.ok(Number.isFinite(points) && points >= 0);
    assert.equal(opened.current.answer, card.answer);
    for (const player of [first, second, spectator]) {
      const current = await view(player);
      assert.equal(current.id, id);
      assert.equal(current.question, card.question);
      assert.equal(current.answer, null);
      assert.equal(current.canBuzz, player !== spectator);
    }
    await buzz(spectator, round, 409);
    await buzz(first, round, 200);
    await buzz(second, round, 409);
    const retry = await act('score', {round, playerId:first.id, delta:-points, correct:false});
    assert.equal(score(retry, first), score(before, first) - points);
    assert.equal(retry.current.revealed, false);
    assert.notEqual(retry.current.round, round);
    assert.equal((await view(first)).canBuzz, false);
    assert.equal((await view(spectator)).canBuzz, false);
    assert.equal((await view(second)).canBuzz, true);
    await buzz(second, round, 409);
    await buzz(first, retry.current.round, 409);
    await buzz(spectator, retry.current.round, 409);
    await buzz(second, retry.current.round, 200);
    const shown = await act('score', {
      round:retry.current.round, playerId:second.id, delta:points, correct:true
    });
    assert.equal(shown.current.correct.id, second.id);
    for (const player of [first, second, spectator]) {
      assert.equal((await view(player)).answer, card.answer);
    }
    const closed = await act('close');
    for (const state of [opened, retry, shown, closed]) {
      assert.deepEqual(state.stage, initial.stage);
      assert.deepEqual(state.board, initial.board);
      assert.equal(score(state, spectator), 0);
    }
    assert.equal(closed.current, null);
    assert.equal(score(closed, first), score(before, first) - points);
    assert.equal(score(closed, second), score(before, second) + points);
    const isWinner = card.pool === 'winner';
    const pool = isWinner ? closed.winnerQuestions : closed.extras;
    assert.equal(pool.find(q => q.id === id).used, true);
    await act('champions', {id, playerIds}, 400);
    await act(isWinner ? 'winner' : 'extra', {id, playerId:first.id}, 400);
  }
  assert.ok(score(await hostState(), second) > 0, 'exercise nonzero scoring');
});
