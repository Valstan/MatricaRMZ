import 'dotenv/config';
import { db } from './database/db.js';
import { PermissionCode } from './auth/permissions.js';
import { permissions } from './database/schema.js';
import { describeError, logError, logInfo, logWarn } from './utils/logger.js';
import { startUpdateTorrentService } from './services/updateTorrentService.js';
import { startConsistencyDiagnostics } from './services/diagnosticsConsistencyService.js';
import { startAiAgentReportsScheduler } from './services/aiAgentReportsService.js';
import { startAiAgentChatLearningService } from './services/aiAgentChatLearningService.js';
import { startAiChatHistoryCleanup } from './services/ai/aiChatHistoryService.js';
import { startFileCacheEvictionJob } from './services/fileCache.js';
import { startDiagnosticsRetentionJob } from './services/diagnosticsRetentionService.js';
import { startServicePriceSweepJob } from './services/servicePricingService.js';
import { startAiChatDirectWorker } from './services/ai/aiChatAnswerService.js';
import { startAiChatHotlineBridge } from './services/ai/aiChatHotlineBridgeService.js';
import { startAiUsageDigestScheduler } from './services/ai/aiUsageDigestService.js';
import { startLogAnalysisAgent } from './services/ai/logAnalysisAgentService.js';
import { startSyncPipelineSupervisorService, stopSyncPipelineSupervisorService } from './services/syncPipelineSupervisorService.js';
import { startUsersSyncPublisher } from './services/sync/usersSyncPublisherService.js';
import { startWarehouseLocationsSyncPublisher } from './services/sync/warehouseLocationsSyncPublisherService.js';
import { startPpeSyncPublisher } from './services/sync/ppeSyncPublisherService.js';
import { startPpeEmployeeMirror } from './services/ppeEmployeeMirror.js';
import { startSignatureDefaultsSyncPublisher } from './services/sync/signatureDefaultsSyncPublisherService.js';
import { startProductionProgramSyncPublisher } from './services/sync/productionProgramSyncPublisherService.js';
import { startEngineReclamationSyncPublisher } from './services/sync/engineReclamationSyncPublisherService.js';
import { startEngineVisitSyncPublisher } from './services/sync/engineVisitSyncPublisherService.js';
import { startPartInstanceSyncPublisher } from './services/sync/partInstanceSyncPublisherService.js';
import { startOrganizationSyncPublisher } from './services/sync/childrenSyncPublisherService.js';
import { startDictionarySyncPublisher } from './services/sync/dictionarySyncPublisherService.js';
import { startEngineNumbersReconcile } from './services/engineNumbersService.js';
import { startProductCardNumbersReconcile } from './services/productCardNumbersService.js';
import { startAuditStatisticsScheduler } from './services/statisticsAuditService.js';
import { startForcedUpdateJob } from './services/forcedUpdateService.js';
import { startCriticalEventsTelegramService } from './services/criticalEventsTelegramService.js';
import { startUnpublishedRowsGuard } from './services/sync/syncUnpublishedRowsGuard.js';
import { startLlmFailoverGuard } from './services/ai/llmFailoverGuard.js';
import { startDbConnectivityGuard } from './services/dbConnectivityGuard.js';
import { startCriticalEventsMaxService } from './services/criticalEventsMaxService.js';
import { startCriticalEventsKarmanService } from './services/criticalEventsKarmanService.js';
import { ensureMonitoringRoom } from './services/chatMessageService.js';
import { ensureBaseMasterdata } from './services/baseMasterdataService.js';
import { ensureSyncSchemaGuard } from './services/sync/syncSchemaGuard.js';
import { releaseAllLedgerSeqWaiters } from './services/sync/ledgerSeqWatch.js';
import { getInstanceRole, isPrimaryInstance, shouldRunBackgroundJobs } from './services/instanceRole.js';
import { createApp } from './app.js';

if (!process.env.TZ) {
  process.env.TZ = 'Europe/Moscow';
}

const app = createApp();

