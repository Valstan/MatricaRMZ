import { moscowReportDateTime } from './dateTime.js';

/**
 * Что считать «застрявшей» неотправленной строкой.
 *
 * Зачем: инцидент 16.11.2026 — клиент держал 617 строк `attribute_values` в `pending`
 * неделями. Они не уходили на сервер, оператор об этом не знал, а серверное автолечение
 * упиралось в дневной бюджет и скипалось молча. Сторож нужен с обеих сторон: клиент
 * показывает оператору «застряло», сервер — владельцу.
 *
 * Порог 15 минут: синк у клиента ходит раз в минуту и будится немедленно на своей
 * правке, поэтому неотправленная строка старше 15 минут — это уже не «в пути».
 */

/** Порог «застряло», минут. */
export const STUCK_PENDING_MINUTES = 15;

/** Порог «застряло», мс. */
export const STUCK_PENDING_MS = STUCK_PENDING_MINUTES * 60_000;

export type StuckPendingSummary = {
  /** Сколько строк висит в `pending`/`error` дольше порога. */
  count: number;
  /** Когда застряла самая старая из них (unix-мс); `null` — застрявших нет. */
  oldestPendingAt: number | null;
  /** Порог, по которому считалось (минуты) — подпись в UI рисует именно его. */
  thresholdMinutes: number;
  /**
   * Потабличный разбор — по нему видно, ЧТО именно не уходит (нужно для отчёта
   * администратору). Необязателен: старый воркер шлёт сводку без него.
   */
  byTable?: StuckPendingTableStat[];
};

/** Момент, раньше которого неотправленная строка считается застрявшей. */
export function stuckPendingCutoff(now: number, minutes: number = STUCK_PENDING_MINUTES): number {
  return now - Math.max(1, Math.floor(minutes)) * 60_000;
}

/**
 * Отсечка «застряла» с учётом пересборки реплики.
 *
 * Инцидент 02.12.2026, PC78 (промт КАРМАНА #675): машина пересобирала реплику по
 * команде сервера, и всё это время push не шёл — строки оператора копились в
 * очереди и через 15 минут счётчик поднимал тревогу. Очередь ждала не застоя, а
 * конца пересборки: как только пересборка догнала журнал, всё ушло само
 * (PC78 — 10:34:59, тревога была в 10:24:58).
 *
 * Правило: застрявшей считается строка, которая **к началу пересборки уже была
 * старше порога**. Всё, что было «в пути» (не дожило до порога), ждёт конца
 * пересборки и застрявшим не считается.
 *
 * Инцидент 02.12.2026, PC79 (промт КАРМАНА #687): правило «висела ДО пересборки —
 * значит застряла» было слишком грубым. Строки PC79 (операция приёмки на 10:26:56 и
 * её 129 строк списка деталей) к началу пересборки висели всего несколько минут —
 * они были **в пути**, а не в застое: машина сама ушла в пересборку (свой авто-ремонт
 * на `sync_conflict`) и после неё увезла их на сервер (очередь обнулилась в 10:52,
 * потерь нет). По старому правилу они считались «застрявшими до пересборки» — и тревога
 * уходила ложная.
 *
 * Отсюда отсечка: строка застряла, если она старше порога СЕЙЧАС **и** была старше
 * порога к началу пересборки. То есть отсечка опускается к «началу пересборки минус
 * порог», а не к самому началу пересборки.
 *
 * Уже просроченная к началу пересборки строка отсрочки не получает: пересборка её не
 * спасёт, и про неё тревога обязана прозвучать.
 */
export function stuckPendingCutoffSince(
  now: number,
  minutes: number = STUCK_PENDING_MINUTES,
  rebuildStartedAt?: number | null,
): number {
  const base = stuckPendingCutoff(now, minutes);
  const started = Number(rebuildStartedAt ?? 0);
  if (!Number.isFinite(started) || started <= 0) return base;
  return Math.min(base, started - Math.max(1, Math.floor(minutes)) * 60_000);
}

