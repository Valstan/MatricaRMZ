// «Материалы клиента» — что установка «Матрицы РМЗ» оставляет на машине
// (промт КАРМАНА #287).
//
// «Клиент» в проекте — установка на машине парка (не бизнес-сущность «заказчик»).
// Его материалы — то, что после работы осталось на диске: локальная реплика данных
// (в ней ссылки на фото и вложения карточек), собранные из сетевых папок
// фотографии, индекс папок, журналы, локальные копии движка нейросети.
//
// Снятие клиента (установку сняли с машины ИЛИ запись клиента удалили в админке)
// должно убирать и материалы. Здесь — контракт: что за материал считается, что
// трогать нельзя и почему. Файловую систему читает главный процесс
// (`electron-app/src/main/services/clientRemovalService.ts`), деинсталлятор снимает
// ту же папку (`electron-app/installer/installer.nsh`), сервер по этому же контракту
// понимает, что он убрать может, а что — нет.
//
// ПОЧЕМУ НЕ «ВСЁ, ЧТО ЛЕЖИТ В ПАПКЕ». В папке данных клиента лежит живая база
// программы: пока клиент работает, её держит процесс, и снести её изнутри нельзя.
// Поэтому список разделён: материалы (снимаем) и защищённое (не трогаем, с причиной).
// Защищённое — не «осталось по недосмотру», а осознанное решение с ценой.
//
// ЗАЩИЩЁННОЕ И ЕГО ЦЕНА:
//   * живая база (`matricarmz.sqlite` и пара `-wal`/`-shm`) — снимается при следующем
//     старте программы (клиент снимает её сам, когда процесс её уже не держит) либо
//     деинсталлятором, который запускается при закрытой программе;
//   * личность клиента (`client-id.json`) — снос = новая личность при переустановке =
//     новая запись клиента в админке рядом со старой. Старая осталась бы призраком
//     (см. `electron-app/src/main/services/clientIdStore.ts`: инцидент PC69). Личность
//     — это 100 байт, а не мусор; мусор — это реплика, фотографии и журналы.

/** Куда клиент кладёт свои данные (относительно `%APPDATA%`). */
export const CLIENT_USER_DATA_RELATIVE_PATH = '@matricarmz/electron-app';

/** Папка следа клиента в `%APPDATA%`: сторож (handshake/лог/состояние) и личность. */
export const CLIENT_TRACE_RELATIVE_PATH = 'MatricaRMZ';

/** Личность клиента. Не сносим — иначе переустановка родит призрака в админке. */
export const CLIENT_IDENTITY_FILE_NAME = 'client-id.json';

/**
 * Служебная метка незавершённой уборки. Её пишет клиент, когда снял всё, кроме
 * живой базы (её держит процесс), и снимает сам при следующем старте.
 */
export const CLIENT_REMOVAL_MARKER_FILE_NAME = 'client-removal-pending.json';

/** Префикс файлов неотправленных правок оператора (`pending-export-*.json`). */
export const CLIENT_PENDING_EXPORT_PREFIX = 'pending-export-';

/**
 * Файлы живой базы: пока программа работает, их держит процесс.
 *
 * `db-key.json` — ключ шифрования локальной базы: он снимается ВМЕСТЕ с базой
 * (снять ключ, оставив базу, — значит заставить клиента «лечить» базу при
 * следующем старте; снять оба — значит начать с чистого листа).
 */
export const CLIENT_LIVE_DB_FILE_NAMES: readonly string[] = [
  'matricarmz.sqlite',
  'matricarmz.sqlite-wal',
  'matricarmz.sqlite-shm',
  'db-key.json',
];

/**
 * Ledger-ключ клиента — криптографическая личность журнала. Снести его = потерять
 * личность (см. `electron-app/installer/installer.nsh`: переезд папки данных стоил
 * парку полного ре-сика и потери ledger-ключа). Не трогаем.
 */
export const CLIENT_LEDGER_KEY_FILE_NAME = 'ledger-client-key.json';

/** Где лежит материал. */
export type ClientMaterialScope = 'userData' | 'trace';

/** Почему материал бережём (а не снимаем). */
export type ClientMaterialKeepReason = 'live_db' | 'identity' | 'ledger_key' | 'marker' | 'pending_export';

