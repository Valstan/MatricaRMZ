/**
 * Догоняющий синк после записи номенклатуры — с потолком ожидания.
 *
 * ПОЧЕМУ ОТДЕЛЬНО (промт КАРМАНА #494, «номенклатура: создание позиции зависает»):
 *
 * Раньше `afterNomenclatureWrite` (electron-app/src/main/ipc/register/erp.ts) отвечал
 * оператору ТОЛЬКО после полного прогона синка: `await ctx.mgr.runOnce()`. Прогон у
 * синка потолка не имеет в обозреваемом смысле — `SyncProxy` держит его 30 минут
 * (`RUN_TIMEOUT_MS`, electron-app/src/main/services/syncProxy.ts:39), а `SyncManager`
 * во время чужого синка ЖДЁТ его и запускает свежий (очередь глубиной один,
 * electron-app/src/main/services/syncManager.ts:431). Итог: запись номенклатуры
 * отвечала через минуты, а вторая попытка создания вставала в очередь за первой —
 * оператор видел «крутит крутит» и не мог завести вторую позицию.
 *
 * Теперь правило такое:
 *  1. запись отвечает оператору не позже потолка (`NOMENCLATURE_CATCHUP_TIMEOUT_MS`),
 *     независимо от того, сколько идёт прогон синка;
 *  2. не успевший прогон продолжается в фоне — он и доводит реплику до ума,
 *     а список номенклатуры догоняет запись сам (см. renderer:
 *     `ui/utils/nomenclatureCreateScenario.ts`);
 *  3. ошибка прогона синка не отменяет удавшуюся запись — как и раньше.
 *
 * Потолок ожидания — не «размазывание» бага, а явное правило: оператор получает
 * ответ за секунды, а реплика догоняет позже. Поэтому ответ НЕ ждёт полного
 * прогона, но и не бросает его на полпути.
 */

/** Потолок ожидания догоняющего синка в ответе на запись, мс. */
export const NOMENCLATURE_CATCHUP_TIMEOUT_MS = 10_000;

/** Минимальный разумный потолок — меньше одного прогона смысла не имеет. */
const MIN_CATCHUP_TIMEOUT_MS = 1;

/** Всё, что нужно от синка для догоняющего прогона. */
export type NomenclatureCatchUpSync = {
  runOnce: () => Promise<unknown>;
};

export type NomenclatureCatchUpOutcome =
  /** Прогон завершился (успехом или ошибкой — ошибка синка не отменяет запись). */
  | 'done'
  /** Прогон не уложился в потолок — он продолжается в фоне. */
  | 'timeout'
  /** Синк недоступен (движок не поднялся) — запись при этом сохранена. */
  | 'failed';

/**
 * Догоняющий прогон с потолком ожидания.
 *
 * Возвращается сразу, как только пройден потолок: сам прогон при этом НЕ прерывается
 * (он живёт в движке синка), а его результат просто уже никому не нужен.
 */
export async function runNomenclatureCatchUp(
  sync: NomenclatureCatchUpSync,
  timeoutMs: number = NOMENCLATURE_CATCHUP_TIMEOUT_MS,
): Promise<NomenclatureCatchUpOutcome> {
  const budget = Math.max(MIN_CATCHUP_TIMEOUT_MS, Math.trunc(Number(timeoutMs) || 0));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), budget);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([
      sync
        .runOnce()
        .then(() => 'done' as const)
        .catch(() => 'failed' as const),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Правило ответа на запись номенклатуры: результат записи возвращается оператору
 * независимо от прогона синка, но не мгновенно — короткий догоняющий прогон
 * успевает обновить реплику в обычном случае.
 */
export async function afterNomenclatureWritePolicy<T extends { ok: boolean }>(
  sync: NomenclatureCatchUpSync,
  result: T,
  timeoutMs: number = NOMENCLATURE_CATCHUP_TIMEOUT_MS,
): Promise<T> {
  if (result.ok) await runNomenclatureCatchUp(sync, timeoutMs);
  return result;
}