/**
 * Ждёт ли очередь конца пересборки (а не застряла по-настоящему).
 *
 * Различие одно — по времени: строка, которая к началу пересборки ещё не дожила до
 * порога, была «в пути» и ждёт конца пересборки; строка, которая к началу пересборки
 * УЖЕ была старше порога, — застряла по-настоящему (пересборка её не спасёт).
 *
 * Порог нужен здесь по той же причине, что и в отсечке: «висела до пересборки» само
 * по себе ничего не значит — строка, провисевшая до пересборки минуту, была в пути.
 * Инцидент 02.12.2026, PC79 (промт КАРМАНА #687).
 */
export function queueWaitsForRebuild(args: {
  /** Время самой старой зависшей строки (unix-мс). */
  oldestPendingAt?: number | null;
  /** Когда началась пересборка (unix-мс). */
  rebuildStartedAt?: number | null;
  /** Порог «застряло», минут (по умолчанию — 15). */
  thresholdMinutes?: number;
}): boolean {
  const oldest = Number(args.oldestPendingAt ?? 0);
  const started = Number(args.rebuildStartedAt ?? 0);
  if (!Number.isFinite(oldest) || oldest <= 0) return false;
  if (!Number.isFinite(started) || started <= 0) return false;
  const minutes = Math.max(1, Math.floor(Number(args.thresholdMinutes ?? STUCK_PENDING_MINUTES)));
  return oldest >= started - minutes * 60_000;
}

/**
 * Застряла ли строка. `updated_at` — время последней правки строки: пока строка висит
 * и не уезжает, её никто не трогает, поэтому оно и есть «с какого момента зависла».
 */
export function isStuckPending(
  updatedAt: number | null | undefined,
  now: number,
  minutes: number = STUCK_PENDING_MINUTES,
): boolean {
  if (updatedAt == null) return false;
  const ts = Number(updatedAt);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return ts < stuckPendingCutoff(now, minutes);
}

export function emptyStuckPendingSummary(minutes: number = STUCK_PENDING_MINUTES): StuckPendingSummary {
  return { count: 0, oldestPendingAt: null, thresholdMinutes: minutes };
}

/** Возраст самой старой застрявшей строки в минутах; меньше минуты округляем вверх до 1. */
export function stuckAgeMinutes(oldestPendingAt: number | null, now: number): number {
  if (oldestPendingAt == null) return 0;
  const diff = now - Number(oldestPendingAt);
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.max(1, Math.ceil(diff / 60_000));
}

/** Разбор застрявших строк по таблицам — часть отчёта администратору. */
export type StuckPendingTableStat = {
  /** Таблица реплики, в которой строки висят (`attribute_values`, `entities`, …). */
  table: string;
  /** Сколько строк застряло в этой таблице. */
  n: number;
  /** Когда застряла самая старая из них (unix-мс). */
  oldestPendingAt: number | null;
};

/**
 * Машина пересобирает локальную реплику.
 *
 * Что было (инцидент 02.12.2026, машины PC76 и PC34 — промт КАРМАНА #635): отчёт
 * говорил «строки не уходят на сервер» — и владелец читал это как риск потери данных.
 * На деле машина пересобирала реплику по команде сервера: курсор pull'а откатился,
 * восстановленные строки получили старый `updated_at`, и через 15 минут счётчик
 * «застряло» сработал. Очередь обнулилась сама, когда пересборка догнала журнал.
 *
 * Пересборка — это НЕ потерянные строки, а работа машины. Отчёт обязан называть её
 * причиной, а не прятать: без этого playbook («найти причину по разбору по таблицам»)
 * уводит в сторону.
 */
