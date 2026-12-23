import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('winner question is private, unscored and independent of the board', async t => {
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const cwd = mkdtempSync(join(tmpdir(), 'quiz-winner-'));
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
  const [recipient, spectator] = players;
  const id = 'A64', playerId = recipient.id;
  const cards = JSON.parse(readFileSync(join(cwd, 'data','cards.json')));
  assert.ok(!cards.some(c => c.id === 'F77'));
  const {question, answer} = cards.find(c => c.id === id);
  const initial = await hostState();
  const ids = ['A24', id, 'K30', 'L75'];
  const privateCards = cards.filter(c => ids.includes(c.id));
  mkdirSync(join(cwd, 'data','images'));
  assert.ok(!initial.extras.some(c => [...ids,'F77'].includes(c.id)));
  assert.deepEqual(initial.winnerQuestions.map(c=>c.id).sort(), ids);
  for (const q of initial.winnerQuestions) {
    const card = cards.find(c => c.id === q.id);
    assert.equal(q.question, card.question);
    assert.equal(q.answer, card.answer);
    assert.equal(q.used, false);
  }
  assert.ok(!initial.stage.available.includes('Вопрос победителю'));
  async function view(player, visible = false) {
    const {data} = await ok('state', player.cookie);
    assert.ok(!('winnerQuestions' in data) && !('extras' in data));
    if (!visible) {
      assert.equal(data.current, null);
      for (const fragment of privateCards.flatMap(c=>[c.id,c.question,c.answer]))
        assert.ok(!JSON.stringify(data).includes(fragment));
    }
    return data;
  }
  await view(recipient);
  await view(spectator);
  await act('extra', {id}, 400);
  await act('winner', {id:'F77', playerId}, 400);
  await act('winner', {id, playerId:randomUUID()}, 400);
  await act('winner', {id}, 400);
  async function play(phase) {
    const before = await hostState();
    assert.equal(before.stage.phase, phase);
    const opened = await act('winner', {id, playerId});
    const selected = await view(recipient, true);
    for (const {current} of [opened, selected]) {
      assert.equal(current.id, id);
      assert.equal(current.pool, 'winner');
      assert.equal(current.recipientId, playerId);
      assert.equal(current.kind, 'normal');
      assert.equal(current.question, question);
      assert.equal(current.canBuzz, false);
      assert.equal(current.points, 0);
    }
    assert.equal(opened.current.answer, answer);
    assert.equal(selected.current.answer, null);
    await view(spectator);
    const round = opened.current.round;
    await act('adjust', {playerId, delta:100}, 400);
    await act('score', {playerId, round, delta:0, correct:true}, 409);
    for (const player of players) {
      const result = await request('buzz', player.cookie, {round});
      assert.equal(result.status, 409);
      assert.ok(!('winnerQuestions' in result.data));
      if (player === spectator) assert.equal(result.data.current, null);
    }
    await act('winner', {id, playerId:spectator.id}, 400);
    await act('close', {}, 400);
    const shown = await act('show');
    assert.equal(shown.winnerQuestions.find(c=>c.id===id).used, true);
    assert.equal(shown.winnerQuestions.find(c=>c.id==='K30').used, false);
    assert.equal((await view(recipient, true)).current.answer, answer);
    await view(spectator);
    const closed = await act('close');
    for (const state of [opened, shown, closed]) {
      assert.deepEqual(state.board, before.board);
      assert.deepEqual(state.stage, before.stage);
      assert.deepEqual(state.players, before.players);
    }
    await view(recipient);
    await view(spectator);
    await act('winner', {id, playerId}, 400);
    const reset = await act('reset');
    assert.deepEqual(reset.winnerQuestions, initial.winnerQuestions);
  }
  await play('lobby');
  await act('prepare', {number:1});
  await play('selecting');
  const category = 'Мистика';
  async function start() {
    await act('prepare', {number:1});
    await act('toggle', {category});
    const {board} = await act('start');
    assert.equal(board.length, 5);
    assert.ok(!board.some(c => [id,'F77'].includes(c.id)));
    return board;
  }
  await start();
  await play('playing');
  for (const card of await start()) {
    await act('open', {id:card.id});
    await act('winner', {id, playerId}, 400);
    await act('show');
    await act('close');
  }
  await play('finished');

  async function playImage(card) {
    const path = '/api/image?id='+card.id;
    const jpeg = readFileSync(new URL('../data/images/'+card.id+'.jpg', import.meta.url));
    writeFileSync(join(cwd, 'data','images', card.id+'.jpg'), jpeg);
    async function image(cookie, allowed) {
      const response = await fetch('http://127.0.0.1:'+port+path, {
        headers:{origin, cookie}, redirect:'error', signal:AbortSignal.timeout(5000)
      });
      if (allowed) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/jpeg');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg);
      } else {
        assert.ok([403,404].includes(response.status), 'image denial: '+response.status);
      }
    }
    await image(recipient.cookie, false);
    await act('winner', {id:card.id, playerId});
    for (const revealed of [false, true]) {
      if (revealed) await act('show');
      const {current} = await view(recipient, true);
      assert.deepEqual(current.images, [path]);
      assert.equal(current.question, card.question);
      assert.equal(current.answer, revealed ? card.answer : null);
      await view(spectator);
      await image(host, true);
      await image(recipient.cookie, true);
      await image(spectator.cookie, false);
    }
    await act('close');
    await image(recipient.cookie, false);
    await act('winner', {id:card.id, playerId}, 400);
  }
  for (const card of privateCards.filter(c=>c.images.length)) await playImage(card);
});
