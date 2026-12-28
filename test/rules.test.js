'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../shared/rules.js');

function makeState(mode = 'classic', hp = 100) {
  return {
    playerHP: hp,
    aiHP: hp,
    playerStreak: Rules.newStreak(),
    aiStreak: Rules.newStreak(),
    slot: 1,
    mode,
    phaseLog: [],
    comboStats: {},
    playerCombos: {},
    aiCombos: {},
  };
}

function playP1(state, sequence) {
  let last = null;
  for (const [attack, defense] of sequence) {
    last = Rules.resolvePvPSlot(state, attack, defense, 'p1');
  }
  return last;
}

test('checkCombo: Хитрая Лесенка Г-К-Н-Г-К', () => {
  const combo = Rules.checkCombo(['Г', 'К', 'Н', 'Г', 'К']);
  assert.equal(combo.name, 'Хитрая Лесенка');
  assert.equal(combo.length, 5);
  assert.equal(combo.bonus, 8);
  assert.equal(combo.totalBonus, 11);
  assert.equal(combo.icon, '💫');
  assert.equal(combo.tier, 'hard');
});

test('checkCombo: Хитрая Лесенка Н-К-Г-Н-К', () => {
  const combo = Rules.checkCombo(['Н', 'К', 'Г', 'Н', 'К']);
  assert.equal(combo.name, 'Хитрая Лесенка');
  assert.equal(combo.bonus, 8);
  assert.equal(combo.totalBonus, 11);
  assert.equal(combo.icon, '💫');
});

test('checkCombo: Хитрая Лесенка определяется по хвосту длинной серии', () => {
  const combo = Rules.checkCombo(['Н', 'Н', 'Г', 'К', 'Н', 'Г', 'К']);
  assert.equal(combo.name, 'Хитрая Лесенка');
  assert.equal(combo.bonus, 8);
});

test('checkCombo: Лесенка Г-К-Н и Н-К-Г', () => {
  for (const zones of [['Г', 'К', 'Н'], ['Н', 'К', 'Г']]) {
    const combo = Rules.checkCombo(zones);
    assert.equal(combo.name, 'Лесенка');
    assert.equal(combo.length, 3);
    assert.equal(combo.bonus, 3);
    assert.equal(combo.totalBonus, 3);
    assert.equal(combo.icon, '🪜');
  }
});

test('checkCombo: Г-К-Н-Г не даёт комбо (хвост К-Н-Г)', () => {
  assert.equal(Rules.checkCombo(['Г', 'К', 'Н', 'Г']), null);
});

test('checkCombo: Г-К-Н-К-Г — V-combo, а не Хитрая Лесенка', () => {
  const combo = Rules.checkCombo(['Г', 'К', 'Н', 'К', 'Г']);
  assert.equal(combo.name, 'V-combo');
  assert.notEqual(combo.name, 'Хитрая Лесенка');
  assert.equal(combo.length, 5);
  assert.equal(combo.bonus, 14);
  assert.equal(combo.totalBonus, 17);
  assert.equal(combo.tier, 'epic');
  assert.equal(combo.icon, '🎢');
});

test('checkCombo: Горка Н-К-Г-К-Н', () => {
  const combo = Rules.checkCombo(['Н', 'К', 'Г', 'К', 'Н']);
  assert.equal(combo.name, 'Горка');
  assert.equal(combo.length, 5);
  assert.equal(combo.bonus, 14);
  assert.equal(combo.totalBonus, 17);
  assert.equal(combo.tier, 'epic');
  assert.equal(combo.icon, '⛰️');
});

test('checkCombo: Молот и Тройка после ребаланса', () => {
  const hammer = Rules.checkCombo(['Г', 'Г', 'К', 'К']);
  assert.equal(hammer.name, 'Молот');
  assert.equal(hammer.bonus, 4);
  assert.equal(hammer.totalBonus, 4);
  assert.equal(hammer.tier, 'hard');

  const triple = Rules.checkCombo(['Г', 'Г', 'Г']);
  assert.equal(triple.name, 'Тройка');
  assert.equal(triple.bonus, 2);
  assert.equal(triple.totalBonus, 3);
});

test('checkCombo: Качели получили иконку ↕️', () => {
  const combo = Rules.checkCombo(['Г', 'Н', 'Г', 'Н']);
  assert.equal(combo.name, 'Качели');
  assert.equal(combo.bonus, 4);
  assert.equal(combo.totalBonus, 4);
  assert.equal(combo.tier, 'hard');
  assert.equal(combo.icon, '↕️');
});