export type StuckPendingRebuild = {
  /** Курсор pull'а до отката (unix-значение номера записи журнала). */
  fromSeq: number | null;
  /** Курсор pull'а сейчас. */
  toSeq: number | null;
  /** Когда сервер заказал пересборку (unix-мс) — если заказывал. */
  requestedAt?: number | null;
  /**
   * Когда пересборка началась (unix-мс) — самый ранний правдоподобный момент.
   *
   * Зачем: инцидент 02.12.2026, PC78 (промт КАРМАНА #675). Машина пересобирала
   * реплику по команде сервера, и всё это время push не шёл — строки оператора
   * копились в очереди и через 15 минут счётчик «застряло» поднимал тревогу.
   * Очередь ждала не застоя, а конца пересборки. Отличать эти два состояния можно
   * по времени: строка, появившаяся ПОСЛЕ начала пересборки, ждёт конца
   * пересборки; строка, висевшая ДО неё, — застряла по-настоящему.
   */
  startedAt?: number | null;
};

/**
 * Отчёт о застрявшей очереди — то, что уходит администратору (в чат программы, в
 * Telegram, в МАКС). Один тип на все каналы: текст собирается один раз, чтобы
 * каналы не расходились в числах.
 */
export type StuckPendingReport = {
  /** Всего застрявших строк. */
  count: number;
  /** Когда застряла самая старая (unix-мс). */
  oldestPendingAt: number | null;
  /** Порог, по которому считалось (минуты). */
  thresholdMinutes: number;
  /** Потабличный разбор — по нему видно, ЧТО именно не уходит. */
  byTable: StuckPendingTableStat[];
  /**
   * Машина пересобирает реплику прямо сейчас — очередь обнулится сама.
   *
   * `null`/поле отсутствует — пересборки не видно (сервер не знает или машина ею не
   * занята). Различать надо: «неизвестно» и «пересборка идёт» — разные причины.
   */
  rebuilding?: StuckPendingRebuild | null;
  /**
   * Очередь ЖДЁТ конца пересборки, а не застряла.
   *
   * Инцидент 02.12.2026, PC78 (промт КАРМАНА #675): пересборка реплики занимает
   * машину на десятки минут, и всё это время push не идёт — строки оператора копятся
   * в очереди, счётчик «застряло» срабатывает, а очередь обнуляется сама, когда
   * пересборка догоняет журнал. Тревога в такой момент — ложная: данные не теряются,
   * и лечить нечего.
   *
   * Различать надо честно: `true` — все зависшие строки появились ПОСЛЕ начала
   * пересборки (значит, они ждут её конца); `false`/нет поля — очередь застряла
   * по-настоящему (в том числе если строки висели ДО пересборки).
   */
  waitsForRebuild?: boolean;
  /**
   * Последняя ошибка синка на машине — причина, по которой строки не ушли.
   *
   * Три состояния, и различать их обязательно: `null` — ошибки **нет** (известно),
   * **поля нет** — машина не прислала причину (неизвестно), строка — причина отказа.
   * Путать «неизвестно» с «не было» нельзя: отчёт администратору читают как приговор
   * машине, а не как список фактов (инцидент 02.12.2026, PC51 — промт КАРМАНА #631:
   * авто-аларм печатал «последний успешный синк: не было», хотя снимок этого времени
   * просто не нёс).
   */
  lastError?: string | null;
  /**
   * Когда был последний успешный синк (unix-мс).
   *
   * `0` — успешного синка **не было ни разу** (известно), **поля нет** — неизвестно
   * (источник не принёс время). Оба «неизвестно» печатаются как «неизвестно», а не
   * как «не было»: разбор начинают по фактам, а не по догадке.
   */
  lastSyncAt?: number | null;
  /**
   * Факты САМОГО сервера о машине — то, что клиент о себе не знает или знает
   * устаревше.
   *
   * Зачем: инцидент 03.12.2026, машина PC76 (промт КАРМАНА #1033). Отчёт писал
   * «Ошибка синка: offline» — и вёл владельца чинить связь и переустанавливать
   * клиент. На деле сервер через СЕКУНДУ после тревоги записал push этой машины
   * (11:19:00) ⇒ машина была на связи, а «offline» было прошлым неудачным прогоном.
   * Настоящей причиной было другое: сервер отвергал те же строки как устаревшие,
   * и они ходили по кругу.
   *
   * Сервер знает обе вещи точно: когда машина последний раз пушила (`sync_state`)
   * и что он ей отверг (снимок `sync_skipped_rows`). Эти факты и есть разбор.
   */
  serverFacts?: StuckPendingServerFacts | null;
};

