'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../shared/rules.js');

test('checkCombo: Идеальная Лесенка Г-К-Н-Г-К', () => {
  const combo = Rules.checkCombo(['Г', 'К', 'Н', 'Г', 'К']);
  assert.equal(combo.name, 'Идеальная Лесенка');
  assert.equal(combo.length, 5);
  assert.equal(combo.bonus, 13);
  assert.equal(combo.totalBonus, 15);
});

test('checkCombo: Идеальная Лесенка Н-К-Г-Н-К', () => {
  const combo = Rules.checkCombo(['Н', 'К', 'Г', 'Н', 'К']);
  assert.equal(combo.name, 'Идеальная Лесенка');
  assert.equal(combo.bonus, 13);
  assert.equal(combo.totalBonus, 15);
});

test('checkCombo: Идеальная Лесенка определяется по хвосту длинной серии', () => {
  const combo = Rules.checkCombo(['Н', 'Н', 'Г', 'К', 'Н', 'Г', 'К']);
  assert.equal(combo.name, 'Идеальная Лесенка');
  assert.equal(combo.bonus, 13);
});

test('checkCombo: Лесенка Г-К-Н', () => {
  const combo = Rules.checkCombo(['Г', 'К', 'Н']);
  assert.equal(combo.name, 'Лесенка');
  assert.equal(combo.length, 3);
  assert.equal(combo.bonus, 2);
  assert.equal(combo.totalBonus, 2);
});

test('checkCombo: Г-К-Н-Г не даёт комбо (хвост К-Н-Г)', () => {
  assert.equal(Rules.checkCombo(['Г', 'К', 'Н', 'Г']), null);
});

test('resolvePvPSlot: 5-й удар серии Г-К-Н-Г-К наносит 18 урона', () => {
  const state = {
    playerHP: 100,
    aiHP: 100,
    playerStreak: Rules.newStreak(),
    aiStreak: Rules.newStreak(),
    slot: 1,
    mode: 'classic',
    phaseLog: [],
    comboStats: {},
    playerCombos: {},
    aiCombos: {},
  };
  const sequence = [
    ['Г', 'К'],
    ['К', 'Г'],
    ['Н', 'Г'],
    ['Г', 'К'],
    ['К', 'Г'],
  ];
  let last = null;
  for (const [attack, defense] of sequence) {
    last = Rules.resolvePvPSlot(state, attack, defense, 'p1');
  }
  assert.equal(last.blocked, false);
  assert.equal(last.damage, 18);
  assert.equal(last.entry.baseDamage, 5);
  assert.equal(last.entry.combo, 'Идеальная Лесенка +15');
  assert.equal(last.entry.comboMeta.name, 'Идеальная Лесенка');
  assert.equal(last.entry.playerStreakTotalDamage, 30);
  assert.equal(state.aiHP, 70);
});
