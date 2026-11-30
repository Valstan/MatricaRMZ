// Уборка материалов клиента на его машине (промт КАРМАНА #287).
//
// «Клиент» — установка «Матрицы РМЗ» на машине парка. Его материалы — всё, что
// установка оставила на диске: локальная реплика данных (в ней ссылки на фото и
// вложения карточек), собранные из сетевых папок фотографии, индекс папок,
// журналы, локальные копии движка нейросети.
//
// Снятие клиента должно убирать и материалы. Что именно снимать — решает общий
// контракт (`shared/src/domain/clientMaterials.ts`), а этот сервис исполняет решение
// поштучно и честно докладывается: что снято, что оставлено и почему, что не
// снялось и с какой ошибкой.
//
// ЧЕСТНОСТЬ ОТЧЁТА. Молчаливая уборка хуже её отсутствия: снятый клиент должен быть
// виден как снятый. Поэтому у каждого пункта есть судьба (снято / оставлено / не
// снялось) и причина. «Не снялось» бывает, когда файл держит процесс, — это не
// «убрано по умолчанию», а явная пометка, которую видно и в журнале, и в ответе
// сервера.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLIENT_REMOVAL_MARKER_FILE_NAME,
  CLIENT_TRACE_RELATIVE_PATH,
  CLIENT_USER_DATA_RELATIVE_PATH,
  clientMaterialKeepReasonText,
  planClientMaterials,
  type ClientMaterialKeepReason,
  type ClientMaterialScope,
} from '@matricarmz/shared';

/** Папка данных клиента (`%APPDATA%\@matricarmz\electron-app`). */
export function clientUserDataDir(appDataDir: string): string {
  return join(appDataDir, ...CLIENT_USER_DATA_RELATIVE_PATH.split('/'));
}

/** Папка следа клиента (`%APPDATA%\MatricaRMZ`): сторож и личность. */
export function clientTraceDir(appDataDir: string): string {
  return join(appDataDir, ...CLIENT_TRACE_RELATIVE_PATH.split('/'));
}

/** Судьба одного пункта уборки. */
export type ClientMaterialOutcome = {
  /** Имя записи (без пути). */
  name: string;
  /** Где лежала. */
  scope: ClientMaterialScope;
  /** Полный путь — его видно в отчёте и в журнале. */
  path: string;
  /** `removed` — снято; `kept` — оставлено (с причиной); `failed` — не снялось. */
  status: 'removed' | 'kept' | 'failed';
  /** Причина: для `kept` — почему бережём, для `failed` — что за ошибка. */
  reason?: string;
  /** Код причины (для `kept`) — машиночитаемый вид. */
  reasonCode?: ClientMaterialKeepReason;
};

/** Отчёт об уборке: что сделано, что осталось, что не вышло. */
export type ClientMaterialRemovalReport = {
  at: number;
  removed: ClientMaterialOutcome[];
  kept: ClientMaterialOutcome[];
  failed: ClientMaterialOutcome[];
  /** Короткая строка для журнала и для ответа сервера. */
  summary: string;
  /** Что осталось снять при следующем старте (живая база и её ключ). */
  pending: string[];
};