/**
 * Что сервер знает о машине — своими глазами.
 */
export type StuckPendingServerFacts = {
  /** Когда машина последний раз ПУШИЛА на сервер (unix-мс). */
  lastPushAt?: number | null;
  /** Отказ сервера по строке этой машины: что отверг, где, сколько и когда. */
  refusal?: {
    /** Причина отказа — словами (из закрытого набора причин). */
    reason: string;
    /** Таблица, в которой отказ. */
    table: string;
    /** Сколько строк отвергнуто с этой причиной. */
    count: number;
    /** Когда (unix-мс). */
    at: number;
  } | null;
};

/** Кто сообщил: логин оператора и его ФИО (ФИО подставляет сервер — на клиенте его нет). */
export type StuckPendingOperator = {
  username?: string | null;
  fullName?: string | null;
  position?: string | null;
};

/** Откуда пришёл отчёт: машина сама (авто) или оператор нажал кнопку. */
export type StuckPendingTrigger = 'auto' | 'manual';

function reportOperator(op: StuckPendingOperator | null | undefined): string {
  const username = String(op?.username ?? '').trim();
  const fullName = String(op?.fullName ?? '').trim();
  const position = String(op?.position ?? '').trim();
  const who = fullName || username || 'оператор неизвестен';
  const tail = [username && fullName && username !== fullName ? `(${username})` : '', position].filter(Boolean).join(', ');
  return tail ? `${who} — ${tail}` : who;
}

/**
 * Текст отчёта для администратора. Один и тот же уходит в чат программы, в Telegram и
 * в МАКС: расхождение чисел между каналами путает («в чате 617, в телеге 600»).
 *
 * Что в отчёте и почему: машина (где случилось), время (когда и как долго), оператор
 * (кто работал в этот момент), потабличный разбор (что именно не уходит), последняя
 * ошибка синка (причина) и версия программы (с ней понятно, старая ли это сборка).
 */
