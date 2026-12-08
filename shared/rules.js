'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Rules = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ZONES = ['Г', 'К', 'Н'];
  const SPLITS = { 'ГК': ['Г', 'К'], 'ГН': ['Г', 'Н'], 'КН': ['К', 'Н'] };
  const MAX_SLOTS = 7;
  const WINS_NEEDED = 2;
  const MAX_ROUNDS = 5;
  const HP_CLASSIC = 100;
  const HP_HARDCORE = 200;
  const INITIATIVE_COST = 10;

  function newStreak() {
    return { zones: [], length: 0, totalDamage: 0 };
  }

  function isLestenka(z) {
    return (z[0] === 'Г' && z[1] === 'К' && z[2] === 'Н') || (z[0] === 'Н' && z[1] === 'К' && z[2] === 'Г');
  }

  function isKacheli(z) {
    return (z[0] === 'Г' && z[1] === 'Н' && z[2] === 'Г' && z[3] === 'Н') || (z[0] === 'Н' && z[1] === 'Г' && z[2] === 'Н' && z[3] === 'Г');
  }

  function checkCombo(zones) {
    const n = zones.length;
    if (n >= 4) {
      const z = zones.slice(-4);
      if (z.every(x => x === z[0])) return { length: 4, mult: 1.50, name: 'Четвёрка в зону', tier: 'epic' };
      if (z[0] === z[1] && z[2] === z[3] && z[0] !== z[2]) return { length: 4, mult: .60, name: 'Молот', tier: 'epic' };
      if (isKacheli(z)) return { length: 4, mult: .75, name: 'Качели', tier: 'main' };
      if (z[2] === z[3] && (z[0] === 'Г' || z[0] === 'Н') && z[1] === 'К' && z[0] !== z[2]) return { length: 4, mult: .60, name: 'Глубина', tier: 'epic' };
      if (z[0] === z[3]) return { length: 4, mult: .50, name: 'Возврат', tier: 'discount' };
      if (z[0] === z[2] && z[1] === z[3] && z[0] !== z[1]) return { length: 4, mult: .50, name: 'Зигзаг', tier: 'discount' };
    }
    if (n >= 3) {
      const z = zones.slice(-3);
      if (isLestenka(z)) return { length: 3, mult: .50, name: 'Лесенка', tier: 'main' };
      if (z.every(x => x === z[0])) return { length: 3, mult: 1.00, name: 'Тройка в зону', tier: 'main' };
      if (z[0] === z[1] && z[0] !== z[2]) return { length: 3, mult: .45, name: 'Крюк', tier: 'discount' };
      if (z[0] !== z[1] && z[1] !== z[2] && z[0] !== z[2] && z[1] !== 'К') return { length: 3, mult: .30, name: 'Ступенька', tier: 'discount' };
    }
    if (n >= 2) {
      const z = zones.slice(-2);
      if (z[0] === z[1]) return { length: 2, mult: .25, name: 'Двойка в зону', tier: 'main' };
    }
    return null;
  }

  function resolvePvPSlot(state, attack, defense, attacker) {
    const defender = attacker === 'p1' ? 'p2' : 'p1';
    const covered = defense.length === 2 ? SPLITS[defense] : [defense];
    const blocked = covered.includes(attack);
    const streak = attacker === 'p1' ? state.playerStreak : state.aiStreak;
    let damage = 0, comboName = '', baseThisSlot = 0, combo = null;

    if (blocked) {
      streak.zones = []; streak.length = 0; streak.totalDamage = 0;
    } else {
      streak.length += 1;
      baseThisSlot = streak.length;
      if (baseThisSlot === 1 && attack === 'К') baseThisSlot = 2;
      damage = baseThisSlot;
      streak.zones.push(attack);
      combo = checkCombo(streak.zones);
      if (combo) {
        let sum = 0;
        for (let i = streak.length - combo.length + 1; i <= streak.length; i++) sum += i;
        const bonus = Math.round(sum * combo.mult);
        damage += bonus;
        comboName = `${combo.name} +${Math.round(combo.mult * 100)}% (+${bonus})`;
        if (!state.comboStats) state.comboStats = {};
        const comboKey = `${attacker === 'p1' ? 'Игрок 1' : 'Игрок 2'}: ${combo.name}`;
        if (!state.comboStats[comboKey]) state.comboStats[comboKey] = { count: 0, totalDamage: 0, totalBonus: 0, tier: combo.tier };
        state.comboStats[comboKey].count++;
        state.comboStats[comboKey].totalBonus += bonus;
        state.comboStats[comboKey].totalDamage += damage;
      }
      streak.totalDamage += damage;
    }

    if (attacker === 'p1') {
      state.aiHP = Math.max(0, state.aiHP - damage);
      if (state.currentPhase) state.currentPhase.playerDamageDealt = (state.currentPhase.playerDamageDealt || 0) + damage;
    } else {
      state.playerHP = Math.max(0, state.playerHP - damage);
      if (state.currentPhase) state.currentPhase.aiDamageDealt = (state.currentPhase.aiDamageDealt || 0) + damage;
    }

    const entry = {
      slot: state.slot,
      attacker: attacker === 'p1' ? 'player' : 'ai',
      playerAction: attacker === 'p1' ? attack : defense,
      aiAction: attacker === 'p1' ? defense : attack,
      blocked, damage, baseDamage: baseThisSlot, combo: comboName,
      aiReasoning: 'ПвП ход',
      aiProbs: null, aiSplit: defense.length === 2,
      playerStreakTotalDamage: attacker === 'p1' ? streak.totalDamage : 0,
      aiStreakTotalDamage: attacker === 'p2' ? streak.totalDamage : 0,
      playerHPAfter: state.playerHP, aiHPAfter: state.aiHP,
    };
    state.phaseLog = state.phaseLog || [];
    state.phaseLog.push(entry);
    if (state.currentPhase) {
      state.currentPhase.slots = state.currentPhase.slots || [];
      state.currentPhase.slots.push(entry);
    }

    return { blocked, damage, comboName, defender, entry };
  }

  return {
    ZONES, SPLITS, MAX_SLOTS, WINS_NEEDED, MAX_ROUNDS, HP_CLASSIC, HP_HARDCORE, INITIATIVE_COST,
    newStreak, isLestenka, isKacheli, checkCombo, resolvePvPSlot
  };
});
