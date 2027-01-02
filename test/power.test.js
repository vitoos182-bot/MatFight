'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Power = require('../shared/power.js');
const Server = require('../server.js');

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
  assert.equal(res.logEntry.powerBoth, true);
  assert.equal(res.logEntry.playerBlocked, true);
  assert.equal(res.logEntry.aiBlocked, false);
  assert.equal(res.logEntry.playerDamage, 0);
  assert.equal(res.logEntry.aiDamage, 0);
  assert.equal(res.logEntry.playerStreakAfter, 0);
  assert.equal(res.logEntry.aiStreakAfter, 0);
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

test('powerStrike: records Молот/Зеркало (clean name, stats)', () => {
  const s = makeState();
  // Молот: X X Y Y => Г Г К К
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Г', 'Г', 'К'], length: 3, totalDamage: 6 };
  const r = Power.powerStrike(s, 'player', 'К', 1);
  assert.equal(r.comboMeta.name, 'Молот');
  assert.equal(r.comboName, 'Молот +4');
  assert.equal(s.playerCombos['Молот'], 1);
  assert.equal(s.comboStats['Ты: Молот'].count, 1);

  const s2 = makeState();
  // Зеркало: X Y Y X => Г К К Г
  s2.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s2.playerStreak = { zones: ['Г', 'К', 'К'], length: 3, totalDamage: 4 };
  const r2 = Power.powerStrike(s2, 'player', 'Г', 1);
  assert.equal(r2.comboMeta.name, 'Зеркало');
  assert.equal(r2.comboName, 'Зеркало +3');
  assert.equal(s2.playerCombos['Зеркало'], 1);
  assert.equal(s2.comboStats['Ты: Зеркало'].count, 1);
});

test('powerStrike: combo outside 7-slot window is not counted', () => {
  const s = makeState();
  // 3 previous attack slots + current = 4; Качели fully inside 7-slot window
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Г', 'Н', 'Г'], length: 3, totalDamage: 6 };
  const ok = Power.powerStrike(s, 'player', 'Н', 1);
  assert.equal(ok.comboMeta.name, 'Качели');
  assert.equal(s.playerCombos['Качели'], 1);

  // First attack of Качели is pushed out of 7-slot window.
  // 7 prior log entries + current = 8; slice(-7) drops the first Г.
  const s2 = makeState();
  s2.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false }, // pushed out of 7
    { attacker: 'ai', playerAction: 'ГК', playerActionType: 'defend', blocked: false },
    { attacker: 'ai', playerAction: 'ГК', playerActionType: 'defend', blocked: false },
    { attacker: 'ai', playerAction: 'ГК', playerActionType: 'defend', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'ai', playerAction: 'КН', playerActionType: 'defend', blocked: false },
  ];
  // full streak would be Качели (Г-Н-Г-Н), but first Г is outside visible 7 slots
  s2.playerStreak = { zones: ['Г', 'Н', 'Г'], length: 3, totalDamage: 6 };
  const r2 = Power.powerStrike(s2, 'player', 'Н', 1);
  assert.equal(r2.comboMeta, null);
  assert.equal(r2.comboName, '');
  assert.equal(s2.playerCombos['Качели'], undefined);
  assert.equal(s2.comboStats['Ты: Качели'], undefined);
  // damage is base only (no combo bonus)
  assert.equal(r2.base, 4);
  assert.equal(r2.dmg, 4);
});

test('resonance: both reach 100% => both drop to 50%, no unchained', () => {
  const s = makeState();
  s.playerPower = 100;
  s.aiPower = 100;
  const res = Power.powerCheckActivation(s);
  assert.equal(res.resonance, true);
  assert.equal(s.playerPower, 50);
  assert.equal(s.aiPower, 50);
  assert.equal(s.powerUnchained, false);
  assert.equal(s.aiPowerUnchained, false);
  assert.equal(s.powerHitsLeft, 0);
  assert.equal(s.aiPowerHitsLeft, 0);
  assert.equal(s.resonancePending, true);
});

test('unchained strike does not reset defender streak/combo', () => {
  const s = makeState();
  s.playerStreak = { zones: ['Г', 'К'], length: 2, totalDamage: 3 };
  s.aiStreak = { zones: ['Н', 'Г', 'К'], length: 3, totalDamage: 6 };
  // emulate unanswered unchained strike by player (only attacker state changes)
  const r = Power.powerStrike(s, 'player', 'Н', 1.5);
  assert.equal(r.dmg, 5); // (3rd hit base 3) * 1.5 = 4.5 -> 5
  assert.deepEqual(s.aiStreak, { zones: ['Н', 'Г', 'К'], length: 3, totalDamage: 6 });
  assert.equal(s.playerStreak.length, 3);
  assert.equal(s.aiHP, 95);
});

