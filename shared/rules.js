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
  const HP_HARDCORE = 100;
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

  function isGorka(z) {
    if (z.length < 5) return false;
    const w = z.slice(-5);
    return w[0] === 'Н' && w[1] === 'К' && w[2] === 'Г' && w[3] === 'К' && w[4] === 'Н';
  }

  function isVCombo(z) {
    if (z.length < 5) return false;
    const w = z.slice(-5);
    return w[0] === 'Г' && w[1] === 'К' && w[2] === 'Н' && w[3] === 'К' && w[4] === 'Г';
  }

  function isIdealLestenka(z) {
    if (z.length < 5) return false;
    const w = z.slice(-5);
    return (w[0] === 'Г' && w[1] === 'К' && w[2] === 'Н' && w[3] === 'Г' && w[4] === 'К') ||
           (w[0] === 'Н' && w[1] === 'К' && w[2] === 'Г' && w[3] === 'Н' && w[4] === 'К');
  }

  function isHammer(z) {
    return z[0] === z[1] && z[2] === z[3] && z[0] !== z[2];
  }

  function isMirror(z) {
    return z.length >= 4 && z[0] === z[3] && z[1] === z[2] && z[0] !== z[1];
  }

  function isQuad(z) {
    return z.every(x => x === z[0]);
  }

  function checkPowerBlock(attackZone, defenseZone, isUnchained) {
    if (isUnchained) return false;
    const covered = defenseZone && defenseZone.length === 2 ? SPLITS[defenseZone] : [defenseZone];
    return covered.includes(attackZone);
  }

  // Комбо отдаёт два значения бонуса:
  //   totalBonus — полная награда комбо,
  //   bonus      — сколько нужно начислить именно в этот слот (каскад:
  //                Тройка поглощает Двойку, Четвёрка поглощает Тройку,
  //                Молот включает две Двойки, Идеальная Лесенка поглощает Лесенку,
  //                Горка и V-combo тоже поглощают Лесенку).
  function checkCombo(zones) {
    const n = zones.length;
    if (n >= 5 && isGorka(zones)) {
      return { length: 5, totalBonus: 17, bonus: 14, name: 'Горка', tier: 'epic', icon: '⛰️' };
    }
    if (n >= 5 && isVCombo(zones)) {
      return { length: 5, totalBonus: 17, bonus: 14, name: 'V-combo', tier: 'epic', icon: '🎢' };
    }
    if (n >= 5 && isIdealLestenka(zones)) {
      return { length: 5, totalBonus: 16, bonus: 13, name: 'Идеальная Лесенка', tier: 'epic', icon: '✨' };
    }
    if (n >= 4) {
      const z = zones.slice(-4);
      if (isHammer(z)) return { length: 4, totalBonus: 4, bonus: 4, name: 'Молот', tier: 'epic', icon: '🔨' };
      if (isQuad(z)) return { length: 4, totalBonus: 6, bonus: 5, name: 'Четверка', tier: 'epic', icon: '🔥' };
      if (isMirror(z)) return { length: 4, totalBonus: 3, bonus: 3, name: 'Зеркало', tier: 'hard', icon: '🪞' };
      if (isKacheli(z)) return { length: 4, totalBonus: 2, bonus: 2, name: 'Качели', tier: 'main', icon: '↕️' };
    }
    if (n >= 3) {
      const z = zones.slice(-3);
      if (isLestenka(z)) return { length: 3, totalBonus: 3, bonus: 3, name: 'Лесенка', tier: 'main', icon: '🪜' };
      if (isQuad(z)) return { length: 3, totalBonus: 3, bonus: 2, name: 'Тройка', tier: 'main', icon: '🤟' };
    }
    if (n >= 2) {
      const z = zones.slice(-2);
      if (z[0] === z[1]) return { length: 2, totalBonus: 1, bonus: 1, name: 'Двойка', tier: 'main', icon: '✌️' };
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
        const bonus = combo.bonus;
        damage += bonus;
        comboName = `${combo.name} +${combo.totalBonus}`;
        if (!state.comboStats) state.comboStats = {};
        const comboKey = `${attacker === 'p1' ? 'Игрок 1' : 'Игрок 2'}: ${combo.name}`;
        if (!state.comboStats[comboKey]) state.comboStats[comboKey] = { count: 0, totalDamage: 0, totalBonus: 0, tier: combo.tier };
        state.comboStats[comboKey].count++;
        state.comboStats[comboKey].totalBonus += bonus;
        state.comboStats[comboKey].totalDamage += damage;
        const combosKey = attacker === 'p1' ? 'playerCombos' : 'aiCombos';
        if (!state[combosKey] || typeof state[combosKey] !== 'object' || Array.isArray(state[combosKey])) {
          const counts = {};
          if (Array.isArray(state[combosKey])) {
            for (const name of state[combosKey]) counts[name] = (counts[name] || 0) + 1;
          }
          state[combosKey] = counts;
        }
        state[combosKey][combo.name] = (state[combosKey][combo.name] || 0) + 1;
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

    state.showCatMouse = state.mode === 'hardcore' && !blocked && streak.length >= 7;

    const comboMeta = combo ? { name: combo.name, length: combo.length, icon: combo.icon, totalBonus: combo.totalBonus, bonus: combo.bonus } : null;
    const entry = {
      slot: state.slot,
      attacker: attacker === 'p1' ? 'player' : 'ai',
      playerAction: attacker === 'p1' ? attack : defense,
      aiAction: attacker === 'p1' ? defense : attack,
      blocked, damage, baseDamage: baseThisSlot, combo: comboName,
      comboMeta,
      playerComboMeta: attacker === 'p1' ? comboMeta : null,
      aiComboMeta: attacker === 'p2' ? comboMeta : null,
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
    newStreak, isLestenka, isKacheli, isGorka, isVCombo, isIdealLestenka, isHammer, isMirror, isQuad, checkPowerBlock, checkCombo, resolvePvPSlot
  };
});
