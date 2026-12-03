import { useRef } from 'react';

// Serializes draft autosave vs commit-time clear. A debounced autosave that is
// still in flight when the operator hits «Сохранить» lands AFTER the clear and
// resurrects the draft (deletedAt: null) — the card then pops up on next start
// as an «unsaved» ghost. Originally fixed inline in WorkOrderDetailsPage
// (draftWriteRef); this hook propagates the same guard to every card page.

/** Сколько раз подряд ждём новые записи, появившиеся уже во время ожидания. */
const MAX_DRAFT_WRITE_ROUNDS = 5;

export function useDraftWriteGuard() {
  // ВСЕ записи в полёте, а не только последняя: два автосейва в полёте (таймер
  // сработал, потом рендер снова вооружил таймер) — первый мог лечь ПОСЛЕ снятия
  // черновика и воскресить его. Ждём все.
  const writesRef = useRef<Set<Promise<unknown>>>(new Set());

  /** Run a draft upsert, tracking it so a concurrent clear can wait it out. */
  async function guardDraftWrite<T>(fn: () => Promise<T>): Promise<T> {
    const write = fn();
    writesRef.current.add(write);
    try {
      return await write;
    } finally {
      writesRef.current.delete(write);
    }
  }

  /** Wait for in-flight draft upserts (if any) before clearing the draft. */
  async function awaitPendingDraftWrite() {
    for (let round = 0; round < MAX_DRAFT_WRITE_ROUNDS; round += 1) {
      const pending = [...writesRef.current];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  /**
   * Снять черновик так, чтобы его не воскресил поздний автосейв.
   *
   * ПОРЯДОК (инцидент 03.12.2026: «черновик остаётся висеть в панели „Черновики“
   * после сохранения карточки»):
   *   1. сессия чистая — с этого момента автосейв больше не вооружается;
   *   2. снят уже вооружённый таймер автосейва;
   *   3. дождались всех записей в полёте (поздняя запись легла бы ПОСЛЕ снятия
   *      и воскресила черновик через `deletedAt: null`);
   *   4. сняли черновик.
   *
   * Пункт 1 обязателен и идёт ПЕРВЫМ: пока сессия «грязная», любая перерисовка
   * (а после сохранения карточки перерисовок много — ресид, оверлей, смена вкладки)
   * вооружает таймер автосейва заново, и черновик появляется снова.
   */
  async function clearDraftSafely(args: {
    /** Снять признак несохранённых правок (страница знает, как это у неё). */
    markSessionClean: () => void;
    /** Снять уже вооружённый таймер автосейва (если он есть). */
    cancelTimer?: () => void;
    /** Само снятие черновика. */
    clear: () => Promise<unknown>;
  }): Promise<void> {
    args.markSessionClean();
    args.cancelTimer?.();
    await awaitPendingDraftWrite();
    try {
      await args.clear();
    } catch {
      // best-effort: снятие черновика не имеет права ронять сохранение карточки
    }
  }

  return { guardDraftWrite, awaitPendingDraftWrite, clearDraftSafely };
}
