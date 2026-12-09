// Пауза фоновой задачи, пока оператор работает в программе (PR #2387).
//
// ПРАВИЛО ОДНО ДЛЯ ВСЕХ фоновых задач клиента: пока человек вводит данные,
// фон встаёт и сам идёт снова через порог тишины. Детектор активности —
// `operatorActivityService.ts`, порог — `resolveEnginePhotoIdleMs`
// (переменная окружения → машинная настройка → умолчание 5 минут).
//
// ПОЧЕМУ ОТДЕЛЬНЫЙ ФАЙЛ. Правило паузы нужно и автосбору фотографий, и
// умному переносу данных двигателей. Вторая копия правила разошлась бы с
// первой (тот же класс, что у гейтов записи карточки).
//
// МЯГКО. Проверка стоит МЕЖДУ файлами и строками: уже начатая передача
// доживает до конца, недозаписанного не остаётся. Дождавшись простоя, задача
// продолжает сама — без участия человека.
//
// `stop` — ждать простоя не удалось (перебили, часы ушли): дальше идти нельзя,
// файл не трогаем.

import {
  enginePhotoOperatorActivityKindText,
  isOperatorIdleSince,
  type EnginePhotoCollectPauseEvent,
  type EnginePhotoOperatorActivity,
} from '@matricarmz/shared';

export type OperatorIdlePauseOptions = {
  /** Активность оператора. Не задана — фон идёт без оглядки на человека. */
  activity: EnginePhotoOperatorActivity | undefined;
  /** Куда пишутся события паузы (хронология в отчёте). */
  pauses: EnginePhotoCollectPauseEvent[];
  /** Журнал программы. */
  log: (line: string) => void;
  /** Что делаем — для журнала («файл «книга.xlsx»»). */
  context: string;
  /** Имя задачи в журнале — чтобы было видно, какая задача встала. */
  label: string;
  /** Замечания к проходу (сюда попадает «ожидание простоя прервано»). */
  notes?: string[] | undefined;
  /** Часы (для тестов). */
  now?: (() => number) | undefined;
};

/**
 * Встать, если оператор работает; дождаться простоя и продолжить.
 *
 * `go` — идём дальше. `stop` — ждать простоя не вышло: идти нельзя, файл
 * не трогаем.
 */
export async function pauseWhileOperatorIdle(
  options: OperatorIdlePauseOptions,
): Promise<'go' | 'stop'> {
  const activity = options.activity;
  if (!activity) return 'go';

  const now = options.now ? options.now() : Date.now();
  const idleMs = activity.idleMs();
  const lastActivityAt = activity.lastActivityAt();
  if (isOperatorIdleSince({ lastActivityAt, now, idleMs })) return 'go';

  const kind = activity.lastActivityKind();
  const why = kind ? enginePhotoOperatorActivityKindText(kind) : 'работа в программе';
  const since = lastActivityAt > 0 ? Math.max(0, now - lastActivityAt) : 0;
  options.pauses.push({ kind: 'paused', at: now, idleMs: since, reason: why });
  options.log(
    `${options.label}: пауза — оператор работает в программе (${why}; ${options.context}); ` +
      `простой ${since} мс < порога ${idleMs} мс — ждём тишины`,
  );

  if (!activity.waitUntilIdle) return 'stop';
  try {
    const resumed = await activity.waitUntilIdle();
    options.pauses.push({
      kind: 'resumed',
      at: resumed.at,
      idleMs: resumed.idleMs,
      reason: `тишина ${resumed.idleMs} мс — не меньше порога ${idleMs} мс`,
    });
    options.log(
      `${options.label}: возобновление — простой ${resumed.idleMs} мс (порог ${idleMs} мс)`,
    );
    return 'go';
  } catch (e) {
    options.notes?.push(`Ожидание простоя оператора прервано — ${String(e)}`);
    options.log(`${options.label}: ожидание простоя прервано — ${String(e)}`);
    return 'stop';
  }
}