test('resolvePowerTurn: simultaneous 100% gives resonance entry flag', () => {
  const s = makeState();
  s.playerPower = 90;
  s.aiPower = 90;
  s.playerStreak = { zones: ['Г'], length: 1, totalDamage: 1 };
  s.aiStreak = { zones: ['К'], length: 1, totalDamage: 2 };
  // both defend/attack won't add power except combos; force powers to 100 to test activation path directly
  s.playerPower = 100;
  s.aiPower = 100;
  const res = Power.resolvePowerTurn(s, { type: 'defend', zone: 'Г' }, { type: 'defend', zone: 'К' });
  assert.equal(res.resonance, true);
  assert.equal(s.playerPower, 50);
  assert.equal(s.aiPower, 50);
  assert.equal(res.logEntry.resonance, true);
});

test('powerStrike: combo bonus added to damage and comboStats.totalDamage (Зеркало/Четверка)', () => {
  const s = makeState();
  // Зеркало XYYX: Г К К Г, 4th hit base 4, incremental bonus 3 => 7
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Г', 'К', 'К'], length: 3, totalDamage: 6 };
  const r = Power.powerStrike(s, 'player', 'Г', 1);
  assert.equal(r.comboMeta.name, 'Зеркало');
  assert.equal(r.base, 4);
  assert.equal(r.comboMeta.bonus, 3);
  assert.equal(r.dmg, 7); // base 4 + bonus 3
  assert.equal(s.aiHP, 93); // 100 - 7
  assert.equal(s.comboStats['Ты: Зеркало'].totalDamage, 7);

  const s2 = makeState();
  // Четверка XXXX: Н Н Н Н, 4th hit base 4, incremental bonus 5 => 9
  s2.phaseLog = [
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
  ];
  s2.playerStreak = { zones: ['Н', 'Н', 'Н'], length: 3, totalDamage: 6 };
  const r2 = Power.powerStrike(s2, 'player', 'Н', 1);
  assert.equal(r2.comboMeta.name, 'Четверка');
  assert.equal(r2.base, 4);
  assert.equal(r2.comboMeta.bonus, 5);
  assert.equal(r2.dmg, 9); // base 4 + bonus 5
  assert.equal(s2.aiHP, 91); // 100 - 9
  assert.equal(s2.comboStats['Ты: Четверка'].totalDamage, 9);
});

test('powerStrike: epic combo bonus added (Горка/V-combo) and totalDamage includes bonus', () => {
  const s = makeState();
  // Горка Н-К-Г-К-Н: 5th hit base 5, incremental bonus 14 (totalBonus 17) => 19
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Н', 'К', 'Г', 'К'], length: 4, totalDamage: 10 };
  const r = Power.powerStrike(s, 'player', 'Н', 1);
  assert.equal(r.comboMeta.name, 'Горка');
  assert.equal(r.base, 5);
  assert.equal(r.comboMeta.bonus, 14);
  assert.equal(r.comboMeta.totalBonus, 17);
  assert.equal(r.dmg, 19); // 5 + 14
  assert.equal(s.aiHP, 81); // 100 - 19
  assert.equal(s.comboStats['Ты: Горка'].totalDamage, 19);

  const s2 = makeState();
  // V-combo Г-К-Н-К-Г: 5th hit base 5, incremental bonus 14 (totalBonus 17) => 19
  s2.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s2.playerStreak = { zones: ['Г', 'К', 'Н', 'К'], length: 4, totalDamage: 10 };
  const r2 = Power.powerStrike(s2, 'player', 'Г', 1);
  assert.equal(r2.comboMeta.name, 'V-combo');
  assert.equal(r2.base, 5);
  assert.equal(r2.comboMeta.bonus, 14);
  assert.equal(r2.comboMeta.totalBonus, 17);
  assert.equal(r2.dmg, 19); // 5 + 14
  assert.equal(s2.aiHP, 81); // 100 - 19
  assert.equal(s2.comboStats['Ты: V-combo'].totalDamage, 19);
});

test('powerStrike: unchained x1.5 uses (base+bonus) and comboStats stores final damage', () => {
  const s = makeState();
  // V-combo on 5th hit: base 5, bonus 14 => Math.round((5+14)*1.5)=29
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Г', 'К', 'Н', 'К'], length: 4, totalDamage: 10 };
  const r = Power.powerStrike(s, 'player', 'Г', 1.5);
  assert.equal(r.comboMeta.name, 'V-combo');
  assert.equal(r.base, 5);
  assert.equal(r.comboMeta.bonus, 14);
  assert.equal(r.dmg, 29);
  assert.equal(s.aiHP, 71); // 100 - 29
  assert.equal(s.comboStats['Ты: V-combo'].totalDamage, 29);

  // 6th-hit: base 6, bonus 14 (incremental) => Math.round((6+14)*1.5)=30
  // (combo name shows totalBonus +17; damage uses incremental bonus per game rules)
  const s2 = makeState();
  s2.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s2.playerStreak = { zones: ['Г', 'К', 'Н', 'К'], length: 5, totalDamage: 15 };
  const r2 = Power.powerStrike(s2, 'player', 'Г', 1.5);
  assert.equal(r2.base, 6);
  assert.equal(r2.comboMeta.bonus, 14);
  assert.equal(r2.dmg, 30); // Math.round((6+14)*1.5)
  assert.equal(s2.aiHP, 70); // 100 - 30
  assert.equal(s2.comboStats['Ты: V-combo'].totalDamage, 30);
});

