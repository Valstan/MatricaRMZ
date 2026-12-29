import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { SyncRunResult, SyncStatus, StuckPendingSummary, PendingExportSummary } from '@matricarmz/shared';

import { STUCK_PENDING_MINUTES } from '@matricarmz/shared';

import { flushPendingEngineReservationReleases } from './engineReservationClient.js';
import {
  countPendingLocalChanges,
  countPendingLocalChangesByTable,
  countStuckPendingLocalChanges,
  hasActiveSession,
  readLastPulledServerSeq,
  runSync,
  sendDiagnosticsSnapshotNow,
  waitForServerChanges,
} from './syncService.js';
import { isOfflineSyncError } from './sync/syncErrorClassifier.js';
import { readPendingExportState } from './sync/pendingExportState.js';
import { getSyncHost } from './syncHost.js';
import { computeLocalDirtyAction, computeNextSyncDelayMs, computeWakeIdlePauseMs } from './sync/syncScheduling.js';
import { SLOW_LOOP_P99_MS, lagMetadata } from './eventLoopLagMetrics.js';
import type { EventLoopLag } from './eventLoopLagMetrics.js';
import { logPerfWarn } from './logService.js';
import { SettingsKey, settingsGetString, settingsSetNumber, settingsSetString } from './settingsStore.js';
import type { SyncControl } from './syncControl.js';

type RunSyncOpts = Parameters<typeof runSync>[3];
type ProgressHandler = NonNullable<NonNullable<RunSyncOpts>['progress']>['onProgress'];

function nowMs() {
  return Date.now();
}

/** Сколько сервер держит ждущий запрос. Ответ приходит раньше, если новости есть. */
const WAKE_HOLD_MS = 25_000;
/** Пауза перед повторным ожиданием после ошибки сети (сервер лёг, вырвали кабель). */
const WAKE_ERROR_PAUSE_MS = 15_000;
/** Пауза, когда сервер отвечает отказом по правам (токен отняли на сервере). */
const WAKE_UNAUTHORIZED_PAUSE_MS = 30_000;
/** Пауза, пока в клиента не вошли: проверка локальная, в сеть не ходим. */
const WAKE_NO_SESSION_PAUSE_MS = 2_000;
/** Нижний зазор между синками, запущенными пробуждением: буря правок — один синк. */
const WAKE_MIN_GAP_MS = 1_000;
/** Пауза, когда после синка курсор так и не догнал номер сервера (защита от петли). */
const WAKE_STALL_PAUSE_MS = 5_000;
/** Как часто сторож смотрит, не появилось ли своей несинканной работы. */
const LOCAL_WATCH_MS = 1_000;
/**
 * Как часто пересчитываем застрявшие строки. Проба идёт по всем таблицам реплики
 * (COUNT + MIN(updated_at)), поэтому — раз в полминуты, а не на каждом тике сторожа.
 */
const STUCK_PROBE_INTERVAL_MS = 30_000;
/**
 * Как часто перечитываем остатки файлов-выгрузок. Файлы крупные, но меняются редко, а
 * разбор кэшируется по (имя, размер, mtime) — поэтому полминуты хватает с запасом.
 */
const EXPORT_PROBE_INTERVAL_MS = 30_000;
/** Проба COUNT каждую секунду обязана быть миллисекундной — иначе сторож сам вешает цикл. */
const SLOW_PROBE_MS = 500;
/** Полный прогон дольше этого — аномалия, достойная серверного лога. */
const SLOW_RUN_MS = 30_000;
const LOCAL_RETRY_MIN_MS = 5_000;
const LOCAL_RETRY_MAX_MS = 60_000;

