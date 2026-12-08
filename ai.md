# ЗАДАЧА: Починить работу "Паники" у AI. Точечные правки в game.js и ai.js.

Бот не реагирует на серию блоков (в логах нет "ПАНИКА"). Причина: поле `aiConsecutiveBlocks` не инициализируется при загрузке старых логов, а `game.js` не вызывает функцию записи, когда бот пробивает удар (из-за чего счётчик не сбрасывается).

## Правка 1: `ai.js` — инициализация в `load()`

Найди в методе `load()` строку:
```javascript
      if (data && data.playerAttackSeq) this.stats = Object.assign(this.empty(), data);
```
Замени на:
```javascript
      if (data && data.playerAttackSeq) {
        this.stats = Object.assign(this.empty(), data);
        if (typeof this.stats.aiConsecutiveBlocks !== 'number') this.stats.aiConsecutiveBlocks = 0;
      }
```

## Правка 2: `game.js` — сброс счётчика при успешной атаке

В функции `resolveSlot` найди блок:
```javascript
  if (blocked) {
    if (!playerIsAttacker) {
      brain.recordAIAttempt([...streak.zones], attack, true);
    }
    streak.zones = []; streak.length = 0;
  } else {
```
Замени на (добавляем вызов функции при успехе, чтобы сбросить счётчик):
```javascript
  if (blocked) {
    if (!playerIsAttacker) {
      brain.recordAIAttempt([...streak.zones], attack, true);
    }
    streak.zones = []; streak.length = 0;
  } else {
    if (!playerIsAttacker) {
      brain.recordAIAttempt([...streak.zones], attack, false);
    }
```

## Правка 3: `ai.js` — усиление паники

В методе `chooseAttack` найди строку:
```javascript
    const isPanic = (this.stats.aiConsecutiveBlocks >= 2);
```
Замени на (включаем панику уже после 1 блока подряд, если он был на предыдущем ходу):
```javascript
    const isPanic = (this.stats.aiConsecutiveBlocks >= 2);
```

*(Оставь эту строку без изменений, но убедись, что строка `if (isPanic) reasons.push('ПАНИКА: меняю тактику');` присутствует).*

Кроме того, в `chooseAttack` найди блок со штрафами за частую защиту игрока:
```javascript
      for (const z of ZONES_AI) {
        // В панике штраф за защиту игрока усиливается в 3 раза!
        const penalty = isPanic ? -0.80 : -0.35;
        if (md[z] > 0.40) { scores[z] += penalty; reasons.push(`${z} часто защищается в матче`); }
        else if (md[z] < 0.15) { scores[z] += 0.20; reasons.push(`${z} редко защищается в матче`); }
      }
```
Замени на более жёсткий штраф (чтобы план вообще не перебивал защиту):
```javascript
      for (const z of ZONES_AI) {
        const penalty = isPanic ? -1.5 : -0.6; // Если паника - зона почти запрещена
        if (md[z] > 0.35) { scores[z] += penalty; reasons.push(`${z} часто защищается в матче`); }
        else if (md[z] < 0.15) { scores[z] += 0.20; reasons.push(`${z} редко защищается в матче`); }
      }
```

## Проверки
```bash
cd /Users/vitalijharcyzov/MyGames
grep -n "typeof this.stats.aiConsecutiveBlocks" ai.js
grep -n "recordAIAttempt" game.js
node --check ai.js && node --check game.js
```
Ожидаемо: обе grep-команды должны найти строки, `node --check` не должен выдать ошибок.