test('resolvePvPSlot: 5-й удар серии Г-К-Н-Г-К наносит 13 урона', () => {
  const state = makeState();
  const sequence = [
    ['Г', 'К'],
    ['К', 'Г'],
    ['Н', 'Г'],
    ['Г', 'К'],
    ['К', 'Г'],
  ];
  const last = playP1(state, sequence);
  assert.equal(last.blocked, false);
  assert.equal(last.damage, 13);
  assert.equal(last.entry.baseDamage, 5);
  assert.equal(last.entry.combo, 'Хитрая Лесенка +11');
  assert.equal(last.entry.comboMeta.name, 'Хитрая Лесенка');
  assert.equal(last.entry.comboMeta.icon, '💫');
  assert.equal(last.entry.comboMeta.totalBonus, 11);
  assert.equal(state.comboStats['Игрок 1: Хитрая Лесенка'].tier, 'hard');
  assert.equal(last.entry.playerStreakTotalDamage, 26);
  assert.equal(state.aiHP, 74);
});

test('resolvePvPSlot: Лесенка даёт 6 урона на 3-м ударе', () => {
  const state = makeState();
  const last = playP1(state, [['Г', 'К'], ['К', 'Г'], ['Н', 'Г']]);
  assert.equal(last.damage, 6);
  assert.equal(last.entry.baseDamage, 3);
  assert.equal(last.entry.combo, 'Лесенка +3');
  assert.equal(last.entry.playerStreakTotalDamage, 9);
  assert.equal(state.aiHP, 91);
});

test('resolvePvPSlot: V-combo Г-К-Н-К-Г наносит 19 урона на 5-м ударе', () => {
  const state = makeState();
  const sequence = [
    ['Г', 'К'],
    ['К', 'Г'],
    ['Н', 'Г'],
    ['К', 'Г'],
    ['Г', 'К'],
  ];
  const last = playP1(state, sequence);
  assert.equal(last.blocked, false);
  assert.equal(last.damage, 19);
  assert.equal(last.entry.baseDamage, 5);
  assert.equal(last.entry.combo, 'V-combo +17');
  assert.equal(last.entry.comboMeta.name, 'V-combo');
  assert.equal(last.entry.playerStreakTotalDamage, 32);
  assert.equal(state.aiHP, 68);
  assert.equal(state.comboStats['Игрок 1: Лесенка'].count, 1);
  assert.equal(state.comboStats['Игрок 1: Лесенка'].totalDamage, 6);
  assert.equal(state.comboStats['Игрок 1: Лесенка'].totalBonus, 3);
  assert.equal(state.comboStats['Игрок 1: V-combo'].count, 1);
  assert.equal(state.comboStats['Игрок 1: V-combo'].totalDamage, 19);
  assert.equal(state.comboStats['Игрок 1: V-combo'].totalBonus, 14);
});

test('resolvePvPSlot: Горка Н-К-Г-К-Н наносит 19 урона на 5-м ударе', () => {
  const state = makeState();
  const sequence = [
    ['Н', 'Г'],
    ['К', 'Г'],
    ['Г', 'К'],
    ['К', 'Г'],
    ['Н', 'Г'],
  ];
  const last = playP1(state, sequence);
  assert.equal(last.blocked, false);
  assert.equal(last.damage, 19);
  assert.equal(last.entry.baseDamage, 5);
  assert.equal(last.entry.combo, 'Горка +17');
  assert.equal(last.entry.comboMeta.name, 'Горка');
  assert.equal(last.entry.playerStreakTotalDamage, 32);
  assert.equal(state.aiHP, 68);
});

test('resolvePvPSlot: Четверка с новой Тройкой наносит 18 урона суммарно', () => {
  const state = makeState();
  const sequence = [
    ['Г', 'К'],
    ['Г', 'К'],
    ['Г', 'К'],
    ['Г', 'К'],
  ];
  const last = playP1(state, sequence);
  assert.equal(last.damage, 9);
  assert.equal(last.entry.baseDamage, 4);
  assert.equal(last.entry.combo, 'Четверка +6');
  assert.equal(last.entry.playerStreakTotalDamage, 18);
  assert.equal(state.aiHP, 82);
});
