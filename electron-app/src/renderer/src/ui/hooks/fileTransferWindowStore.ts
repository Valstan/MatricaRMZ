// Состояние окна прогресса передачи файлов: развёрнутое окно или свёрнутая полоса.
//
// ЗАЧЕМ ОТДЕЛЬНЫЙ ФАЙЛ. Окно прогресса и полоса живут в разных местах дерева:
// окно — внутри панели вкладки «Поиск по файлам», полоса — внизу окна программы
// (владелец 15.12.2026: «по щелчку окно прогресса сворачивалось вниз окна программы…
// и кнопка, чтобы обратно развернуть»). Значит, режим должен быть общим — иначе
// кнопка «Свернуть» в окне и кнопка «Развернуть» на полосе не видели бы друг друга.
//
// Хранилище модульное (а не React-контекст): окно и полоса не обязаны быть
// соседями в дереве, а режим должен пережить перемонтирование вкладки.
//
// ПРАВИЛО ОДНО: либо окно, либо полоса. Одновременно оба не показываются — иначе
// оператор увидит одно и то же дважды.

import { useSyncExternalStore } from 'react';

export type FileTransferWindowMode = 'expanded' | 'collapsed';

let mode: FileTransferWindowMode = 'expanded';
const listeners = new Set<() => void>();

/** Подписка на смену режима (для теста и для `useSyncExternalStore`). */
export function subscribeFileTransferWindowMode(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

function snapshot(): FileTransferWindowMode {
  return mode;
}

/** Текущий режим окна прогресса. */
export function getFileTransferWindowMode(): FileTransferWindowMode {
  return mode;
}

/** Переключить режим: окно ⇄ полоса. */
export function setFileTransferWindowMode(next: FileTransferWindowMode): void {
  if (mode === next) return;
  mode = next;
  for (const listener of [...listeners]) listener();
}

/** Развернуть окно прогресса (из полосы). */
export function expandFileTransferWindow(): void {
  setFileTransferWindowMode('expanded');
}

/** Свернуть окно прогресса в полосу (из окна). */
export function collapseFileTransferWindow(): void {
  setFileTransferWindowMode('collapsed');
}

/** Подписка компонента на режим окна прогресса. */
export function useFileTransferWindowMode(): FileTransferWindowMode {
  return useSyncExternalStore(subscribeFileTransferWindowMode, snapshot, snapshot);
}
