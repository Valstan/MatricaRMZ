import { useCallback, useSyncExternalStore } from 'react';

import type { FileTransferProgress } from '@matricarmz/shared';

/**
 * Живой список передач файлов (загрузка/скачивание).
 *
 * Один источник на всё приложение: и полоса прогресса, и подпись под файлом в чате
 * читают отсюда. Передача приходит СОБЫТИЕМ из main, а не ответом на IPC-вызов:
 * вызов `files:upload`/`chat:sendFile` висит до конца операции, и его результат для
 * полосы приходит слишком поздно.
 *
 * ХРАНИЛИЩЕ ОБЩЕЕ, А НЕ ПО ХУКУ. Полоса прогресса теперь живёт В ПАНЕЛИ ВКЛАДКИ
 * (владелец 10.12.2026: «плашки загрузки должны появляться в той вкладке, откуда
 * вызваны»), а панелей вкладок в программе несколько. Если бы каждая подписывалась
 * сама, на каждую вкладку шла бы своя подписка на события — список разошёлся бы
 * между панелями. Поэтому состояние одно на приложение, а хук только читает его.
 */
let transfers: FileTransferProgress[] = [];
const listeners = new Set<() => void>();
let started = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureStarted();
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): FileTransferProgress[] {
  return transfers;
}

/** Подписка на события main — одна на всё приложение. */
function ensureStarted(): void {
  if (started) return;
  const files = typeof window !== 'undefined' ? window.matrica?.files : undefined;
  if (!files?.progressList || !files.onProgress) return;
  started = true;
  // Окно могло открыться посреди операции — добираем текущее состояние списком.
  void files
    .progressList()
    .then((list) => {
      if (Array.isArray(list)) {
        transfers = list;
        emit();
      }
    })
    .catch(() => {});
  files.onProgress((state: FileTransferProgress | null) => {
    if (!state?.id) return;
    const idx = transfers.findIndex((t) => t.id === state.id);
    const next = idx === -1 ? [...transfers, state] : transfers.map((t, i) => (i === idx ? state : t));
    transfers = next;
    emit();
  });
}

export function useFileTransfers(): {
  transfers: FileTransferProgress[];
  byId: (id: string | null | undefined) => FileTransferProgress | null;
} {
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const byId = useCallback(
    (id: string | null | undefined) => {
      if (!id) return null;
      return list.find((t) => t.id === id) ?? null;
    },
    [list],
  );

  return { transfers: list, byId };
}