process.on('uncaughtException', (error) => {
  logError('backend uncaught exception', describeError(error));
  const msg = String(error?.message ?? error ?? '');
  if (msg.includes('EADDRINUSE') || msg.includes('EACCES')) {
    logError('fatal: port is already in use or inaccessible, exiting', { error: msg });
    process.exit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  logError('backend unhandled rejection', describeError(reason));
});

const port = Number(process.env.MATRICA_INSTANCE_PORT ?? process.env.PORT ?? 3001);
// По умолчанию слушаем только localhost и открываем наружу через nginx.
// Для отладки можно выставить HOST=0.0.0.0 (но лучше не делать в проде).
const host = process.env.HOST ?? '127.0.0.1';
const instanceRole = getInstanceRole();
const isPrimary = isPrimaryInstance(instanceRole);
const runBackgroundJobs = shouldRunBackgroundJobs(instanceRole);

async function ensurePermissionsSeeded() {
  const ts = Date.now();
  const codes = Object.values(PermissionCode);
  if (codes.length === 0) return;
  await db
    .insert(permissions)
    .values(codes.map((code) => ({ code, description: code, createdAt: ts })))
    .onConflictDoNothing();
}

async function bootstrap() {
  logInfo(
    'backend instance config',
    {
      host,
      port,
      instanceRole: instanceRole || 'primary',
      isPrimary,
      runBackgroundJobs,
    },
    { critical: true },
  );

  await ensurePermissionsSeeded().catch((e) => {
    logError('permissions seed failed', describeError(e));
  });
  await ensureBaseMasterdata().catch((e) => {
    logError('base masterdata seed failed', describeError(e));
  });
  await ensureSyncSchemaGuard().catch((e) => {
    logError('sync schema guard failed', describeError(e));
    throw e;
  });

  startUpdateTorrentService();
  const intervalMs = Number(process.env.MATRICA_DIAGNOSTICS_INTERVAL_MS ?? 600_000);
  if (runBackgroundJobs) {
    startConsistencyDiagnostics(Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 600_000);
  }
  const reportsEnabled = String(process.env.AI_REPORT_ENABLED ?? 'true').toLowerCase() === 'true';
  if (runBackgroundJobs && reportsEnabled) {
    startAiAgentReportsScheduler();
  }
  if (runBackgroundJobs) {
    startAuditStatisticsScheduler();
    startAiAgentChatLearningService();
    startSyncPipelineSupervisorService();
    // B3/R3: зеркало аккаунтов получает seq только здесь — без публикатора
    // строки users/user_section_access не приезжают инкрементальным pull'ом.
    startUsersSyncPublisher();
    startWarehouseLocationsSyncPublisher();
    startPpeSyncPublisher();
    // Справочник сотрудников (EAV) → строгие карточки СИЗ: без этого зеркала пикеры
    // «Кладовщика» пусты у завода, который не импортирует выгрузку 1С:ЗУП.
    startPpeEmployeeMirror();
    startSignatureDefaultsSyncPublisher();
    // Производственная программа: план ведёт серверная дверь, клиент читает реплику —
    // без публикатора строки не получат номера журнала и не приедут на парк.
    startProductionProgramSyncPublisher();
    // Рекламации двигателя: очередь заездов ведёт серверная дверь, клиент читает
    // реплику — без публикатора строки не получат номера журнала и не приедут на парк.
    startEngineReclamationSyncPublisher();
    // Реестр заездов двигателя: строки ведут триггеры из карточки и рекламаций.
    // Без публикатора заезды не получат номер журнала и не приедут на парк.
    startEngineVisitSyncPublisher();
  // Реестр экземпляров деталей (этап B): строки, помеченные pending, → в журнал.
  startPartInstanceSyncPublisher();
    // Детский и организационный модуль: карточки детей, мероприятия и журнал выдачи
    // ведут серверные двери, клиент читает реплику — без публикатора строки не получат
    // номера журнала и не приедут на парк.
    startOrganizationSyncPublisher();
    startDictionarySyncPublisher();
    // Номера РМЗ: догоняем реестр тем, что накопилось без сверки (карточки, созданные
    // до фичи, и те, что приехали, пока инстанс был перезапущен). Дальше номера выдаёт
    // push-батч — отдельного таймера нет, повод всегда один и тот же: изменилась карточка.
    startEngineNumbersReconcile();
    // Номера карточек ИЗДЕЛИЙ — из своего реестра (`erp_product_card_numbers`).
    // Карточка изделия — та же карточка двигателя (вид различает `product_type`),
    // поэтому повод тот же: изменилась карточка — пора выдать номер.
    startProductCardNumbersReconcile();
    // Сторож дыры «строка в базе без номера в журнале синхронизации» (промт
    // КАРМАНА #510): такая строка лежит в базе, но pull её парку не привезёт
    // никогда — правки в ней молча теряются. Дыру закрыл промт #503, а
    // сторожа не было: если она появится снова, её заметят только по жалобе
    // «подсказка не работает». Сторож только читает и заводит событие в
    // «Критические события» (warn) — в Telegram/МАКС он не идёт.
    startUnpublishedRowsGuard();
    // Сторож отказов ИИ-звена (промт КАРМАНА #675): пул бесплатных аккаунтов
    // Кармана пуст — запросы уходят на платного страхователя. Это штатный
    // fail-open, но видеть надо: событие одно на окно, с числом отказов, и с
    // серьёзностью warn (в Telegram/МАКС и корзину промтов оно не идёт).
    startLlmFailoverGuard();
    // Сторож недоступности PostgreSQL (промт КАРМАНА #915): 03.12.2026 база на
    // секунду перестала отвечать, и под обрыв попали сразу два фоновых воркера —
    // оба стали «критичными ошибками сервера» и ушли в корзину промтов как две
    // разные задачи. Теперь обрыв копится в счётчик, а событие одно на окно:
    // БД отвечает → warn (в ленте видно, в корзину промтов не идёт), не отвечает
    // → error (доходит до владельца).
    startDbConnectivityGuard();
    startCriticalEventsTelegramService();
    // МАКС — второй внешний канал тревог (в чат администратора, Telegram и МАКС).
    // Без токена бота и адресата модуль — честный no-op.
    startCriticalEventsMaxService();
    // Корзина промтов КАРМАНА: критические сообщения об ошибках уходят разработчику
    // сами (промт КАРМАНА #183) — оператору их показывать не надо. Без секрета
    // канала (`PROMPTS_INGEST_SECRET`) модуль — честный no-op.
    startCriticalEventsKarmanService();
    // Комната «Мониторинг завода» в чате программы: тревоги падают в неё, а не в личку
    // администратора. Заводится один раз при старте, чтобы в неё можно было позвать
    // заместителя ДО первой аварии.
    void ensureMonitoringRoom().catch(() => null);
    startAiChatHistoryCleanup();
    // D-073: копии вложений на боксе — кэш; протухшие снимаются, когда Я.Диск подтвердил свою.
    startFileCacheEvictionJob();
    // Решение владельца 04.09: diagnostics_snapshots (server/client/ai_agent_event) — 90 дней.
    startDiagnosticsRetentionJob();
    // Цена «с 1-го числа» из приказа — в карточку услуги ночным проходом, без напоминаний.
    startServicePriceSweepJob();
    // Правило владельца 21.11.2026: машины, отставшие от последнего релиза на
    // 2+ версии и не перезапускавшиеся, обновляются принудительно в 12:30 МСК.
    startForcedUpdateJob();
    startAiChatDirectWorker();
    // D-111: мост очереди ИИваныча в Телефон (живая сессия отвечает, пока DeepSeek не оплачен).
    startAiChatHotlineBridge();
    startAiUsageDigestScheduler();
    startLogAnalysisAgent();
  }

  const server = app.listen(port, host, () => {
    logInfo(`listening on ${host}:${port}`, { host, port, instanceRole: instanceRole || 'primary', runBackgroundJobs }, { critical: true });
  });
  // nginx держит keepalive-пул к upstream с idle 60s; дефолтные 5s Node закрывали сокет
  // первым, и nginx получал «upstream prematurely closed» → спорадические 502 на POST
  // (не ретраятся). Серверные таймауты обязаны быть ДЛИННЕЕ nginx'овских.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // systemd restart шлёт SIGTERM; без обработчика процесс умирает мгновенно и все
  // in-flight запросы обрываются 502-ми у клиентов. Дорабатываем начатое и выходим.
  // Окно остановки — 15 с: ждущий запрос синка держит сокет до конца своего окна (25 с),
  // поэтому ожидания отпускаются заранее (см. shutdown ниже).
  const DRAIN_TIMEOUT_MS = 15_000;
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo('graceful shutdown: draining in-flight requests', { signal }, { critical: true });
    // Опрос Telegram — наружу, `server.close` его не видит: уходящий `getUpdates`
    // пересёкся бы с опросом поднявшегося (рестартовый 409). Обрываем первым делом.
    stopSyncPipelineSupervisorService();
    // Ждущие синка держат сокет до конца окна ожидания (25 с) — дольше окна остановки.
    // Без отпускания `server.close()` не завершается, и остановка заканчивается
    // принудительным выходом с ошибкой в логе (ложная тревога на каждой выкатке).
    const released = releaseAllLedgerSeqWaiters();
    if (released > 0) {
      logInfo('graceful shutdown: released sync waiters', { signal, released }, { critical: true });
    }
    const force = setTimeout(() => {
      // Не ошибка: остановка запланированная (SIGTERM при выкатке), данные не теряются.
      // В ленту «Критических событий» такое идти не должно — см. criticalEventsService.
      logWarn('graceful shutdown: drain timed out, exiting', { signal, drainTimeoutMs: DRAIN_TIMEOUT_MS });
      process.exit(0);
    }, DRAIN_TIMEOUT_MS);
    force.unref();
    // Сокет освобождённого ожидания становится idle уже ПОСЛЕ close() — на Node 18 такой
    // сокет держал бы остановку до конца окна. Поэтому idle-сокеты закрываем повторно,
    // пока сервер не закрылся (на Node 19+ `close()` делает это сам).
    const closeIdle = setInterval(() => server.closeIdleConnections?.(), 500);
    closeIdle.unref();
    server.close(() => {
      clearInterval(closeIdle);
      logInfo('graceful shutdown: server closed', { signal }, { critical: true });
      process.exit(0);
    });
    // Idle keep-alive сокеты не держат close() в Node 18+ (closeIdleConnections внутри),
    // но на всякий случай подталкиваем.
    server.closeIdleConnections?.();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logError(`fatal: port ${port} is already in use on ${host}. Check for duplicate backend processes.`, {
        host,
        port,
        error: String(err),
      });
    } else {
      logError('fatal: server listen error', { host, port, error: String(err) });
    }
    process.exit(1);
  });
}

void bootstrap();