function listEntryNames(dir: string | null | undefined): string[] {
  if (!dir) return [];
  try {
    if (!existsSync(dir)) return [];
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Записать метку незавершённой уборки: что снять при следующем старте. */
function writeRemovalMarker(userDataDir: string, pending: string[]): void {
  if (!pending.length) return;
  try {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(
      join(userDataDir, CLIENT_REMOVAL_MARKER_FILE_NAME),
      JSON.stringify({ at: Date.now(), pending }, null, 2),
      'utf8',
    );
  } catch {
    // Метка — вспомогательная: не записалась — уборка следующего старта не снимет
    // остаток. Это не повод ронять саму уборку, но остаток попадёт в отчёт.
  }
}

/** Чем снимают материал. По умолчанию — `rmSync`; подмена нужна тесту («не снялось» должно быть видимым). */
export type ClientMaterialRemover = (path: string) => void;

function defaultRemover(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

/**
 * Убрать материалы клиента.
 *
 * `keepLiveDb` (по умолчанию `true`) — режим «изнутри живой программы»: базу и её
 * ключ держит процесс, снять их нельзя, они уходят при следующем старте (метка).
 * Деинсталлятор снимает папку целиком — программа к тому моменту закрыта.
 */
export async function removeClientMaterials(args: {
  /** Папка данных клиента. */
  userDataDir: string;
  /** Папка следа клиента (необязательно). */
  traceDir?: string | null;
  /** База занята живым процессом. */
  keepLiveDb?: boolean;
  /** Чем снимать (по умолчанию — rmSync). */
  remove?: ClientMaterialRemover;
  /** Журнал клиента (пишем каждую судьбу пункта). */
  log?: (msg: string) => void;
}): Promise<ClientMaterialRemovalReport> {
  const at = Date.now();
  const removed: ClientMaterialOutcome[] = [];
  const kept: ClientMaterialOutcome[] = [];
  const failed: ClientMaterialOutcome[] = [];
  const remove = args.remove ?? defaultRemover;

  const userDataEntries = listEntryNames(args.userDataDir);
  const traceEntries = listEntryNames(args.traceDir);
  const plan = planClientMaterials({
    userDataEntries,
    traceEntries,
    keepLiveDb: args.keepLiveDb !== false,
  });

  for (const item of plan) {
    const root = item.scope === 'userData' ? args.userDataDir : args.traceDir;
    if (!root) continue;
    const path = join(root, item.name);

    if (item.decision === 'keep') {
      const reason = item.reason ? clientMaterialKeepReasonText(item.reason) : 'бережём';
      kept.push({
        name: item.name,
        scope: item.scope,
        path,
        status: 'kept',
        reason,
        ...(item.reason ? { reasonCode: item.reason } : {}),
      });
      args.log?.(`client removal: оставлено ${item.name} — ${reason}`);
      continue;
    }

    try {
      remove(path);
      removed.push({ name: item.name, scope: item.scope, path, status: 'removed' });
      args.log?.(`client removal: снято ${item.name}`);
    } catch (e) {
      const reason = String(e);
      failed.push({ name: item.name, scope: item.scope, path, status: 'failed', reason });
      args.log?.(`client removal: НЕ СНЯТО ${item.name}: ${reason}`);
    }
  }

  // Живая база и её ключ остались (их держит процесс) — метка, чтобы следующий
  // старт программы довёл уборку до конца.
  const pending = kept.filter((k) => k.reasonCode === 'live_db').map((k) => k.name);
  writeRemovalMarker(args.userDataDir, pending);

  const summary =
    `снято ${removed.length}, оставлено ${kept.length}` +
    (kept.length ? ` (${kept.map((k) => k.name).join(', ')})` : '') +
    `, не снято ${failed.length}` +
    (failed.length ? ` (${failed.map((f) => f.name).join(', ')})` : '');

  args.log?.(`client removal: итог — ${summary}`);
  return { at, removed, kept, failed, summary, pending };
}

/**
 * Довести уборку до конца при следующем старте программы.
 *
 * Вызывается ДО открытия локальной базы: в этот момент её уже не держит процесс,
 * и «осталось снять» снимается начисто. Метка исчезает вместе с остатком.
 */
export async function finishPendingClientRemoval(args: {
  userDataDir: string;
  /** Чем снимать (по умолчанию — rmSync). */
  remove?: ClientMaterialRemover;
  /** Журнал клиента. */
  log?: (msg: string) => void;
}): Promise<{ removed: string[]; failed: string[] } | null> {
  const markerPath = join(args.userDataDir, CLIENT_REMOVAL_MARKER_FILE_NAME);
  if (!existsSync(markerPath)) return null;

  let pending: string[] = [];
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8')) as { pending?: unknown };
    pending = Array.isArray(parsed?.pending) ? parsed.pending.map((n) => String(n)).filter(Boolean) : [];
  } catch (e) {
    args.log?.(`client removal: метка уборки не читается (${String(e)}) — снимаю остаток по списку материалов`);
  }

  const remove = args.remove ?? defaultRemover;
  const removed: string[] = [];
  const failed: string[] = [];
  for (const name of pending) {
    const path = join(args.userDataDir, name);
    try {
      remove(path);
      removed.push(name);
      args.log?.(`client removal (при старте): снято ${name}`);
    } catch (e) {
      failed.push(name);
      args.log?.(`client removal (при старте): НЕ СНЯТО ${name}: ${String(e)}`);
    }
  }

  if (failed.length) {
    // Метка остаётся (с остатком в списке): доберём при следующем старте. Убрать её
    // сейчас = забыть про остаток навсегда.
    try {
      writeFileSync(
        join(args.userDataDir, CLIENT_REMOVAL_MARKER_FILE_NAME),
        JSON.stringify({ at: Date.now(), pending: failed }, null, 2),
        'utf8',
      );
    } catch {
      // Метку не записать — остаток подождёт до следующей уборки.
    }
  } else {
    try {
      rmSync(markerPath, { force: true });
    } catch {
      // Метка останется — следующий старт повторит добег (остаток к тому моменту
      // уже снят, повтор безопасен).
    }
  }
  return { removed, failed };
}