export class SyncManager implements SyncControl {
  private state: SyncStatus['state'] = 'idle';
  private lastSyncAt: number | null = null;
  private lastError: string | null = null;
  /**
   * Причина последнего неуспешного прогона — в том числе офлайн-класса (ошибку
   * «нужна сеть» в `lastError` обнуляют: машина не в сети — это не поломка).
   * В отчёте администратору причина нужна всегда, иначе тревога уходит без
   * объяснения (инцидент 26.11.2026, PC20).
   */
  private lastFailureReason: string | null = null;
  /**
   * Причина отказа, уже записанная в базу (`sync.lastFailureReason`). Нужна, чтобы
   * не писать в базу на каждом прогоне синка, когда причина не менялась.
   */
  private persistedFailureReason: string | null = null;
  private lastResult: SyncRunResult | null = null;
  private timer: NodeJS.Timeout | null = null;
  private nextAt: number | null = null;
  private inFlight = false;
  /**
   * Был ли прогон синка с момента запуска программы. До первого прогона старые
   * `pending`-строки (машина была выключена) — ещё не застрявшая очередь: их
   * сейчас отправит первый же синк. Снимок диагностики до него поднимал ложную
   * тревогу на старте (PC34, 29.12.2026: строка ушла через 3 минуты после алерта).
   */
  private syncAttempted = false;
  /** Текущий прогон (с его же уборкой в finally); null — синка сейчас нет. */
  private chain: Promise<SyncRunResult> | null = null;
  /** Уже поставленный в очередь следующий прогон: глубже одного не копим. */
  private pending: Promise<SyncRunResult> | null = null;
  private baseIntervalMs = 5 * 60_000;
  private consecutiveErrors = 0;
  private readonly onProgress?: ProgressHandler;
  /** Пробуждение сервером: выключается навсегда, если сервер старее клиента. */
  private wakeEnabled = true;
  private wakeRunning = false;
  private wakeGeneration = 0;
  private lastWakeSyncAt: number | null = null;
  private localTimer: NodeJS.Timeout | null = null;
  private localBusy = false;
  private lastPendingRows: number | null = null;
  /** Застрявшие неотправленные строки; null — проба ещё ни разу не считалась. */
  private stuckPending: StuckPendingSummary | null = null;
  private lastStuckProbeAt = 0;
  /** Проба застрявших строк идёт: не накладываем пробы на пробы. */
  private stuckProbeRunning = false;
  /**
   * Неотправленные данные, выгруженные в файл на машине: их нет на сервере, и пока файл
   * лежит, оператор должен об этом знать (жалоба 23.11.2026). null — выгрузок нет.
   */
  private pendingExport: PendingExportSummary | null = null;
  private lastExportProbeAt = 0;
  private lastDirtySyncAt: number | null = null;
  private localRetryDelayMs = LOCAL_RETRY_MIN_MS;
  /**
   * Замер пауз главного потока. Инъекция, а не импорт: `syncManager` собирается и в
   * планшетный web-бандл, где `node:perf_hooks` нет. Без замера (`main` -> null) синк
   * работает как раньше и просто не пишет метрику.
   */
  private readonly readLag: () => EventLoopLag | null;

  constructor(
    private readonly db: BetterSQLite3Database,
    private readonly clientId: string,
    private apiBaseUrl: string,
    opts?: {
      onProgress?: ProgressHandler;
      readLag?: () => EventLoopLag | null;
    },
  ) {
    this.onProgress = opts?.onProgress;
    this.readLag = opts?.readLag ?? (() => null);
  }

  setApiBaseUrl(next: string) {
    this.apiBaseUrl = next;
  }

  getApiBaseUrl() {
    return this.apiBaseUrl;
  }

  private async refreshApiBaseUrlFromDb() {
    try {
      const next = (await settingsGetString(this.db, SettingsKey.ApiBaseUrl))?.trim() ?? '';
      if (next) this.apiBaseUrl = next;
    } catch {
      // ignore
    }
  }

  getStatus(): SyncStatus {
    const now = nowMs();
    const nextAutoSyncInMs = this.nextAt == null ? null : Math.max(0, this.nextAt - now);
    return {
      state: this.state,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      lastFailureReason: this.lastFailureReason,
      lastResult: this.lastResult,
      nextAutoSyncInMs,
      stuckPending: this.stuckPending,
      pendingExport: this.pendingExport,
    };
  }

  /**
   * Абсолютное время страховочного тика. Нужно воркеру: в main кэш статуса живёт без
   * связи с движком, и обратный отсчёт он считает сам — иначе `nextAutoSyncInMs`
   * «замирал» бы на значении последней отправки.
   */
  getNextAutoSyncAt(): number | null {
    return this.nextAt;
  }

  /** Движок живёт в этом же процессе — файл базы отпускает `resetLocalDatabase`. */
  async releaseDatabase(): Promise<void> {
    this.stopAuto();
  }

  /** Останавливать нечего: таймеров и соединений сверх `db` у движка нет. */
  dispose(): void {
    this.stopAuto();
  }