/** Решение по одной записи папки. */
export type ClientMaterialPlanItem = {
  /** Имя записи (без пути). */
  name: string;
  scope: ClientMaterialScope;
  /** `remove` — снимаем; `keep` — бережём (с причиной). */
  decision: 'remove' | 'keep';
  /** Заполнен при `decision: 'keep'`. */
  reason?: ClientMaterialKeepReason;
};

/**
 * Разбор содержимого папок клиента: что снимаем, что бережём.
 *
 * Чистая функция — файловую систему не трогает: список записей папки приходит
 * снаружи, решение принимается здесь. Так тест проверяет правило без диска.
 */
export function planClientMaterials(input: {
  /** Имена записей папки данных клиента (без путей). */
  userDataEntries: readonly string[];
  /** Имена записей папки следа клиента (необязательно). */
  traceEntries?: readonly string[];
  /** База занята живым процессом — её сносить нельзя. */
  keepLiveDb?: boolean;
}): ClientMaterialPlanItem[] {
  const keepLiveDb = input.keepLiveDb !== false;
  const items: ClientMaterialPlanItem[] = [];

  for (const name of input.userDataEntries ?? []) {
    const clean = String(name ?? '').trim();
    if (!clean) continue;
    if (keepLiveDb && CLIENT_LIVE_DB_FILE_NAMES.includes(clean)) {
      items.push({ name: clean, scope: 'userData', decision: 'keep', reason: 'live_db' });
      continue;
    }
    if (clean === CLIENT_REMOVAL_MARKER_FILE_NAME) {
      items.push({ name: clean, scope: 'userData', decision: 'keep', reason: 'marker' });
      continue;
    }
    if (clean === CLIENT_LEDGER_KEY_FILE_NAME) {
      items.push({ name: clean, scope: 'userData', decision: 'keep', reason: 'ledger_key' });
      continue;
    }
    if (clean.startsWith(CLIENT_PENDING_EXPORT_PREFIX)) {
      items.push({ name: clean, scope: 'userData', decision: 'keep', reason: 'pending_export' });
      continue;
    }
    items.push({ name: clean, scope: 'userData', decision: 'remove' });
  }

  for (const name of input.traceEntries ?? []) {
    const clean = String(name ?? '').trim();
    if (!clean) continue;
    if (clean === CLIENT_IDENTITY_FILE_NAME) {
      items.push({ name: clean, scope: 'trace', decision: 'keep', reason: 'identity' });
      continue;
    }
    items.push({ name: clean, scope: 'trace', decision: 'remove' });
  }

  return items;
}

/** Человеческий текст причины «бережём» — его видит оператор в отчёте об уборке. */
export function clientMaterialKeepReasonText(reason: ClientMaterialKeepReason): string {
  switch (reason) {
    case 'live_db':
      return 'живая база программы — её держит запущенный процесс, снимут при следующем старте';
    case 'identity':
      return 'личность клиента — нужна, чтобы переустановка не родила призрака в админке';
    case 'ledger_key':
      return 'ledger-ключ клиента — это его личность в журнале, её снос ломает синхронизацию';
    case 'marker':
      return 'служебная метка уборки — её снимет сам клиент';
    case 'pending_export':
      return 'неотправленные правки оператора — сначала отправьте их на сервер';
    default:
      return 'бережём';
  }
}

/**
 * Отчёт МАШИНЫ об уборке её локальных материалов.
 *
 * Едет в подтверждении команды «убрать материалы» и показывается в админке: снято
 * что, оставлено что и почему, не снялось что. Без такого отчёта снятый клиент
 * выглядел бы снятым по умолчанию.
 */
export type ClientLocalCleanupReport = {
  /** Когда машина отчиталась (мс). */
  at?: number;
  /** Короткая строка для человека. */
  summary?: string;
  /** Снято. */
  removed?: Array<{ name: string; path?: string; scope?: string }>;
  /** Оставлено — с причиной. */
  kept?: Array<{ name: string; path?: string; reason?: string; reasonCode?: string }>;
  /** Не снялось — с ошибкой. */
  failed?: Array<{ name: string; path?: string; reason?: string }>;
  /** Что машина снимет сама при следующем старте. */
  pending?: string[];
};