export function formatStuckPendingReport(args: {
  clientId: string;
  /** Человеческое имя машины (если сервер его знает). */
  clientName?: string | null;
  operator?: StuckPendingOperator | null;
  stuck: StuckPendingReport;
  /** Когда отчёт снят (unix-мс). */
  detectedAt?: number;
  trigger?: StuckPendingTrigger;
  appVersion?: string | null;
}): string {
  const stuck = args.stuck;
  const now = Number(args.detectedAt ?? Date.now());
  const ageMin = stuckAgeMinutes(stuck.oldestPendingAt, now);
  const clientId = String(args.clientId ?? '').trim() || 'клиент неизвестен';
  const clientName = String(args.clientName ?? '').trim();
  const waitsForRebuild = stuck.waitsForRebuild === true;
  const lines: string[] = [];

  // Заголовок разный: «застряла» — это беда, «ждёт конца пересборки» — работа
  // машины. Один и тот же 🚨 на оба случая научил бы владельца бояться пустого
  // сигнала (инцидент 02.12.2026, PC78 — промт КАРМАНА #675).
  lines.push(
    waitsForRebuild
      ? '🔄 Матрица РМЗ: очередь отправки ждёт конца пересборки реплики'
      : '🚨 Матрица РМЗ: очередь отправки на сервер застряла',
  );
  lines.push(`Машина: ${clientName ? `${clientName} (${clientId})` : clientId}`);
  lines.push(
    `Когда: ${moscowReportDateTime(now)} · самая старая ждёт ${ageMin} мин (порог — ${stuck.thresholdMinutes} мин)`,
  );
  // По кнопке отчёт отправляет оператор — «Оператор» тут точно он. По авто-аларму на
  // машине может сидеть кто угодно, и называть его «оператором» значило бы приписать
  // ему чужие правки: в этом случае говорим «кто сейчас на машине».
  lines.push(
    args.trigger === 'manual' ? `Оператор: ${reportOperator(args.operator)}` : `На машине сейчас: ${reportOperator(args.operator)}`,
  );
  lines.push(
    waitsForRebuild
      ? `Очередь: ${stuck.count} шт. ждут конца пересборки — они уйдут на сервер, когда машина догонит журнал.`
      : `Причина: строки не уходят на сервер — ${stuck.count} шт.`,
  );
  for (const row of [...(stuck.byTable ?? [])].sort((a, b) => b.n - a.n)) {
    const oldest = row.oldestPendingAt == null ? '' : `, самая старая ${moscowReportDateTime(row.oldestPendingAt)}`;
    lines.push(`  • ${row.table}: ${row.n}${oldest}`);
  }
  // Машина пересобирает реплику — это и есть причина, и её надо назвать: без этой
  // строки владелец читает отчёт как «строки застряли» и идёт чинить очередь, хотя
  // очередь обнулится сама, когда пересборка догонит журнал (инцидент 02.12.2026,
  // PC76 и PC34 — промт КАРМАНА #635).
  if (stuck.rebuilding) {
    const from = Number(stuck.rebuilding.fromSeq ?? 0);
    const to = Number(stuck.rebuilding.toSeq ?? 0);
    const cursor = from > 0 && to > 0 ? ` (курсор pull'а откатился с ${from} на ${to})` : '';
    const ordered = Number(stuck.rebuilding.requestedAt ?? 0);
    const byServer = ordered > 0 ? `, команду отдал сервер ${moscowReportDateTime(ordered)}` : '';
    const started = Number(stuck.rebuilding.startedAt ?? 0);
    const since = started > 0 ? `, идёт с ${moscowReportDateTime(started)}` : '';
    lines.push(
      waitsForRebuild
        ? `Пересборка: машина пересобирает локальную реплику${cursor}${byServer}${since} — очередь уйдёт сама, когда пересборка догонит журнал.`
        : `Причина: машина пересобирает локальную реплику${cursor}${byServer} — очередь обнулится сама, когда пересборка догонит журнал.`,
    );
  }
  // Причина отказа: `null` — ошибки НЕТ (известно), поля нет — машина не прислала
  // причину (неизвестно). Молчать обоих нельзя: playbook по этому событию начинается
  // со слов «найти причину по разбору по таблицам и последней ошибке синка».
  //
  // Инцидент 04.12.2026 (промт КАРМАНА #1164, машина `DESKTOP-MIPD4TH`): клиент
  // 3.157.0 прислал `lastError: null` (отказа он не записал) — и строка про ошибку не
  // печаталась ВОВСЕ, хотя очередь стояла. Отчёт без строки об ошибке — это отчёт без
  // причины, а разбор по нему начать нечем.
  const lastError = String(stuck.lastError ?? '').trim();
  if (stuck.lastError === undefined) {
    lines.push('Ошибка синка: неизвестно (машина не прислала причину)');
  } else if (lastError) {
    lines.push(`Ошибка синка: ${lastError}`);
  } else {
    lines.push('Ошибка синка: отказа не было (машина не записала причину) — очередь стоит без записанной причины');
  }
  // Время последнего успешного синка: `0` — не было ни разу (известно), поля нет —
  // неизвестно. Раньше строка печаталась БЕЗУСЛОВНО и врала: авто-аларм собирается из
  // снимка диагностики, а снимок этого времени не нёс (инцидент 02.12.2026, PC51 —
  // промт КАРМАНА #631; то же на живых данных 30.11, PC76 — нитка #306).
  if (stuck.lastSyncAt == null) {
    lines.push('Последний успешный синк: неизвестно');
  } else {
    const lastSyncAt = Number(stuck.lastSyncAt);
    lines.push(`Последний успешный синк: ${lastSyncAt > 0 ? moscowReportDateTime(lastSyncAt) : 'не было'}`);
  }
  // Факты САМОГО сервера о машине. Без них отчёт врёт: «offline» может быть
  // прошлым неудачным прогоном, а машина при этом стоит на сервере (инцидент
  // 03.12.2026, PC76 — промт КАРМАНА #1033).
  const facts = stuck.serverFacts ?? null;
  const lastPushAt = Number(facts?.lastPushAt ?? 0);
  const clientLastSyncAt = Number(stuck.lastSyncAt ?? 0);
  // Время последнего успешного синка ИЗВЕСТНО или нет — это разные вещи, а сравнение
  // «push позже синка» с неизвестным синком даёт ложный вердикт «машина на связи».
  // Инцидент 04.12.2026 (промт КАРМАНА #1164, машина `COMPUTER`): клиент 3.152.0
  // время синка не присылает ⇒ неизвестно превращалось в 0 ⇒ машина, молчавшая 25
  // часов, была объявлена «на связи», а владельцу сказано, что «offline» — устаревшая
  // причина. Тот же класс лжи, что #631 закрыл для соседней строки.
  const syncAtKnown = stuck.lastSyncAt !== undefined && stuck.lastSyncAt !== null;
  if (lastPushAt > 0) {
    if (syncAtKnown && lastPushAt > clientLastSyncAt) {
      lines.push(
        `Машина на связи: последний push на сервер — ${moscowReportDateTime(lastPushAt)} (после последнего успешного синка машины ⇒ «offline» — устаревшая причина)`,
      );
    } else {
      // Молчание считаем от последнего контакта с сервером: push сервера известен
      // точно, а время синка машины — её собственное утверждение.
      const lastContactAt = syncAtKnown ? Math.max(lastPushAt, clientLastSyncAt) : lastPushAt;
      const silentMin = Math.max(0, Math.round((now - lastContactAt) / 60_000));
      lines.push(
        `Последний push на сервер: ${moscowReportDateTime(lastPushAt)} — машина молчит уже ${silentMin} мин` +
          (syncAtKnown ? '' : ' (время последнего успешного синка машина не прислала ⇒ связь не подтверждена)'),
      );
    }
  }
  const refusal = facts?.refusal ?? null;
  if (refusal && refusal.count > 0) {
    // Отказ соотносим с таблицей застрявших строк: разбор «по таблицам» без этой
    // связи уводит владельца чинить не ту таблицу (инцидент 04.12.2026, машина
    // `COMPUTER`: отказ был по `erp_contract_payment_slots`, а застряла `audit_log`).
    const stuckTables = (stuck.byTable ?? []).map((row) => String(row.table)).filter(Boolean);
    const sameTable = stuckTables.includes(String(refusal.table));
    const beforeLastPush = lastPushAt > 0 && Number(refusal.at) > 0 && Number(refusal.at) < lastPushAt;
    lines.push(
      `Последний отказ сервера: ${refusal.reason} (${refusal.table}, ${refusal.count} шт., ${moscowReportDateTime(refusal.at)})` +
        (sameTable
          ? ''
          : ` — по другой таблице, не по застрявшей${stuckTables.length ? ` (застряла: ${stuckTables.join(', ')})` : ''}`) +
        (beforeLastPush ? ' — отказ был до последнего push машины, может быть уже неактуален' : ''),
    );
  }
  const version = String(args.appVersion ?? '').trim();
  if (version) lines.push(`Версия программы: ${version}`);
  lines.push(
    args.trigger === 'manual'
      ? 'Источник: оператор нажал «сообщить администратору»'
      : 'Источник: сработало автоматически (оператор не нажимал)',
  );
  lines.push(
    waitsForRebuild
      ? 'Данные не теряются: строки уйдут на сервер, когда пересборка догонит журнал.'
      : 'Пока строки в очереди этой машины, их не видит никто.',
  );
  return lines.join('\n');
}