  /**
   * Автоматическая синхронизация. Работают три источника, все — через `runOnce`,
   * то есть параллельных прогонов по-прежнему не бывает:
   *
   * 1. **Пробуждение сервером** — ждущий запрос `/ledger/state/wait` висит и отвечает
   *    в тот же миг, когда в журнале появилось что-то новее нашего курсора. Отсюда
   *    сообщения чата и правки соседней машины приезжают за секунду, а не за минуты.
   * 2. **Сторож своих правок** — раз в секунду дешёвая проба локальной БД; запись
   *    оператора уезжает сразу, не дожидаясь тика.
   * 3. **Интервал** (`intervalMs`) — страховка: сеть/сервер/сессия могли подвести,
   *    и тогда синк всё равно случится сам.
   */
  startAuto(intervalMs: number) {
    this.baseIntervalMs = Math.max(10_000, Number(intervalMs) || 5 * 60_000);
    this.stopAuto();
    this.scheduleNext(this.baseIntervalMs);
    this.startServerWake();
    this.startLocalWatch();
    // Остатки выгрузок — сразу: после пересборки базы программа перезапускается, и
    // оператор должен увидеть, что его неотправленные данные лежат файлом, не дожидаясь
    // первого синка.
    void this.refreshPendingExport(true);
  }

  private scheduleNext(delayMs: number) {
    if (this.timer) clearTimeout(this.timer);
    this.nextAt = nowMs() + delayMs;
    this.timer = setTimeout(() => {
      void this.tick(this.baseIntervalMs);
    }, delayMs);
  }