test('resolvePowerTurn: logEntry.baseDamage is base when combo applies', () => {
  const s = makeState();
  s.playerStreak = { zones: ['Г', 'К', 'К'], length: 3, totalDamage: 6 };
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  const res = Power.resolvePowerTurn(s, { type: 'attack', zone: 'Г' }, { type: 'defend', zone: 'Н' });
  assert.equal(res.pDamage, 7);
  assert.equal(res.logEntry.damage, 7);
  assert.equal(res.logEntry.baseDamage, 4);
  assert.equal(res.logEntry.combo, 'Зеркало +3');
  assert.equal(res.logEntry.playerBaseDamage, 4);
  assert.equal(res.logEntry.playerDamage, 7);
  assert.equal(res.logEntry.playerCombo, 'Зеркало +3');
  assert.equal(res.logEntry.playerComboMeta.name, 'Зеркало');
  assert.equal(res.logEntry.playerComboMeta.bonus, 3);
  assert.equal(res.logEntry.playerStreakAfter, 4);
  assert.equal(res.logEntry.playerStreakTotalDamage, 13);
  assert.equal(res.logEntry.aiBaseDamage, 0);
  assert.equal(res.logEntry.aiDamage, 0);
  assert.equal(res.logEntry.aiCombo, '');
  assert.equal(res.logEntry.aiComboMeta, null);
  assert.equal(res.logEntry.aiStreakAfter, 0);
  assert.equal(res.logEntry.powerBoth, true);
});

test('powerContraStrike: 1.0 multiplier, streak/combo/power grow', () => {
  const s = makeState();
  s.phaseLog = [
    { attacker: 'ai', aiAction: 'Г', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'К', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'Н', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'К', aiActionType: 'attack', blocked: false },
  ];
  s.aiStreak = { zones: ['Г', 'К', 'Н', 'К'], length: 4, totalDamage: 10 };
  const r = Power.powerContraStrike(s, 'ai', 'Г');
  assert.equal(r.base, 5);
  assert.equal(r.comboMeta.name, 'V-combo');
  assert.equal(r.dmg, 19);
  assert.equal(s.playerHP, 81);
  assert.equal(s.aiStreak.length, 5);
  assert.equal(s.aiStreak.totalDamage, 29);
  assert.equal(s.aiPower, 30);
  assert.equal(s.comboStats['AI: V-combo'].totalDamage, 19);
});

test('powerContraStrike: 100% power after contra activates standard Unchained', () => {
  const s = makeState();
  s.aiPower = 95;
  s.phaseLog = [
    { attacker: 'ai', aiAction: 'Г', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'К', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'Н', aiActionType: 'attack', blocked: false },
    { attacker: 'ai', aiAction: 'Г', aiActionType: 'attack', blocked: false },
  ];
  s.aiStreak = { zones: ['Г', 'К', 'Н', 'Г'], length: 4, totalDamage: 10 };
  const r = Power.powerContraStrike(s, 'ai', 'К');
  assert.equal(r.comboMeta.name, 'Хитрая Лесенка');
  assert.equal(r.dmg, 13);
  assert.equal(s.aiPower, 100);
  const act = Power.powerCheckActivation(s);
  assert.equal(act.resonance, false);
  assert.equal(s.aiPowerUnchained, true);
  assert.equal(s.aiPowerHitsLeft, 2);
});

test('riskMultiplier: ×2 until 5th hit, ×3 from 5th hit onward', () => {
  assert.equal(Power.riskMultiplier(1), 2);
  assert.equal(Power.riskMultiplier(4), 2);
  assert.equal(Power.riskMultiplier(5), 3);
  assert.equal(Power.riskMultiplier(7), 3);
});

