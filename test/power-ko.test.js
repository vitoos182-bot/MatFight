'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Server = require('../server.js');

function makePowerState() {
  const s = Server.createGameState('power');
  s.matchScore = { player: 0, ai: 0 };
  s.powerPending = { p1: null, p2: null };
  return s;
}

test('Power KO: player 84 / ai 0 -> winner p1, matchScore 1-0, not draw', () => {
  const state = makePowerState();
  state.playerHP = 84;
  state.aiHP = 1;
  state.powerPending.p1 = { type: 'attack', zone: 'Г' };
  const room = { gameState: state };
  const ok = Server.applyPowerAction(room, 'p2', { kind: 'powerAction', actionType: 'defend', zone: 'Н' });
  assert.equal(ok, true);
  assert.equal(state.playerHP, 84);
  assert.equal(state.aiHP, 0);
  assert.equal(state.matchOver, true);
  assert.equal(state.winner, 'p1');
  assert.deepEqual(state.matchScore, { player: 1, ai: 0 });
  assert.equal(state.matchLog.result, 'player');
  assert.equal(state.matchLog.matchScore.player, 1);
  const client = Server.stateForClient(state);
  assert.equal(client.winner, 'p1');
  assert.equal(client.matchOver, true);
  assert.deepEqual(client.matchScore, { player: 1, ai: 0 });
  assert.equal(client.matchLog.result, 'player');
});

test('Power KO: player 0 / ai 84 -> winner p2, matchScore 0-1', () => {
  const state = makePowerState();
  state.playerHP = 1;
  state.aiHP = 84;
  state.powerPending.p1 = { type: 'defend', zone: 'Н' };
  const ok = Server.applyPowerAction({ gameState: state }, 'p2', { kind: 'powerAction', actionType: 'attack', zone: 'Г' });
  assert.equal(ok, true);
  assert.equal(state.playerHP, 0);
  assert.equal(state.aiHP, 84);
  assert.equal(state.matchOver, true);
  assert.equal(state.winner, 'p2');
  assert.deepEqual(state.matchScore, { player: 0, ai: 1 });
  assert.equal(state.matchLog.result, 'ai');
});

test('Power double KO: player 0 / ai 0 -> draw, matchScore unchanged', () => {
  const state = makePowerState();
  state.playerHP = 1;
  state.aiHP = 1;
  state.powerPending.p1 = { type: 'attack', zone: 'Г' };
  const ok = Server.applyPowerAction({ gameState: state }, 'p2', { kind: 'powerAction', actionType: 'attack', zone: 'Г' });
  assert.equal(ok, true);
  assert.equal(state.playerHP, 0);
  assert.equal(state.aiHP, 0);
  assert.equal(state.matchOver, true);
  assert.equal(state.winner, 'draw');
  assert.deepEqual(state.matchScore, { player: 0, ai: 0 });
  assert.equal(state.matchLog.result, 'draw');
});

test('Power unchained KO -> winner p1, matchScore 1-0', () => {
  const state = makePowerState();
  state.playerHP = 84;
  state.aiHP = 1;
  state.powerUnchained = true;
  state.powerHitsLeft = 1;
  const ok = Server.applyPowerAction({ gameState: state }, 'p1', { kind: 'powerAction', actionType: 'attack', zone: 'Г' });
  assert.equal(ok, true);
  assert.equal(state.aiHP, 0);
  assert.equal(state.matchOver, true);
  assert.equal(state.winner, 'p1');
  assert.deepEqual(state.matchScore, { player: 1, ai: 0 });
  assert.equal(state.matchLog.result, 'player');
});
