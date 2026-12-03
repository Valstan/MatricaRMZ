// Контракт стенда. Интерфейс БД — НАСТОЯЩИЙ, из планшетного слоя:
// `android-app/src/db/asyncSqlite.ts`. Ничего не дублируется.
export type { AsyncSqlite, SqlValue, RunResult } from '@repo/android-app/src/db/asyncSqlite.js';

export type DriverId = 'sqljs' | 'jeep' | 'wasm-opfs';

/** Дополнительные условия прогона (из URL-параметров стенда). */
export type DriverOptions = {
  /**
   * Режим журнала для кандидата на файле: `memory` ⇒ `PRAGMA journal_mode=MEMORY`
   * (без файла-журнала на каждую транзакцию — в OPFS это и есть главная цена).
   */
  journal?: 'default' | 'memory';
};

export type Driver = {
  id: DriverId;
  label: string;
  /** Открыть БД из персистентного хранилища либо создать новую. */
  open(): Promise<import('@repo/android-app/src/db/asyncSqlite.js').AsyncSqlite>;
  /** Явно сохранить БД в хранилище (у драйверов без автосохранения). */
  persist(): Promise<void>;
  /** Размер БД в байтах (0 — неизвестно). */
  size(): Promise<number>;
  /** Заметка о хранилище: чем и как сохраняется. */
  storageNote: string;
};

/** Что измеряем по каждому критерию. */
export type CriterionResult = {
  /** Реплика пережила перезагрузку вкладки. */
  persistReload: boolean;
  /** Pending-очередь не потерялась. */
  pendingQueue: boolean;
  /** Миграция 60 таблиц прошла. */
  migrate60: boolean;
};

export type DriverResult = CriterionResult & {
  id: DriverId;
  label: string;
  storageNote: string;
  /** Ошибка инициализации/прогона (если кандидат не поехал). */
  error: string | null;
  timings: Record<string, number>;
  counts: Record<string, number>;
  bytes: number;
  /** Что ответил движок на `PRAGMA journal_mode` (режим журнала). */
  journalMode: string;
  notes: string[];
};

/** Состояние прогона — переживает перезагрузку страницы (sessionStorage). */
export type BenchState = {
  runId: string;
  drivers: DriverId[];
  index: number;
  phase: 'write' | 'read';
  /** Что насчитано в фазе write — сверяем в фазе read. */
  written: Record<string, unknown>;
  /** Ошибки фазы write: без них отчёт теряет причину падения кандидата. */
  writeErrors: Record<string, string>;
  results: DriverResult[];
  /** Сколько строк наполнять в самой большой клиентской таблице. */
  scaleRows: number;
  /** Сколько pending-строк завести. */
  pendingRows: number;
  /** Режим журнала, заданный прогоном (см. `DriverOptions.journal`). */
  journal: 'default' | 'memory';
};