test('multi-risk: successful risks keep streak/unchained and escalate ×2 → ×3', () => {
  const s = makeState();
  s.powerUnchained = true;
  s.powerHitsLeft = 0;
  s.phaseLog = [
    { attacker: 'player', playerAction: 'Г', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'Н', playerActionType: 'attack', blocked: false },
    { attacker: 'player', playerAction: 'К', playerActionType: 'attack', blocked: false },
  ];
  s.playerStreak = { zones: ['Г', 'К', 'Н', 'К'], length: 4, totalDamage: 10 };
  const r1 = Power.powerStrike(s, 'player', 'Г', Power.riskMultiplier(s.playerStreak.length + 1));
  assert.equal(r1.dmg, 57);
  assert.equal(s.playerStreak.length, 5);
  assert.equal(s.powerUnchained, true);
  assert.equal(s.powerHitsLeft, 0);

  const r2 = Power.powerStrike(s, 'player', 'Н', Power.riskMultiplier(s.playerStreak.length + 1));
  assert.equal(r2.base, 6);
  assert.equal(r2.dmg, 18);
  assert.equal(s.playerStreak.length, 6);
});

function serverRiskFail(owner) {
  const s = Server.createGameState('power');
  const victim = owner === 'p1' ? 'p2' : 'p1';
  if (owner === 'p1') {
    s.powerUnchained = true;
    s.powerHitsLeft = 0;
    s.playerPower = 100;
    s.playerStreak = { zones: ['Г'], length: 1, totalDamage: 1 };
    s.powerRisk = true;
  } else {
    s.aiPowerUnchained = true;
    s.aiPowerHitsLeft = 0;
    s.aiPower = 100;
    s.aiStreak = { zones: ['Г'], length: 1, totalDamage: 1 };
    s.aiPowerRisk = true;
  }
  const room = { gameState: s };
  Server.applyPowerAction(room, owner, { kind: 'powerAction', actionType: 'attack', zone: 'Г' });
  Server.applyPowerAction(room, victim, { kind: 'powerAction', actionType: 'defend', zone: 'Г' });
  return { s, room, victim };
}

test('server manual contra: failed Risk requests 2 manual zones from victim, no auto hits', () => {
  for (const owner of ['p1', 'p2']) {
    const { s, victim } = serverRiskFail(owner);
    assert.deepEqual(s.powerContraPending, { side: victim, hitsLeft: 2 });
    assert.equal(s.powerContra, true);
    assert.equal(s.powerContraOwner, victim);
    assert.equal(s.powerWaitingSide, victim);
    assert.equal(s.phaseLog.length, 1);
    assert.equal(s.phaseLog[0].riskFailed, true);
    assert.equal(s.phaseLog[0].contraPending, true);
    assert.equal(s.phaseLog.filter(e => e.contra).length, 0);
    const loser = owner === 'p1' ? 'playerPower' : 'aiPower';
    assert.equal(s[loser], 0);
    const loserStreak = owner === 'p1' ? 'playerStreak' : 'aiStreak';
    assert.equal(s[loserStreak].length, 0);
    assert.equal(Server.isActionAllowed(s, owner, { kind: 'powerAction', actionType: 'attack', zone: 'Г' }), false);
    assert.equal(Server.isActionAllowed(s, owner, { kind: 'powerContraAction', zone: 'Г' }), false);
    assert.equal(Server.isActionAllowed(s, victim, { kind: 'powerContraAction', zone: 'Г' }), true);
  }
});

test('server manual contra: 2 hits ×1.0 into victim streak/combo/power, ≥1s pause, continuation', () => {
  const { s, victim } = serverRiskFail('p2');
  assert.equal(s.playerHP, 300);
  assert.equal(Server.applyContraAction(s, victim, 'Г'), true);
  const first = s.phaseLog[s.phaseLog.length - 1];
  assert.equal(first.damage, 1);
  assert.equal(first.baseDamage, 1);
  assert.equal(first.combo, 'КОНТРА ×1.0');
  assert.equal(first.contra, true);
  assert.equal(first.unchainedOwner, victim);
  assert.deepEqual(s.powerContraPending, { side: victim, hitsLeft: 1 });
  assert.equal(s.playerStreak.length, 1);

  assert.equal(Server.applyContraAction(s, victim, 'К'), false);
  assert.equal(s.phaseLog.length, 2);
  assert.equal(s.powerContraPending.hitsLeft, 1);

  s.lastContraAt = Date.now() - 1001;
  s.playerPower = 100;
  assert.equal(Server.applyContraAction(s, victim, 'К'), true);
  const second = s.phaseLog[s.phaseLog.length - 1];
  assert.equal(second.damage, 2);
  assert.equal(second.baseDamage, 2);
  assert.equal(second.contra, true);
  assert.equal(s.playerStreak.length, 2);
  assert.equal(s.playerStreak.totalDamage, 3);
  assert.equal(s.powerContraPending, null);
  assert.equal(s.powerContra, false);
  assert.equal(s.powerWaitingSide, null);
  assert.equal(s.aiHP, 297);
  assert.equal(s.aiPower, 0);
  assert.equal(s.playerPower, 100);
  assert.equal(s.powerUnchained, true);
  assert.equal(s.powerHitsLeft, 2);
  assert.equal(s.phaseLog.filter(e => e.contra).length, 2);
});