  stopAuto() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    this.stopServerWake();
    this.stopLocalWatch();
  }

  private startServerWake() {
    if (!this.wakeEnabled || this.wakeRunning) return;
    this.wakeRunning = true;
    const generation = ++this.wakeGeneration;
    void this.wakeLoop(generation).finally(() => {
      if (generation === this.wakeGeneration) this.wakeRunning = false;
    });
  }

  private stopServerWake() {
    // Висящий запрос не обрываем: он сам закроется по окну ожидания, а поколение
    // уже сменилось — его результат не запустит ни синка, ни следующего круга.
    this.wakeGeneration += 1;
    this.wakeRunning = false;
  }

  private async wakeLoop(generation: number) {
    while (generation === this.wakeGeneration && this.wakeEnabled) {
      // Пока в клиента не вошли, ждать нечего: спрашиваем локально и дёшево, чтобы
      // сразу после входа первая же правка приехала мгновенно, а не после паузы.
      if (!(await hasActiveSession(this.db).catch(() => false))) {
        await sleep(WAKE_NO_SESSION_PAUSE_MS);
        continue;
      }
      let result: Awaited<ReturnType<typeof waitForServerChanges>>;
      const startedAt = nowMs();
      try {
        await this.refreshApiBaseUrlFromDb();
        const since = await readLastPulledServerSeq(this.db);
        result = await waitForServerChanges(this.db, this.apiBaseUrl, since, WAKE_HOLD_MS);
      } catch (e) {
        result = { ok: false, unsupported: false, status: null, error: String(e) };
      }
      if (generation !== this.wakeGeneration) return;

      if (!result.ok) {
        if (result.unsupported) {
          // Сервер старее клиента: молча живём на интервале и сторожe своих правок.
          this.wakeEnabled = false;
          return;
        }
        // Сессии нет или её отняли: ждать нечего, пока оператор не войдёт заново —
        // держим редкий круг, чтобы не долбить сервер отказами.
        const unauthorized = result.status === 401 || result.status === 403;
        await sleep(unauthorized ? WAKE_UNAUTHORIZED_PAUSE_MS : WAKE_ERROR_PAUSE_MS);
        continue;
      }
      if (!result.changed) {
        // Сервер обязан был держать запрос до конца окна. Если он ответил пустым
        // сразу (заглушка, прокси, чужая версия) — добираем остаток сами, иначе
        // цикл станет петлёй без передышки.
        await sleep(computeWakeIdlePauseMs(nowMs() - startedAt, WAKE_HOLD_MS));
        continue;
      }

      // Нижний зазор: десять правок подряд на сервере дают один догоняющий синк.
      const sinceLast = this.lastWakeSyncAt == null ? Number.POSITIVE_INFINITY : nowMs() - this.lastWakeSyncAt;
      if (sinceLast < WAKE_MIN_GAP_MS) await sleep(WAKE_MIN_GAP_MS - sinceLast);
      if (generation !== this.wakeGeneration) return;
      this.lastWakeSyncAt = nowMs();
      const run = await this.runOnce(this.progressOpts()).catch(() => undefined);
      if (generation !== this.wakeGeneration) return;

      // Синк отказал (сервер жив, но не пускает) — сервер тут же снова скажет «новости
      // есть», и без паузы круг стал бы запросом в секунду.
      if (!run?.ok) {
        await sleep(WAKE_ERROR_PAUSE_MS);
        continue;
      }
      // Курсор не догнал номер, о котором сказал сервер: либо за это время пришло ещё,
      // либо мы почему-то не двигаемся. Первое подождёт полсекунды, второе не закрутится.
      const cursor = await readLastPulledServerSeq(this.db).catch(() => 0);
      if (cursor < result.serverLastSeq) await sleep(WAKE_STALL_PAUSE_MS);
    }
  }

  private startLocalWatch() {
    if (this.localTimer) return;
    this.localTimer = setInterval(() => void this.localWatchTick(), LOCAL_WATCH_MS);
    this.localTimer.unref?.();
  }

  private stopLocalWatch() {
    if (this.localTimer) clearInterval(this.localTimer);
    this.localTimer = null;
    this.lastPendingRows = null;
    this.localRetryDelayMs = LOCAL_RETRY_MIN_MS;
  }

  private async localWatchTick() {
    // Проба застрявших строк (и снимок диагностики, который она шлёт) идут
    // ДАЖЕ во время прогона синка: когда цикл висит (pull на планшете шёл и
    // 38 минут), именно тогда серверу нужна правда об очереди. Раньше всё это
    // уходило под `inFlight` — и на висящем pull'е снимок не уходил никогда
    // (инцидент 25.11.2026, M229).
    void this.refreshStuckPendingSafely();
    if (this.localBusy || this.inFlight) return;
    this.localBusy = true;
    try {
      const probeStartedAt = nowMs();
      const pendingRows = await countPendingLocalChanges();
      const probeMs = nowMs() - probeStartedAt;
      if (probeMs >= SLOW_PROBE_MS) {
        const byTable = await countPendingLocalChangesByTable().catch(() => []);
        const slowest = [...byTable].sort((a, b) => b.ms - a.ms).slice(0, 3);
        logPerfWarn(this.db, this.apiBaseUrl, 'local-probe', `slow local pending probe: ${probeMs}ms`, {
          action: 'localWatch',
          ms: probeMs,
          slowest: slowest.map((s) => `${s.table}=${s.ms}ms/${s.n}`),
        });
      }
      const action = computeLocalDirtyAction({
        pendingRows,
        lastPendingRows: this.lastPendingRows,
        nowMs: nowMs(),
        lastDirtySyncAtMs: this.lastDirtySyncAt,
        retryDelayMs: this.localRetryDelayMs,
        minRetryDelayMs: LOCAL_RETRY_MIN_MS,
        maxRetryDelayMs: LOCAL_RETRY_MAX_MS,
      });
      this.localRetryDelayMs = action.nextRetryDelayMs;
      if (pendingRows >= 0) this.lastPendingRows = pendingRows;
      await this.refreshPendingExport();
      if (!action.sync) return;
      this.lastDirtySyncAt = nowMs();
      await this.runOnce(this.progressOpts()).catch(() => undefined);
    } finally {
      this.localBusy = false;
    }
  }

  /** Проба застрявших строк — вне `inFlight`, но без наложения проб на пробу. */
  private async refreshStuckPendingSafely(): Promise<void> {
    if (this.stuckProbeRunning) return;
    this.stuckProbeRunning = true;
    try {
      await this.refreshStuckPending();
    } catch {
      // проба не удалась — прошлое значение честнее, чем «застрявших нет»
    } finally {
      this.stuckProbeRunning = false;
    }
  }

  /**
   * Пересчёт застрявших строк — с троттлингом: проба идёт по всем таблицам реплики.
   * Проба не удалась — оставляем прошлое значение (оно честнее, чем «застрявших нет»).
   */
  private async refreshStuckPending(): Promise<void> {
    const now = nowMs();
    if (now - this.lastStuckProbeAt < STUCK_PROBE_INTERVAL_MS) return;
    this.lastStuckProbeAt = now;
    const probe = await countStuckPendingLocalChanges().catch(() => null);
    if (!probe) return;
    this.stuckPending = {
      count: probe.count,
      oldestPendingAt: probe.oldestPendingAt,
      thresholdMinutes: STUCK_PENDING_MINUTES,
      // Потабличный разбор нужен для отчёта администратору («что именно не уходит»):
      // в сводке он не помещается, а в отчёте без него пришлось бы гадать.
      ...(probe.byTable && probe.byTable.length > 0 ? { byTable: probe.byTable } : {}),
    };
    // Очередь застряла — сервер должен видеть это ДАЖЕ если цикл синка висит или
    // падает: android-парк не прислал ни одного снимка `scope='client'`, и
    // автолечение очередь не видело (инцидент 25.11.2026). Троттлинг отправки —
    // внутри (раз в 10 минут), звать можно на каждой пробе.
    if (probe.count > 0 && this.syncAttempted) {
      void sendDiagnosticsSnapshotNow(this.db, this.apiBaseUrl, this.clientId).catch(() => {});
    }
  }

  /**
   * Пересчёт остатков выгрузок на машине. Файлы появляются и исчезают редко (пересборка
   * базы, отмена полной загрузки, реплей), поэтому хватает редкой пробы; читать их на
   * каждый тик сторожа — лишняя работа с диском.
   */
  private async refreshPendingExport(force = false): Promise<void> {
    const now = nowMs();
    if (!force && now - this.lastExportProbeAt < EXPORT_PROBE_INTERVAL_MS) return;
    this.lastExportProbeAt = now;
    const state = await readPendingExportState(getSyncHost().userDataPath()).catch(() => null);
    if (!state) return;
    this.pendingExport = state.files.length > 0 ? state : null;
  }

  private progressOpts(): RunSyncOpts {
    return {
      progress: {
        mode: 'incremental',
        startedAt: nowMs(),
        ...(this.onProgress ? { onProgress: this.onProgress } : {}),
      },
    };
  }

  /**
   * Синхронизация «по требованию». Параллельных синков по-прежнему нет, но занятость
   * больше НЕ отвечает чужим результатом.
   *
   * Было: при идущем синке возвращался `lastResult` ПРОШЛОГО прогона — то есть на вопрос
   * «синхронизируй и скажи, как прошло» приходило бодрое `ok: true` от работы, которая
   * закончилась раньше, чем вызывающий вообще что-то изменил. Вызывающий верил и читал
   * реплику, где его данных ещё нет. Так ломалась дефектовка: личные номера экземпляров
   * появлялись со второго-третьего нажатия — не потому, что «долго считается», а потому
   * что показ опережал синк (GOTCHAS M134).
   *
   * Стало: обращение во время чужого синка ЖДЁТ его и запускает свежий — идущий мог
   * стартовать до изменения, которого ждёт вызывающий, и его результат ничего не
   * доказывает. Очередь глубиной один: десять нажатий подряд дают один догоняющий
   * прогон, а не десять.
   */
  async runOnce(opts?: Parameters<typeof runSync>[3]): Promise<SyncRunResult> {
    const current = this.chain;
    if (current) {
      if (this.pending) return this.pending;
      // Цепляемся за `current` — это прогон ВМЕСТЕ с его уборкой, поэтому к моменту
      // рекурсии `this.chain` уже пуст и новый прогон стартует, а не встаёт в очередь.
      const queued = current
        .catch(() => undefined)
        .then(() => {
          this.pending = null;
          return this.runOnce(opts);
        });
      this.pending = queued;
      return queued;
    }
    const run = this.runNow(opts).finally(() => {
      if (this.chain === run) this.chain = null;
    });
    this.chain = run;
    return run;
  }

  private async runNow(opts?: Parameters<typeof runSync>[3]): Promise<SyncRunResult> {
    this.inFlight = true;
    this.syncAttempted = true;

    this.state = 'syncing';
    this.lastError = null;
    try {
      // UI читает apiBaseUrl из SQLite, а менеджер живёт в памяти.
      // Перед каждым синком подхватываем актуальную конфигурацию.
      await this.refreshApiBaseUrlFromDb();
      // Замер ровно окна прогона: сколько ждал главный поток, пока применялся pull.
      this.readLag();
      const runStartedAt = nowMs();
      const r = await runSync(this.db, this.clientId, this.apiBaseUrl, opts);
      const runMs = nowMs() - runStartedAt;
      const lag = this.readLag();
      if (runMs >= SLOW_RUN_MS) {
        logPerfWarn(this.db, this.apiBaseUrl, 'sync-run', `slow sync run: ${runMs}ms`, {
          action: 'run',
          ms: runMs,
          pulled: Number(r.pulled ?? 0),
          pushed: Number(r.pushed ?? 0),
          ...lagMetadata(lag),
        });
      }
      if (lag && lag.p99Ms >= SLOW_LOOP_P99_MS) {
        logPerfWarn(
          this.db,
          this.apiBaseUrl,
          'sync-loop-lag',
          `main thread stalled during sync: p99=${lag.p99Ms}ms max=${lag.maxMs}ms`,
          {
            action: 'run',
            pulled: Number(r.pulled ?? 0),
            ...lagMetadata(lag),
          },
        );
      }
      const offline = !r.ok && isOfflineSyncError(r.error ?? '');
      this.lastResult = r;
      if (r.ok) {
        this.lastSyncAt = nowMs();
        // Время последнего успешного прогона — В БАЗЕ: счётчик в памяти после
        // перезапуска пуст, и отчёт администратору читался как «последний успешный
        // синк: не было» (инцидент 26.11.2026, тревога на PC20).
        void settingsSetNumber(this.db, SettingsKey.LastSuccessfulSyncAt, this.lastSyncAt).catch(() => {});
      }
      // Ф2: досылаем снятия резерва, сделанные оффлайн у станка. Сеть только что
      // была — момент лучший. БЕЗ await: флеш ходит по сети, а мы ещё под inFlight,
      // и его ретраи задержали бы следующий синк на всё время недоступности сервера.
      if (r.ok) {
        void flushPendingEngineReservationReleases(this.db, this.db, this.apiBaseUrl).catch(() => 0);
      }
      this.state = r.ok || offline ? 'idle' : 'error';
      this.lastError = !r.ok && !offline ? (r.error ?? 'unknown') : null;
      // Причина отказа остаётся даже для офлайн-класса: в отчёте администратору
      // «Ошибка синка» не должна молчать (инцидент 26.11.2026).
      this.lastFailureReason = r.ok ? null : (r.error ?? 'unknown error');
      // Причина отказа — В БАЗЕ, а не в памяти: тревогу «очередь застряла» поднимает
      // сервер по снимку диагностики, а снимок уходит уже после перезапуска
      // программы, где счётчик в памяти пуст (то же, что с «последним успешным
      // синком»). Без этого авто-аларм уходит без объяснения (инцидент 02.12.2026,
      // PC51 — промт КАРМАНА #631: в записи `lastError` был пуст).
      //
      // Пишем только при смене значения: прогон синка ходит часто, а причина отказа
      // между прогонами обычно одна и та же (или пустая). Длина ограничена — снимок
      // уходит на сервер, где длина причины в контракте ограничена.
      const reason = (this.lastFailureReason ?? '').slice(0, 500);
      if (this.persistedFailureReason !== reason) {
        this.persistedFailureReason = reason;
        void settingsSetString(this.db, SettingsKey.LastSyncFailureReason, reason).catch(() => {});
      }
      return r;
    } finally {
      this.inFlight = false;
      // Реплей выгрузок отработал внутри прогона: остатки могли исчезнуть (реплей удалил
      // файл) или остаться (реплей частичный). Статус должен показать это сразу, а не
      // через полминуты сторожа.
      await this.refreshPendingExport(true);
    }
  }

  private async tick(baseIntervalMs: number) {
    const startedAt = nowMs();
    const r = await this.runOnce({
      progress: {
        mode: 'incremental',
        startedAt,
        ...(this.onProgress ? { onProgress: this.onProgress } : {}),
      },
    });

    const offline = !r.ok && isOfflineSyncError(r.error ?? '');
    const { nextDelayMs, nextConsecutiveErrors } = computeNextSyncDelayMs({
      baseIntervalMs,
      resultOk: r.ok,
      pulled: Number(r.pulled ?? 0),
      pushed: Number(r.pushed ?? 0),
      offline,
      consecutiveErrors: this.consecutiveErrors,
    });
    this.consecutiveErrors = nextConsecutiveErrors;
    // Только перепланируем страховочный тик: `startAuto` перезапустил бы заодно
    // пробуждение и сторожа, а ещё (как было до 09.2026) СДВИНУЛ бы базовый
    // интервал на только что посчитанную задержку — и база ползла вниз навсегда.
    this.scheduleNext(nextDelayMs);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.max(0, ms));
    t.unref?.();
  });
}
