/**
 * Один ожидающий запрос на вид диалога (подтверждение, выбор, ввод строки).
 *
 * ЗАЧЕМ (промт КАРМАНА #494, «номенклатура: создание позиции зависает»):
 *
 * `promptText` клал запрос в `promptRequestRef.current` и ПЕРЕЗАПИСЫВАЛ прежний —
 * а прежний промис при этом не резолвился. Два клика по «Добавить позицию» подряд
 * оставляли первый вызов `await` навсегда: без ошибки и без сообщения оператору.
 *
 * Правило здесь одно: новый запрос завершает прежний ОТМЕНОЙ (значением отмены
 * вида диалога), а не оставляет его висеть. Отмена — честный исход: оператор
 * начал другое действие, значит первое отменено.
 */
export type SingleFlightSlot<TRequest, TResult> = {
  /** Поставить новый запрос; прежний завершается значением отмены. */
  begin: (request: TRequest, resolve: (value: TResult) => void) => void;
  /** Забрать текущий запрос и завершить его результатом. */
  take: () => { request: TRequest; resolve: (value: TResult) => void } | null;
  /** Завершить текущий запрос результатом (или отменой, если результата нет). */
  settle: (value: TResult) => void;
  /** Текущий запрос (для чтения полей, например `validate`). */
  current: () => TRequest | null;
  /** Есть ли ожидающий запрос. */
  pending: () => boolean;
};

export function createSingleFlightSlot<TRequest, TResult>(cancelValue: TResult): SingleFlightSlot<TRequest, TResult> {
  let pending: { request: TRequest; resolve: (value: TResult) => void } | null = null;
  return {
    begin(request: TRequest, resolve: (value: TResult) => void): void {
      const previous = pending;
      // Новый запрос ставим ДО резолва прежнего: резолв может вызвать код вызывающего,
      // и он не должен снести новый запрос с места.
      pending = { request, resolve };
      previous?.resolve(cancelValue);
    },
    take(): { request: TRequest; resolve: (value: TResult) => void } | null {
      const current = pending;
      pending = null;
      return current;
    },
    settle(value: TResult): void {
      const current = pending;
      pending = null;
      current?.resolve(value);
    },
    current(): TRequest | null {
      return pending?.request ?? null;
    },
    pending(): boolean {
      return pending !== null;
    },
  };
}
