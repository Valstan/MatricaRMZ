// Гейт «отказ должен быть виден»: правка, отбитая сервером как устаревшая.
//
// ЧТО ПОД ЗАЩИТОЙ. Сервер отбивает строку как `lww_rejected` («серверная копия
// строки новее»). Клиент снимает с неё `pending` — иначе она крутится в очереди
// вечно (инцидент 02.12.2026, PC76/PC78). Но правка оператора при этом ТИХО
// пропадает: серверная копия приедет pull'ом и затрёт офлайн-правку цеха.
//
// Молчаливый отказ тут опаснее обычного: в браузере-писателе правка уходит в
// офлайн-реплику, и её затирание необратимо для пользователя (совет веб-паритета,
// п. 6: «отказ должен быть виден»). Поэтому цепочка «движок наполняет →
// контракт объявляет → рендерер показывает» проверяется целиком.
//
// ПОЧЕМУ ГЕЙТ НА ИСХОДНИКАХ. Поле можно случайно уронить на любом из трёх
// участков, и типы останутся зелёными: контракт — опциональное поле, баннер —
// просто не нарисуется. Проверять надо не «сработало ли», а «есть ли вообще все
// три участка».
//
// ОДНО МЕСТО ПРАВДЫ. Слова про причину берутся из общего разборчика
// (`@matricarmz/shared`, `describeSyncSkipReason`) — вторая копия формулировки
// «серверная копия строки новее» в рендерере завелась бы дрейфом.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO = resolve(__dirname, '../../../../..');

const ENGINE = readFileSync(resolve(REPO, 'electron-app/src/main/services/syncService.ts'), 'utf8');
const CONTRACT = readFileSync(resolve(REPO, 'shared/src/ipc/types.ts'), 'utf8');
const APP = readFileSync(resolve(REPO, 'electron-app/src/renderer/src/ui/App.tsx'), 'utf8');
const WORDS = readFileSync(resolve(REPO, 'electron-app/src/renderer/src/ui/utils/syncRejected.ts'), 'utf8');

type Texts = { engine: string; contract: string; app: string; words: string };

/**
 * Что в цепочке «отказ виден» не хватает. Пустой массив — отказ виден.
 *
 * Каждая проверка сформулирована как «есть ли в исходнике вот этот кусок»:
 * так гейт ловит именно ПРОПАЖУ участка, а не расхождение в логике.
 */
export function findVisibilityGaps(texts: Texts): string[] {
  const gaps: string[] = [];

  // 1. Движок: ветка `superseded` наполняет список.
  const branchAt = texts.engine.indexOf("action === 'superseded'");
  if (branchAt < 0) {
    gaps.push('движок: нет ветки action === \'superseded\'');
  } else {
    const branch = texts.engine.slice(branchAt, branchAt + 600);
    if (!branch.includes('supersededRows.push')) {
      gaps.push('движок: ветка superseded не наполняет supersededRows');
    }
  }

  // 2. Движок: список уходит в результат прогона (оба варианта: ok и с ошибкой).
  if (!texts.engine.includes('supersededRowsField')) {
    gaps.push('движок: supersededRowsField не собирается в результат прогона');
  }

  // 3. Контракт: поле объявлено в SyncRunResult.
  const contractAt = texts.contract.indexOf('export type SyncRunResult = {');
  if (contractAt < 0) {
    gaps.push('контракт: не найден тип SyncRunResult');
  } else {
    // Конец типа — отдельной строкой `};`: внутри типа есть вложенные объекты
    // (`reservedSkipped?: { … };`), и поиск первого `};` обрывал бы блок раньше
    // нужного поля — гейт врал бы в другую сторону.
    const endAt = texts.contract.indexOf('\n};', contractAt);
    const block = endAt > 0 ? texts.contract.slice(contractAt, endAt) : '';
    if (!block.includes('supersededRows?:')) {
      gaps.push('контракт: в SyncRunResult нет поля supersededRows');
    }
  }

  // 4. Рендерер: баннер читает поле и показывает строки.
  if (!texts.app.includes('lastResult?.supersededRows')) {
    gaps.push('рендерер: баннер не читает lastResult?.supersededRows');
  }
  if (!texts.app.includes('describeSupersededRow(r)')) {
    gaps.push('рендерер: баннер не показывает строки (describeSupersededRow)');
  }

  // 5. Слова: причина переводится общим разборчиком, а не своей копией.
  if (!texts.words.includes('describeSyncSkipReason(row.reason)')) {
    gaps.push('подписи: причина LWW не берётся из общего describeSyncSkipReason');
  }

  return gaps;
}

const REAL: Texts = { engine: ENGINE, contract: CONTRACT, app: APP, words: WORDS };

describe('отказ «серверная копия строки новее» виден оператору', () => {
  it('цепочка цела: движок → контракт → рендерер → слова', () => {
    expect(findVisibilityGaps(REAL)).toEqual([]);
  });

  it('гейт не пустой: он ловит пропажу любого участка', () => {
    // Проверка на заведомо сломанной копии: иначе гейт молчал бы в лицо
    // «всё хорошо» при сломанной цепочке (детектор, который ничего не находит).
    expect(findVisibilityGaps({ ...REAL, app: '' }).length).toBeGreaterThan(0);
    expect(findVisibilityGaps({ ...REAL, engine: '' }).length).toBeGreaterThan(0);
    expect(findVisibilityGaps({ ...REAL, contract: '' }).length).toBeGreaterThan(0);
    expect(findVisibilityGaps({ ...REAL, words: '' }).length).toBeGreaterThan(0);
  });

  it('движок наполняет список ограниченно (иначе баннер зальёт экран)', () => {
    expect(ENGINE, 'список отбитых должен быть ограничен').toContain('supersededRows.length < 10');
  });

  it('причина берётся словами, а не машиной: LWW назван по-русски', () => {
    // Своя формулировка в рендерере = дрейф; проверяем, что используется общий
    // разборчик, а в shared для этой причины есть человеческий текст.
    expect(WORDS).toContain('describeSyncSkipReason');
    expect(WORDS).toContain('серверная копия строки новее');
  });
});
