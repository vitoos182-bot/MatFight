'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../shared/rules.js');

test('checkPowerBlock: защита в ту же зону блокирует', () => {
  assert.equal(Rules.checkPowerBlock('Г', 'Г', false), true);
  assert.equal(Rules.checkPowerBlock('К', 'К', false), true);
  assert.equal(Rules.checkPowerBlock('Н', 'Н', false), true);
});

test('checkPowerBlock: защита в другую зону не блокирует', () => {
  assert.equal(Rules.checkPowerBlock('Г', 'К', false), false);
  assert.equal(Rules.checkPowerBlock('К', 'Н', false), false);
  assert.equal(Rules.checkPowerBlock('Н', 'Г', false), false);
});

test('checkPowerBlock: Неудержимость игнорирует блок', () => {
  assert.equal(Rules.checkPowerBlock('Г', 'Г', true), false);
  assert.equal(Rules.checkPowerBlock('К', 'К', true), false);
});

test('checkPowerBlock: сплит ГК покрывает Г и К, но не Н', () => {
  assert.equal(Rules.checkPowerBlock('Г', 'ГК', false), true);
  assert.equal(Rules.checkPowerBlock('К', 'ГК', false), true);
  assert.equal(Rules.checkPowerBlock('Н', 'ГК', false), false);
});

test('checkPowerBlock: сплит КН покрывает К и Н, но не Г', () => {
  assert.equal(Rules.checkPowerBlock('К', 'КН', false), true);
  assert.equal(Rules.checkPowerBlock('Н', 'КН', false), true);
  assert.equal(Rules.checkPowerBlock('Г', 'КН', false), false);
});
