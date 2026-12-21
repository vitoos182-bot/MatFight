'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Power = require('../shared/power.js');

function makeState() {
  return {
    playerHP: 100,
    aiHP: 100,
    playerPower: 0,
    aiPower: 0,
    playerStreak: Power.newStreak(),
    aiStreak: Power.newStreak(),
    powerUnchained: false,
    powerHitsLeft: 0,
    powerRisk: false,
    powerComboBase: 0,
    aiPowerUnchained: false,
    aiPowerHitsLeft: 0,
    aiPowerComboBase: 0,
    comboStats: {},
    playerCombos: {},
    aiCombos: {},
    slot: 1,
  };
}

test('powerStrike: base damage and К first-hit bonus', () => {
  const s = makeState();
  const r1 = Power.powerStrike(s, 'player', 'Г', 1);
  assert.equal(r1.dmg, 1);
  assert.equal(s.aiHP, 99);
  assert.equal(s.playerStreak.length, 1);

  const s2 = makeState();
  const r2 = Power.powerStrike(s2, 'player', 'К', 1);
  assert.equal(r2.base, 2);
  assert.equal(r2.dmg, 2);
  assert.equal(s2.aiHP, 98);
});

test('powerStrike: multiplier applies to final damage', () => {
  const s = makeState();
  const r = Power.powerStrike(s, 'player', 'Г', 1.5);
  assert.equal(r.dmg, 2); // round(1 * 1.5)
  assert.equal(s.aiHP, 98);
});

test('resolvePowerTurn: defense blocks normal attack and resets streak', () => {
  const s = makeState();
  s.playerStreak = { zones: ['Г'], length: 1, totalDamage: 1 };
  const res = Power.resolvePowerTurn(
    s,
    { type: 'attack', zone: 'Г' },
    { type: 'defend', zone: 'ГК', reasoning: 'block' }
  );
  assert.equal(res.pBlocked, true);
  assert.equal(res.pDamage, 0);
  assert.equal(s.aiHP, 100);
  assert.deepEqual(s.playerStreak, { zones: [], length: 0, totalDamage: 0 });
  assert.equal(res.logEntry.blocked, true);
});

test('checkPowerBlock: unchained ignores defense (Неудержимость)', () => {
  assert.equal(Power.checkPowerBlock('Г', 'ГК', false), true);
  assert.equal(Power.checkPowerBlock('Г', 'ГК', true), false);

  const s = makeState();
  s.powerUnchained = true;
  s.powerHitsLeft = 2;
  const res = Power.resolvePowerTurn(
    s,
    { type: 'attack', zone: 'Г' },
    { type: 'defend', zone: 'ГК', reasoning: 'cant block' }
  );
  assert.equal(res.pBlocked, false);
  assert.equal(res.pDamage, 1);
  assert.equal(s.aiHP, 99);
});

test('risk scenario: covered defense blocks, miss deals multiplied damage', () => {
  // risk uses normal block check (not unchained)
  assert.equal(Power.powerCovered('ГН').includes('Г'), true);
  assert.equal(Power.powerCovered('КН').includes('Г'), false);

  const s = makeState();
  s.playerStreak = { zones: ['Г', 'К', 'Н'], length: 3, totalDamage: 6 };
  // emulate successful risk hit (4th hit, x2)
  const r = Power.powerStrike(s, 'player', 'Г', 2);
  assert.equal(r.dmg, 8); // (4th hit base 4) * 2
  assert.equal(s.aiHP, 92);
});
