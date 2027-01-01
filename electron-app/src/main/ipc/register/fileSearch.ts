import { BrowserWindow, app, clipboard, dialog, ipcMain, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

import {
  FILE_SEARCH_DIALOG_FILTERS,
  FILE_TRANSFER_SCOPE_FILE_SEARCH,
  engineDataImportCardValueText,
  engineDataImportFieldsFor,
  engineDataImportPayload,
  engineDataImportTarget,
  normalizeFileSearchFolderScope,
  resolveEngineDataImportIntervalMs,
  resolveEnginePhotoIdleMs,
  type EngineDataImportAdvice,
  type EngineDataImportAiRequest,
  type EngineDataImportProgress,
  type EngineDataImportQuestion,
  type EngineDataImportReport,
  type EnginePhotoAiRequest,
  type EnginePhotoCollectAdvice,
  type EnginePhotoCollectReport,
  type FileRef,
  type FileSearchEngineSuggestion,
  type FileSearchFolderResult,
  type FileSearchFolderSource,
  type FileSearchFolderSearchScope,
  type FileSearchResult,
  type FileSearchSource,
} from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { findEngineByExactNumber, listEngineCharacteristicDefs } from '../../services/engineExactLookupService.js';
import { suggestEnginesByNumberFragment } from '../../services/engineNumberSuggestionService.js';
import {
  SEARCH_SOURCE_EXTENSIONS,
  describeSearchSource,
  readSearchContext,
  searchFileSources,
  sourceIdForPath,
} from '../../services/fileSearchService.js';
import {
  MAX_FOLDER_MATCHES,
  describeFolderSource,
  folderSourceIdForPath,
  resolveImagePath,
  searchFolderSources,
} from '../../services/fileSearchFolderService.js';
import {
  ENGINE_PHOTO_COLLECT_DIR_NAME,
  collectEnginePhotos,
  readEnginePhotoCollectReports,
  saveEnginePhotoCollectReport,
} from '../../services/enginePhotoCollectService.js';
import {
  ENGINE_DATA_IMPORT_DIR_NAME,
  readEngineDataImportReports,
  runEngineDataImport,
  saveEngineDataImportReport,
} from '../../services/engineDataImportService.js';
import {
  findEngineBrandByName,
  findEnginesForDataImport,
} from '../../services/engineDataImportLookupService.js';
import {
  loadEngineDataImportMemory,
  rememberEngineDataImportDecision,
  saveEngineDataImportMemory,
} from '../../services/engineDataImportMemoryStore.js';
import { readExcelSheets } from '../../services/fileContentReader.js';
import { saveEngineCardGated } from '../../services/engineCardWrite.js';
import { operatorActivity } from '../../services/operatorActivityService.js';
import { getEngineDetails } from '../../services/engineService.js';
import { filesUpload, photosAssemblePdfLocalPaths } from '../../services/fileService.js';
import { httpAuthed } from '../../services/httpClient.js';
import {
  FOLDER_INDEX_DIR_NAME,
  FolderIndexService,
  type FolderIndexProgress,
} from '../../services/folderIndexService.js';
import { readLocalImagePreview } from '../../services/localImagePreview.js';
import { beginSearchProgress } from '../../services/searchProgress.js';
import { osPrintWizardAvailable } from '../../services/localImagePrint.js';
import { printPhotos } from '../../services/photoPrint.js';
import { removeStagedFolder, stageLocalFiles } from '../../services/localFileStaging.js';
import { resolveReferenceLabels } from '../../services/fileSearchReferenceService.js';
import {
  isKnownSearchPath,
  rememberPickedSearchPath,
} from '../fileSearchPathRegistry.js';
import { appendMainLogLine } from '../../utils/logger.js';
import { SettingsKey, settingsGetNumber, settingsGetString, settingsSetString } from '../../services/settingsStore.js';

type Err = { ok: false; error: string };

const MAX_SOURCES = 50;
/** Потолок папок-источников: папок у оператора немного, список — для наглядности. */
const MAX_FOLDERS = 30;

function parseSources(raw: unknown): FileSearchSource[] {
  if (!Array.isArray(raw)) return [];
  const out: FileSearchSource[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item == null) continue;
    const rec = item as Record<string, unknown>;
    const path = String(rec.path ?? '').trim();
    if (!path) continue;
    const kind = String(rec.kind ?? '');
    if (kind !== 'excel' && kind !== 'word' && kind !== 'text') continue;
    out.push({
      id: String(rec.id ?? sourceIdForPath(path)),
      path,
      name: String(rec.name ?? path),
      kind,
      addedAt: Number(rec.addedAt ?? 0),
      size: rec.size == null ? null : Number(rec.size),
      modifiedAt: rec.modifiedAt == null ? null : Number(rec.modifiedAt),
    });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/** Хранилище источников — карта по пользователю: у каждого свой список файлов. */
function parseSourceMap(raw: string | null): Record<string, FileSearchSource[]> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed == null) return {};
  const out: Record<string, FileSearchSource[]> = {};
  for (const [userId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const sources = parseSources(value);
    if (sources.length > 0) out[userId] = sources;
  }
  return out;
}

/** Папки-источники: та же логика, что у файлов, но у папки нет «типа содержимого». */
function parseFolders(raw: unknown): FileSearchFolderSource[] {
  if (!Array.isArray(raw)) return [];
  const out: FileSearchFolderSource[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item == null) continue;
    const rec = item as Record<string, unknown>;
    const path = String(rec.path ?? '').trim();
    if (!path) continue;
    out.push({
      id: String(rec.id ?? folderSourceIdForPath(path)),
      path,
      name: String(rec.name ?? path),
      addedAt: Number(rec.addedAt ?? 0),
    });
    if (out.length >= MAX_FOLDERS) break;
  }
  return out;
}

function parseFolderMap(raw: string | null): Record<string, FileSearchFolderSource[]> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed == null) return {};
  const out: Record<string, FileSearchFolderSource[]> = {};
  for (const [userId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const folders = parseFolders(value);
    if (folders.length > 0) out[userId] = folders;
  }
  return out;
}

/**
 * Оставить только те источники, путь которых программе известен, и пересобрать их
 * описание ЗДЕСЬ (тип файла — по расширению, а не как прислал renderer).
 *
 * Путь источника должен быть выбран оператором через диалог MAIN, лежать в его
 * машинно-локальном списке или найтись в результате поиска. Иначе скомпрометированный
 * renderer прочитал бы любой файл машины — вплоть до ключей SSH. (аудит F-D02)
 */
async function resolveKnownSources(
  ctx: IpcContext,
  incoming: FileSearchSource[],
): Promise<FileSearchSource[]> {
  const userId = (await ctx.currentActor()) || 'local';
  const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchSources);
  const storedPaths = (parseSourceMap(raw)[userId] ?? []).map((s) => String(s.path ?? ''));
  const out: FileSearchSource[] = [];
  for (const source of incoming) {
    const path = String(source.path ?? '').trim();
    if (!path || !isKnownSearchPath(path, storedPaths)) continue;
    try {
      out.push(await describeSearchSource(path));
    } catch {
      // Файл недоступен — источник просто не попадёт в выборку.
    }
  }
  return out;
}

/**
 * Модуль «Поиск по файлам» (промт КАРМАНА #32).
 *
 * Файлы читает главный процесс: renderer получает только результаты. Пути к
 * источникам хранятся машинно-локально (`sync_state`) — профиль роумится, а
 * путь на другой машине невалиден.
 */
export function registerFileSearchIpc(
  ctx: IpcContext,
  opts?: {
    /**
     * Путь к собранному процессу индексации (`dist/main/folderIndexWorker.js`).
     *
     * Без него карта дерева не строится: поиск идёт по диску, как раньше.
     * Путь приходит снаружи, потому что `import.meta.url` внутри чанка
     * указывает на `dist/main/chunks/`, а не на `dist/main/`.
     */
    folderIndexWorkerPath?: string;
  },
) {
  /**
   * СЕРВИС КАРТ ДЕРЕВЬЕВ (промт КАРМАНА #180).
   *
   * Живёт в машинно-локальном хранилище клиента: модуль «Поиск по папкам» только
   * читает и в папки оператора ничего не пишет, а на сетевой папке прав на
   * запись может не быть. Индексация идёт отдельным процессом — обход большой
   * папки не должен замирать в главном процессе.
   */
  const folderIndex = opts?.folderIndexWorkerPath
    ? new FolderIndexService({
        storageDir: join(app.getPath('userData'), FOLDER_INDEX_DIR_NAME),
        log: (line) => {
          try {
            appendMainLogLine(app, line);
          } catch {
            // журнал не должен ронять программу
          }
        },
        onProgress: (progress) => {
          try {
            for (const win of BrowserWindow.getAllWindows()) {
              if (win.isDestroyed()) continue;
              win.webContents.send('fileSearch:folderIndex:progress', progress);
            }
          } catch {
            // окно могло закрыться — прогресс индексации оператору уже не нужен
          }
        },
        workerPath: opts.folderIndexWorkerPath,
      })
    : null;

  /** Карта индекса для поиска: есть свежая — идём по ней, нет — строим в фоне. */
  const indexLookup = folderIndex
    ? {
        load: (source: FileSearchFolderSource) => folderIndex.load(source),
        requestBuild: (source: FileSearchFolderSource) => folderIndex.requestBuild(source),
      }
    : undefined;
  ipcMain.handle('fileSearch:pick', async () => {
    try {
      const parent = BrowserWindow.getFocusedWindow();
      const opts = {
        title: 'Выберите файлы для поиска',
        properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
        filters: FILE_SEARCH_DIALOG_FILTERS.map((f) => ({ name: f.name, extensions: f.extensions })),
      };
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      const paths = (r.filePaths ?? []).map((p) => String(p)).filter(Boolean);
      if (paths.length === 0) return { ok: false as const, error: 'cancelled' };
      const sources: FileSearchSource[] = [];
      const skipped: string[] = [];
      for (const path of paths) {
        try {
          sources.push(await describeSearchSource(path));
          // Путь выдан ОПЕРАТОРОМ через диалог MAIN — с этого момента программа
          // знает этот путь, и renderer сможет на него ссылаться. (аудит F-D02)
          rememberPickedSearchPath(path);
        } catch (e) {
          skipped.push(`${path}: ${String(e)}`);
        }
      }
      return {
        ok: true as const,
        sources,
        skipped,
        supported: SEARCH_SOURCE_EXTENSIONS,
      };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle(
    'fileSearch:search',
    async (_e, args: { sources?: FileSearchSource[]; query?: string }): Promise<
      { ok: true; result: FileSearchResult } | Err
    > => {
      try {
        const requested = Array.isArray(args?.sources) ? args.sources : [];
        const sources = await resolveKnownSources(ctx, requested);
        const query = String(args?.query ?? '').trim();
        // Пустой запрос — искать нечего: полоса прогресса не должна мигать.
        if (!query || sources.length === 0) {
          const result = await searchFileSources(sources, query);
          return { ok: true, result };
        }
        const progress = beginSearchProgress({
          kind: 'files',
          title: 'Поиск по файлам',
          total: sources.length,
        });
        try {
          const result = await searchFileSources(sources, query, {
            signal: progress.signal,
            onProgress: (p) =>
              progress.report({
                current: p.current,
                scanned: p.scanned,
                total: p.total,
                found: p.found,
              }),
          });
          progress.finish({ state: result.cancelled ? 'cancelled' : 'done' });
          return { ok: true, result };
        } catch (e) {
          progress.finish({ state: 'error', error: String(e) });
          throw e;
        }
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle(
    'fileSearch:context',
    async (
      _e,
      args: { source?: FileSearchSource; paragraphIndex?: number; count?: number },
    ): Promise<{ ok: true; paragraphs: string[] } | Err> => {
      try {
        const source = args?.source;
        if (!source?.path) return { ok: false, error: 'Не указан файл' };
        // Путь должен быть известен программе: выбран оператором, лежит в его списке
        // источников или найден поиском. Иначе renderer прочитал бы любой файл машины.
        // Описание пересобирает main — тип файла по расширению, а не как прислал renderer.
        // (аудит F-D02)
        const resolved = (await resolveKnownSources(ctx, [source]))[0];
        if (!resolved) return { ok: false, error: 'Файл не выдан программой' };
        const paragraphs = await readSearchContext(resolved, Number(args?.paragraphIndex ?? 0), Number(args?.count ?? 10));
        return { ok: true, paragraphs };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle('fileSearch:sources:get', async () => {
    try {
      const userId = (await ctx.currentActor()) || 'local';
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchSources);
      const all = parseSourceMap(raw);
      return { ok: true as const, userId, sources: all[userId] ?? [] };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle(
    'fileSearch:sources:set',
    async (_e, args: { sources?: FileSearchSource[] }): Promise<{ ok: true } | Err> => {
      try {
        const userId = (await ctx.currentActor()) || 'local';
        const incoming = Array.isArray(args?.sources) ? args.sources.slice(0, MAX_SOURCES) : [];
        const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchSources);
        const all = parseSourceMap(raw);
        const stored = all[userId] ?? [];
        // Путь источника должен быть известен программе: выбран оператором через диалог
        // MAIN либо уже лежит в его машинно-локальном списке. Иначе renderer мог бы
        // подсунуть любой путь и заставить программу читать чужой файл. (аудит F-D02)
        const storedPaths = stored.map((s) => String(s.path ?? ''));
        const rejected = incoming.find((s) => !isKnownSearchPath(String(s.path ?? ''), storedPaths));
        if (rejected) {
          return { ok: false, error: `Путь не выдан программой: ${String(rejected.path ?? '')}` };
        }
        // Описание источника собирает MAIN: тип файла — по расширению, а не как
        // прислал renderer.
        const sources: FileSearchSource[] = [];
        for (const source of incoming) {
          const path = String(source.path ?? '').trim();
          if (!path) continue;
          try {
            sources.push(await describeSearchSource(path));
          } catch (e) {
            return { ok: false, error: String(e) };
          }
        }
        all[userId] = sources;
        await settingsSetString(ctx.sysDb, SettingsKey.FileSearchSources, JSON.stringify(all));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle(
    'engine:findExactByNumber',
    async (_e, args: { query?: string }): Promise<
      | { ok: true; engine: Awaited<ReturnType<typeof findEngineByExactNumber>>['engine']; note: string | null }
      | Err
    > => {
      const gate = await requirePermOrResult(ctx, 'engines.view');
      if (!gate.ok) return gate as Err;
      try {
        const result = await findEngineByExactNumber(ctx.dataDb(), String(args?.query ?? ''));
        return { ok: true, engine: result.engine, note: result.note };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle('engine:characteristics', async () => {
    const gate = await requirePermOrResult(ctx, 'engines.view');
    if (!gate.ok) return gate as Err;
    try {
      return { ok: true as const, defs: await listEngineCharacteristicDefs(ctx.dataDb()) };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  /**
   * Названия для ссылок карточки: id → номер договора / название заказчика.
   *
   * Право — как на чтение карточки (`engines.view`): ссылки в карточке и так
   * видны, а названия лежат в той же локальной реплике.
   */
  ipcMain.handle(
    'fileSearch:resolveLabels',
    async (_e, args: { ids?: string[] }): Promise<{ ok: true; labels: Record<string, string> } | Err> => {
      const gate = await requirePermOrResult(ctx, 'engines.view');
      if (!gate.ok) return gate as Err;
      try {
        const ids = Array.isArray(args?.ids) ? args.ids.slice(0, 200) : [];
        const labels = await resolveReferenceLabels(ctx.dataDb(), ids);
        return { ok: true, labels };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  // ── Поиск по папкам (промт КАРМАНА #88, план #89) ─────────────────────────
  //
  // Папка с фотографиями двигателей. Поиск идёт ПО НАЗВАНИЮ: оператор вводит
  // номер двигателя и получает папки, в названии которых он есть, вместе с
  // крупными превью их содержимого.
  //
  // Границы те же, что у поиска по файлам: каналы `fileSearch:` гейтятся
  // разделом «Производство», а пути и картинки приходят из main — renderer
  // знает только выданные main id и не может попросить произвольный файл.

  /** Выбор папок-источников: диалог с мультивыбором папок. */
  ipcMain.handle('fileSearch:pickFolder', async () => {
    try {
      const parent = BrowserWindow.getFocusedWindow();
      const opts = {
        title: 'Выберите папки с фотографиями',
        properties: ['openDirectory', 'multiSelections'] as ('openDirectory' | 'multiSelections')[],
      };
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      const paths = (r.filePaths ?? []).map((p) => String(p)).filter(Boolean);
      if (paths.length === 0) return { ok: false as const, error: 'cancelled' };
      const folders: FileSearchFolderSource[] = [];
      const skipped: string[] = [];
      for (const path of paths) {
        try {
          folders.push(await describeFolderSource(path));
          // Папка выбрана оператором через диалог MAIN — путь известен программе.
          // (аудит F-D02)
          rememberPickedSearchPath(path);
        } catch (e) {
          skipped.push(`${path}: ${String(e)}`);
        }
      }
      return { ok: true as const, folders, skipped };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  /** Список папок-источников этого пользователя на этой машине. */
  ipcMain.handle('fileSearch:folders:get', async () => {
    try {
      const userId = (await ctx.currentActor()) || 'local';
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchFolders);
      const all = parseFolderMap(raw);
      return { ok: true as const, userId, folders: all[userId] ?? [] };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  /** Запомнить список папок. Пути машинно-локальные: профиль роумится. */
  ipcMain.handle(
    'fileSearch:folders:set',
    async (_e, args: { folders?: FileSearchFolderSource[] }): Promise<{ ok: true } | Err> => {
      try {
        const userId = (await ctx.currentActor()) || 'local';
        const incoming = Array.isArray(args?.folders) ? parseFolders(args.folders.slice(0, MAX_FOLDERS)) : [];
        const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchFolders);
        const all = parseFolderMap(raw);
        const stored = all[userId] ?? [];
        // Папка должна быть известна программе: выбрана оператором через диалог MAIN
        // либо уже лежит в его списке. Иначе renderer заставил бы программу обойти
        // и проиндексировать любой каталог диска. (аудит F-D02)
        const storedPaths = stored.map((f) => String(f.path ?? ''));
        const rejected = incoming.find((f) => !isKnownSearchPath(String(f.path ?? ''), storedPaths));
        if (rejected) {
          return { ok: false, error: `Папка не выдана программой: ${String(rejected.path ?? '')}` };
        }
        const folders: FileSearchFolderSource[] = [];
        for (const folder of incoming) {
          const path = String(folder.path ?? '').trim();
          if (!path) continue;
          try {
            folders.push(await describeFolderSource(path));
          } catch {
            // Папка сейчас недоступна (сетевой диск, профиль переехал) — путь всё
            // равно проверен, а описание оператору покажем прежнее.
            folders.push(folder);
          }
        }
        all[userId] = folders;
        await settingsSetString(ctx.sysDb, SettingsKey.FileSearchFolders, JSON.stringify(all));
        // Добавленная папка индексируется В ФОНЕ (промт КАРМАНА #180): оператор
        // не ждёт, а следующий поиск по этой папке уже отвечает по карте.
        // Уже готовую карту не перестраиваем — иначе добавление одной папки
        // переобходило бы заново все остальные.
        for (const folder of folders) {
          const fresh = await folderIndex?.load(folder);
          if (fresh) continue;
          folderIndex?.requestBuild(folder);
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Состояния индексации папок — для полосы на экране поиска по папкам.
   *
   * Окно могло открыться посреди индексации — поэтому состояние запрашивается
   * отдельно, а не только приходит событием.
   */
  ipcMain.handle('fileSearch:folderIndex:status', async (): Promise<
    { ok: true; jobs: FolderIndexProgress[] } | Err
  > => {
    try {
      return { ok: true, jobs: folderIndex?.list() ?? [] };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  /**
   * Построить карту дерева папки — по просьбе оператора.
   *
   * Отдельная кнопка нужна на сетевой папке: построение карты стоит как один
   * полный обход, и выигрыш появляется со второго поиска (развилка владельца).
   */
  ipcMain.handle(
    'fileSearch:folderIndex:build',
    async (_e, args: { sourceIds?: string[] }): Promise<{ ok: true; queued: number } | Err> => {
      try {
        if (!folderIndex) return { ok: false, error: 'Индексация недоступна' };
        const userId = (await ctx.currentActor()) || 'local';
        const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchFolders);
        const folders = parseFolderMap(raw)[userId] ?? [];
        const wanted = new Set((Array.isArray(args?.sourceIds) ? args.sourceIds : []).map((id) => String(id)));
        let queued = 0;
        for (const folder of folders) {
          if (wanted.size > 0 && !wanted.has(folder.id)) continue;
          folderIndex.requestBuild(folder);
          queued += 1;
        }
        return { ok: true, queued };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Поиск по названиям папок и файлов.
   *
   * Папки берутся из машинно-локального хранилища этого пользователя, а НЕ из
   * аргументов renderer: иначе канал стал бы «обойди любую папку на диске».
   * Оператор добавляет папки кнопкой (диалог выбора) — они и ищутся.
   *
   * `scope` — что считается находкой: `any` (папка или отдельный файл, как
   * было) или `folder` (режим «Фото двигателя»: только папка, и она — целиком,
   * со всеми фотографиями).
   */
  ipcMain.handle(
    'fileSearch:searchFolders',
    async (_e, args: { query?: string; scope?: FileSearchFolderSearchScope }): Promise<
      { ok: true; result: FileSearchFolderResult } | Err
    > => {
      try {
        const userId = (await ctx.currentActor()) || 'local';
        const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchFolders);
        const folders = parseFolderMap(raw)[userId] ?? [];
        const query = String(args?.query ?? '').trim();
        // Пустой запрос — искать нечего: полоса прогресса не должна мигать.
        if (!query || folders.length === 0) {
          const result = await searchFolderSources(folders, query, {
            scope: normalizeFileSearchFolderScope(args?.scope),
            ...(indexLookup ? { index: indexLookup } : {}),
          });
          return { ok: true, result };
        }
        const progress = beginSearchProgress({
          kind: 'folders',
          title: 'Поиск по папкам',
          total: folders.length,
        });
        try {
          const result = await searchFolderSources(folders, query, {
            scope: normalizeFileSearchFolderScope(args?.scope),
            signal: progress.signal,
            onProgress: (p) =>
              progress.report({
                current: p.current,
                scanned: p.scanned,
                total: p.total,
                found: p.found,
                detail: `В дереве папок: ${p.foldersInTree}`,
              }),
            // Карта индекса: есть свежая — идём по ней, нет — строим в фоне
            // (промт КАРМАНА #180).
            ...(indexLookup ? { index: indexLookup } : {}),
          });
          progress.finish({ state: result.cancelled ? 'cancelled' : 'done' });
          return { ok: true, result };
        } catch (e) {
          progress.finish({ state: 'error', error: String(e) });
          throw e;
        }
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Подсказки номера двигателя по неполному номеру (промт КАРМАНА #155).
   *
   * Оператор набирает в строке поиска последние цифры номера («0889») и ждёт
   * полный номер из базы. Источник — локальная реплика карточек: список всех
   * двигателей в renderer тянуть нельзя, а точечный запрос с лимитом — можно.
   *
   * Право — как на чтение карточки (`engines.view`): подсказка показывает номер
   * двигателя, который и так виден оператору с этим правом.
   */
  ipcMain.handle(
    'fileSearch:engineNumberSuggestions',
    async (_e, args: { q?: string; limit?: number }): Promise<
      { ok: true; suggestions: FileSearchEngineSuggestion[]; total: number } | Err
    > => {
      const gate = await requirePermOrResult(ctx, 'engines.view');
      if (!gate.ok) return gate as Err;
      try {
        const rawLimit = args?.limit;
        const result = await suggestEnginesByNumberFragment(ctx.dataDb(), {
          q: String(args?.q ?? ''),
          ...(rawLimit == null ? {} : { limit: Number(rawLimit) }),
        });
        // `total` — сколько всего нашлось: по нему подвал выпадашки говорит
        // «показать ещё» или честно предупреждает о потолке.
        return { ok: true, suggestions: result.suggestions, total: result.total };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Крупное превью картинки — по id, который main выдал при поиске.
   *
   * Путь renderer не знает и подсунуть не может: так канал не становится
   * «прочитай любой файл с диска».
   */
  ipcMain.handle(
    'fileSearch:imagePreview',
    async (_e, args: { id?: string }): Promise<{ ok: true; dataUrl: string } | Err> => {
      try {
        const resolved = resolveImagePath(String(args?.id ?? ''));
        if (!resolved) return { ok: false, error: 'Картинка не найдена — повторите поиск' };
        const preview = await readLocalImagePreview(resolved.path);
        if (!preview.ok) return { ok: false, error: preview.error };
        return { ok: true, dataUrl: preview.dataUrl };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Печать отобранных картинок.
   *
   * Пути берутся из реестра main по выданным id: печатать можно только то,
   * что main сам нашёл в папках оператора.
   *
   * Два режима (промт КАРМАНА #102):
   *  - `dialog` — системный диалог печати, все картинки сразу;
   *  - `os` — СИСТЕМНЫЙ мастер печати фотографий (то, что владелец назвал
   *    «Microsoft Picture Manager»): оператор в системном окне правит размер
   *    и раскладку и жмёт «Печать».
   *
   * Печать идёт через ОБЩИЙ шаг печати картинок (`photoPrint.ts`) — тот же,
   * что у печати вложений из карточки (промт КАРМАНА #159). Отказ называет
   * причину: принтера нет — значит «принтер не найден», а не «отправлено».
   */
  ipcMain.handle(
    'fileSearch:printImages',
    async (_e, args: { ids?: string[]; mode?: 'dialog' | 'os' }): Promise<
      { ok: true; opened?: number; failed?: number; note?: string } | Err
    > => {
      try {
        const ids = Array.isArray(args?.ids) ? args.ids.slice(0, MAX_FOLDER_MATCHES) : [];
        const paths: string[] = [];
        for (const id of ids) {
          const resolved = resolveImagePath(String(id ?? ''));
          if (resolved) paths.push(resolved.path);
        }
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        const res = await printPhotos(paths, { mode: args?.mode === 'os' ? 'os' : 'dialog' });
        if (!res.ok) return { ok: false, error: res.error };
        return {
          ok: true,
          opened: res.images,
          failed: res.skipped.length,
          ...(res.note ? { note: res.note } : {}),
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Умеет ли эта машина системный мастер печати фотографий.
   *
   * Renderer про ОС ничего не знает (десктоп и планшет собираются по-разному),
   * поэтому способность спрашивается у main — и кнопка прячется сама.
   */
  ipcMain.handle('fileSearch:printCapabilities', async () => {
    try {
      return { ok: true as const, osPrintWizard: osPrintWizardAvailable() };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  // ── Действия над отмеченными файлами (промт КАРМАНА #158) ─────────────────
  //
  // Файлы из выдачи — ЛОКАЛЬНЫЕ: они лежат в папках оператора, главный процесс
  // выдаёт renderer'у только id. Все двери ниже решают одну задачу: превратить
  // отмеченные id в действия на настоящих файлах, не выпуская путь на диск.

  /** Пути отмеченных файлов — только по id, которые main сам выдал. */
  function localPathsOf(ids: unknown): string[] {
    const list = Array.isArray(ids) ? ids.slice(0, MAX_FOLDER_MATCHES) : [];
    const out: string[] = [];
    for (const id of list) {
      const resolved = resolveImagePath(String(id ?? ''));
      if (resolved) out.push(resolved.path);
    }
    return out;
  }

  /**
   * PDF одним файлом из отмеченных ЛОКАЛЬНЫХ картинок.
   *
   * Дверь `files:assemblePdf` работает по `fileIds` серверных вложений — файлов из
   * выдачи поиска на сервере нет, поэтому для них своя дверь: то же скрытое окно
   * печати → `printToPDF` → диалог сохранения с именем по умолчанию «Фото двигателя».
   */
  ipcMain.handle(
    'fileSearch:assemblePdf',
    async (_e, args: { ids?: string[]; defaultName?: string }): Promise<
      { ok: true; savePath: string } | { ok: false; error: string }
    > => {
      try {
        const paths = localPathsOf(args?.ids);
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        const parent = BrowserWindow.getFocusedWindow();
        const baseName = String(args?.defaultName || 'Фото двигателя').replaceAll(/[\\/:*?"<>|]+/g, '_');
        const opts = {
          title: 'Сохранить PDF с фотографиями',
          defaultPath: join(app.getPath('desktop'), `${baseName}.pdf`),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        };
        const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
        const savePath = r.canceled || !r.filePath ? '' : String(r.filePath);
        if (!savePath) return { ok: false, error: 'cancelled' };
        const res = await photosAssemblePdfLocalPaths(paths, savePath);
        if (!res.ok) return { ok: false, error: res.error };
        // Открыть сразу: оператор ждёт результата, а не ищет файл сам.
        await shell.openPath(savePath).catch(() => undefined);
        return { ok: true, savePath };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Мастер печати фотографий на ВСЕ отмеченные снимки сразу.
   *
   * Окно одно: системный мастер умеет печатать набор, если вызвать глагол «Печать»
   * у множественного выделения (как делает Проводник по Ctrl+P). Поэтому снимки
   * копируются во временную папку оператора, и мастер открывается на ней.
   *
   * Дверь ЖДЁТ, пока оператор закроет мастер: возврат — это сигнал «окно закрылось»,
   * по которому программа возвращает фокус и предлагает убрать копии.
   */
  ipcMain.handle(
    'fileSearch:printWizard',
    async (_e, args: { ids?: string[] }): Promise<
      { ok: true; folder: string; mode: 'wizard' | 'explorer' } | { ok: false; error: string; folder?: string }
    > => {
      try {
        const paths = localPathsOf(args?.ids);
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        const staged = await stageLocalFiles(paths, 'Фото для печати');
        if (!staged.ok) return { ok: false, error: staged.error };
        const copies = staged.files.map((f) => f.path);
        // Тот же общий шаг печати, что у кнопок над отмеченными картинками.
        const res = await printPhotos(copies, { mode: 'os' });
        // Фокус в окно программы: мастер закрыт — оператор вернулся к нам.
        const win = BrowserWindow.getAllWindows()[0];
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.focus();
        }
        if (!res.ok) {
          // Принтера нет — папку с копиями открывать незачем: печатать всё равно нечем.
          if (res.reason === 'no-printers') return { ok: false, error: res.error };
          // Мастер не открылся — показываем папку с копиями, оператор вызовет мастер сам.
          await shell.openPath(staged.folder).catch(() => undefined);
          return {
            ok: false,
            error: `${res.error}. Открыта папка с копиями снимков — вызовите мастер печати вручную (Ctrl+P).`,
            folder: staged.folder,
          };
        }
        return { ok: true, folder: staged.folder, mode: 'wizard' };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Открыть папку, где лежат отмеченные файлы (на диске оператора, не на сервере). */
  ipcMain.handle(
    'fileSearch:revealFolder',
    async (_e, args: { ids?: string[] }): Promise<{ ok: true; folder: string } | { ok: false; error: string }> => {
      try {
        const paths = localPathsOf(args?.ids);
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        const folder = dirname(paths[0] ?? '');
        if (!folder) return { ok: false, error: 'Не удалось определить папку файла' };
        await shell.openPath(folder).catch(() => undefined);
        return { ok: true, folder };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  // ── Автосбор фотографий двигателей (промт КАРМАНА #279) ──────────────────
  //
  // Фоновая задача: обходит добавленные папки по КАРТЕ индекса (свой обход
  // с нуля не заводим), определяет двигателя по номеру из имени папки и кладёт
  // фотографии в «Фото и документы» карточки. Спорное не угадывается: по
  // такой находке спрашивается нейросеть через серверный реестр инструментов
  // (с проверкой прав), и если совета нет — решает человек.
  //
  // Сбор идёт ТИХО: окна нет, отчёт лежит рядом с программой и в журнале.
  const photoCollectDir = join(app.getPath('userData'), ENGINE_PHOTO_COLLECT_DIR_NAME);
  let photoCollectRunning = false;
  let photoCollectLastStartedAt = 0;

  /** Папки этого пользователя на этой машине (машинно-локальная настройка). */
  async function photoCollectFolders(): Promise<FileSearchFolderSource[]> {
    const userId = (await ctx.currentActor()) || 'local';
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchFolders);
    return parseFolderMap(raw)[userId] ?? [];
  }

  /**
   * Один проход сбора.
   *
   * Права — как у записи в карточку и у загрузки файла: без них сбор ничего
   * не меняет, а в отчёте говорит почему.
   */
  async function runPhotoCollect(): Promise<EnginePhotoCollectReport> {
    const db = ctx.dataDb();
    const apiBaseUrl = ctx.mgr.getApiBaseUrl();
    const actor = (await ctx.currentActor()) || 'local';
    const perms = await ctx.currentPermissions();
    const folders = await photoCollectFolders();

    // Порог простоя оператора: переменная окружения → настройка этой машины →
    // умолчание (5 минут). Задаётся в МИНУТАХ.
    const idle = resolveEnginePhotoIdleMs({
      envValue: process.env.MATRICA_ENGINE_PHOTO_COLLECT_IDLE_MINUTES ?? null,
      settingsValue: await settingsGetNumber(
        ctx.sysDb,
        SettingsKey.EnginePhotoCollectIdleMinutes,
        Number.NaN,
      ),
    });
    operatorActivity.setIdleMs(idle.idleMs);
    appendMainLogLine(app, `engine-photo-collect: порог простоя оператора ${Math.round(idle.idleMs / 1000)} с (${idle.source})`);

    const report = await collectEnginePhotos({
      ports: {
        suggestEngines: async (q: string) => suggestEnginesByNumberFragment(db, { q }),
        uploadFile: async (args) => {
          const res = await filesUpload(db, apiBaseUrl, {
            path: args.path,
            fileName: args.fileName,
            scope: args.scope,
            // Фоновая автозакачка: окно прогресса живёт в разделе «Поиск файлов» и
            // больше нигде (владелец 15.12.2026). Без этой области передача цеплялась
            // к вкладке, активной в момент старта, — и окно «гуляло» по программе.
            transferScope: FILE_TRANSFER_SCOPE_FILE_SEARCH,
          });
          if (!res.ok) return { ok: false as const, error: res.error };
          // Дедуп сервера: байты совпали с чужим файлом — в карточку его класть
          // нельзя (открыть может не получиться).
          if (res.deduped && res.canOpen === false) {
            return { ok: false as const, error: 'такой файл уже загружен — в карточку его не кладём' };
          }
          return { ok: true as const, file: res.file };
        },
        readAttachments: async (engineId: string) => {
          const details = await getEngineDetails(db, engineId).catch(() => null);
          const raw = details?.attributes?.attachments;
          return Array.isArray(raw) ? (raw as FileRef[]) : [];
        },
        writeAttachments: async (engineId: string, files: FileRef[]) => {
          if (perms['engines.edit'] !== true) throw new Error('нет права на изменение карточки двигателя');
          // B6.2-1b-ii: вложения — дверью карточки (строгая реплика), а не EAV-путём.
          const res = await saveEngineCardGated(
            {
              db,
              actor,
              canWriteStageRow: perms['work_sheets.edit'] === true || perms['operations.edit'] === true,
            },
            engineId,
            { attachments: files },
          );
          if (!res.ok) throw new Error(res.error);
        },
        askAi: async (request: EnginePhotoAiRequest) => {
          const res = await httpAuthed(
            db,
            apiBaseUrl,
            '/ai/photo-advice',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(request),
            },
            // Запрос к нейросети не повторяем: повтор — это вторая консультация.
            { timeoutMs: 60_000, attempts: 1 },
          );
          if (!res.ok) return null;
          const json = res.json as { ok?: boolean; advice?: EnginePhotoCollectAdvice } | undefined;
          if (!json?.ok || !json.advice) return null;
          return json.advice;
        },
      },
      folders,
      index: indexLookup ?? null,
      // Пока оператор в программе работает — закачка встаёт. Порог простоя и
      // сигналы активности — из детектора оператора (сигналы самой программы).
      activity: {
        lastActivityAt: () => operatorActivity.snapshot().lastActivityAt,
        lastActivityKind: () => operatorActivity.snapshot().lastActivityKind,
        idleMs: () => operatorActivity.idleMs,
        waitUntilIdle: () => operatorActivity.waitUntilIdle(),
      },
      log: (line: string) => {
        try {
          appendMainLogLine(app, line);
        } catch {
          // журнал не должен ронять программу
        }
      },
    });

    if (perms['engines.edit'] !== true || perms['files.upload'] !== true) {
      report.notes.push(
        'нет права на запись в карточку двигателя или на загрузку файлов — сбор ничего не менял',
      );
    }
    await saveEnginePhotoCollectReport(photoCollectDir, report);
    return report;
  }

  /** Проход сбора — с защитой от наложения (две задачи одновременно не идут). */
  async function runPhotoCollectOnce(): Promise<EnginePhotoCollectReport | null> {
    if (photoCollectRunning) return null;
    photoCollectRunning = true;
    photoCollectLastStartedAt = Date.now();
    try {
      return await runPhotoCollect();
    } catch (e) {
      appendMainLogLine(app, `engine-photo-collect: проход не удался — ${String(e)}`);
      return null;
    } finally {
      photoCollectRunning = false;
    }
  }

  /**
   * Расписание фонового сбора.
   *
   * Первый проход — через минуту после старта программы (к этому времени папки
   * и карта деревьев уже на месте), дальше — раз в шесть часов. Таймеры не
   * удерживают программу: `unref`.
   */
  const PHOTO_COLLECT_FIRST_RUN_MS = 60_000;
  const PHOTO_COLLECT_PERIOD_MS = 6 * 60 * 60 * 1000;
  const firstRun = setTimeout(() => {
    void runPhotoCollectOnce();
  }, PHOTO_COLLECT_FIRST_RUN_MS);
  firstRun.unref?.();
  const period = setInterval(() => {
    void runPhotoCollectOnce();
  }, PHOTO_COLLECT_PERIOD_MS);
  period.unref?.();

  /** Отчёт о сборе: что собрано, что пропущено и почему. */
  ipcMain.handle(
    'fileSearch:photoCollect:report',
    async (): Promise<
      { ok: true; report: EnginePhotoCollectReport | null; history: EnginePhotoCollectReport[] } | Err
    > => {
      try {
        const history = await readEnginePhotoCollectReports(photoCollectDir);
        return { ok: true, report: history[0] ?? null, history };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Состояние фонового сбора: идёт ли сейчас и когда был последний проход. */
  ipcMain.handle(
    'fileSearch:photoCollect:status',
    async (): Promise<{ ok: true; running: boolean; lastStartedAt: number } | Err> => {
      try {
        return { ok: true, running: photoCollectRunning, lastStartedAt: photoCollectLastStartedAt };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Собрать сейчас — по кнопке оператора (тот же проход, что идёт по расписанию). */
  ipcMain.handle(
    'fileSearch:photoCollect:run',
    async (): Promise<{ ok: true; report: EnginePhotoCollectReport } | Err> => {
      const gate = await requirePermOrResult(ctx, 'engines.edit');
      if (!gate.ok) return gate as Err;
      if (isViewMode(ctx)) return viewModeWriteError();
      const report = await runPhotoCollectOnce();
      if (!report) return { ok: false, error: 'сбор уже идёт — дождитесь окончания' };
      return { ok: true, report };
    },
  );

  /**
   * Копии отмеченных файлов во временную папку оператора — для почты и отправки.
   *
   * Пути копий «выданы» главным процессом: renderer сможет отдать их обратно
   * (загрузка на сервер, отправка в чат), но не сможет подсунуть произвольный путь.
   */
  ipcMain.handle(
    'fileSearch:stageForShare',
    async (_e, args: { ids?: string[]; label?: string }): Promise<
      { ok: true; folder: string; paths: string[]; names: string[] } | { ok: false; error: string }
    > => {
      try {
        const paths = localPathsOf(args?.ids);
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        const staged = await stageLocalFiles(paths, String(args?.label || 'Файлы для отправки'));
        if (!staged.ok) return { ok: false, error: staged.error };
        return {
          ok: true,
          folder: staged.folder,
          paths: staged.files.map((f) => f.path),
          names: staged.files.map((f) => f.name),
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Убрать временные копии (после печати/отправки или по просьбе оператора). */
  ipcMain.handle(
    'fileSearch:cleanupTempFolder',
    async (_e, args: { folder?: string }): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
      try {
        const removed = await removeStagedFolder(String(args?.folder ?? ''));
        return { ok: true, removed };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Скопировать пути отмеченных файлов в буфер обмена. */
  ipcMain.handle(
    'fileSearch:copyPaths',
    async (_e, args: { ids?: string[] }): Promise<{ ok: true; count: number } | { ok: false; error: string }> => {
      try {
        const paths = localPathsOf(args?.ids);
        if (paths.length === 0) return { ok: false, error: 'Не выбрано ни одной картинки' };
        clipboard.writeText(paths.join('\r\n'));
        return { ok: true, count: paths.length };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  // ── Умный перенос данных двигателей из внешних файлов ────────────────────
  //
  // Фоновая задача: читает книги с данными по двигателям (те же файлы, что
  // оператор добавил в «Поиске по файлам»), сверяет их с карточками и
  // переносит недостающее. Спорное не угадывается: сначала нейросеть, потом
  // оператор (вопрос с показом источника и цели).
  //
  // СОДЕРЖИМОЕ НЕ КЭШИРУЕТСЯ: файлы постоянно обновляются, и закешированное
  // содержимое было бы враньём. Запоминаются ПУТИ (машинно-локальная
  // настройка пользователя), а не байты.
  const dataImportDir = join(app.getPath('userData'), ENGINE_DATA_IMPORT_DIR_NAME);
  let dataImportRunning = false;
  let dataImportLastStartedAt = 0;
  /** Вопросы, ждущие оператора (по последнему проходу). */
  let dataImportQuestions: EngineDataImportQuestion[] = [];
  /**
   * Последний снимок хода переноса — что модуль реально сделал.
   *
   * Живёт в главном процессе, а не в отчёте: он нужен ПРОХОДЯЩЕМУ индикатору
   * в интерфейсе (иначе в фоновом проходе оператор увидит «Идёт перенос…» и
   * ничего больше). Снимок — те же числа отчёта, см.
   * `engineDataImportProgressFromReport`.
   */
  let dataImportProgress: EngineDataImportProgress | null = null;

  /** Разослать снимок во все окна — индикация обновляется на месте. */
  function broadcastDataImportProgress(progress: EngineDataImportProgress): void {
    dataImportProgress = progress;
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        win.webContents.send('fileSearch:dataImport:progress', progress);
      }
    } catch {
      // окно могло закрыться — индикация оператору уже не нужна
    }
  }

  /**
   * Учесть запись, которую подтвердил оператор.
   *
   * Ответ оператора — такой же факт, как и запись модуля: в карточку поехало
   * поле. Индикация показывает последнюю такую запись, чтобы оператор мог
   * сходить и посмотреть именно эту карточку.
   */
  function noteDataImportOperatorWrite(engineNumber: string, fieldLabels: string[]): void {
    const base = dataImportProgress ?? {
      running: false,
      sourcesScanned: 0,
      rowsParsed: 0,
      enginesFound: 0,
      cardsCreated: 0,
      recordsAdded: 0,
      gapsFound: 0,
      aiConsulted: 0,
      lastEngine: null,
    };
    const sameEngine = base.lastEngine?.engineNumber === engineNumber ? base.lastEngine : null;
    const fields = [...(sameEngine?.fields ?? []), ...fieldLabels].filter(
      (label, i, all) => label && all.indexOf(label) === i,
    );
    broadcastDataImportProgress({
      ...base,
      recordsAdded: base.recordsAdded + fieldLabels.length,
      lastEngine: { engineNumber, fields },
    });
  }

  /** Источники-файлы этого пользователя на этой машине (машинно-локальная настройка). */
  async function dataImportSources(): Promise<FileSearchSource[]> {
    const userId = (await ctx.currentActor()) || 'local';
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.FileSearchSources);
    return parseSourceMap(raw)[userId] ?? [];
  }

  /**
   * Числовая настройка этой машины.
   *
   * Прочитать не удалось — `null`: фон не должен из-за настройки падать. Тогда
   * работает умолчание (или переменная окружения).
   */
  async function machineSettingNumber(key: SettingsKey): Promise<number | null> {
    try {
      const value = await settingsGetNumber(ctx.sysDb, key, Number.NaN);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * Один проход переноса.
   *
   * Права — как у записи в карточку: без `engines.edit` перенос ничего не
   * меняет, и в отчёте говорится почему.
   */
  async function runDataImport(): Promise<EngineDataImportReport> {
    const db = ctx.dataDb();
    const apiBaseUrl = ctx.mgr.getApiBaseUrl();
    const actor = (await ctx.currentActor()) || 'local';
    const perms = await ctx.currentPermissions();
    const sources = await dataImportSources();

    // Порог простоя оператора — тот же, что у автосбора фото (5 минут по
    // умолчанию, настраивается без кода).
    const idle = resolveEnginePhotoIdleMs({
      envValue: process.env.MATRICA_ENGINE_PHOTO_COLLECT_IDLE_MINUTES ?? null,
      settingsValue: await machineSettingNumber(SettingsKey.EnginePhotoCollectIdleMinutes),
    });
    operatorActivity.setIdleMs(idle.idleMs);

    /**
     * Замечания прохода — собираем в отдельный список.
     *
     * ПОЧЕМУ НЕ СРАЗУ В ОТЧЁТ. `report` ниже объявлен через `const` и до
     * завершения этого `await` ещё НЕ ИНИЦИАЛИЗИРОВАН. Обращение к нему из
     * портов (замечание о книге, предупреждение о записи этапа) давало
     * `ReferenceError: Cannot access 'report' before initialization` — а этот
     * отказ ловился как «запись не удалась», хотя запись УЖЕ ПРОШЛА. Оператор
     * видел «перенесено: 0», а в карточке стояла новая дата (живая проверка
     * 10.12.2026). Собираем замечания отдельно и кладём в отчёт после прохода.
     */
    const passNotes: string[] = [];

    const report = await runEngineDataImport({
      ports: {
        readSourceSheets: async (source) => {
          // Строки двигателей живут в книгах: Word и текст разбирать нечего.
          if (source.kind !== 'excel') return [];
          const readNotes: string[] = [];
          const sheets = await readExcelSheets(source.path, readNotes);
          for (const note of readNotes) passNotes.push(`«${source.name}»: ${note}`);
          return sheets;
        },
        findEngines: async (engineNumber) => findEnginesForDataImport(db, engineNumber),
        // Ссылка на справочник: вид двигателя из файла ищем в справочнике марок
        // (решение владельца 11.12.2026) — в карточку пишется ссылка на марку,
        // а не набранный текст. Нет соответствия — пишем молча не будем.
        resolveReference: async (target, text) => {
          if (target.code !== 'engine_kind') return null;
          return findEngineBrandByName(db, text);
        },
        // Память переноса: что уже сделано (лежит на диске, переживает проход).
        memory: {
          load: () => loadEngineDataImportMemory(dataImportDir),
          save: (memory) => saveEngineDataImportMemory(dataImportDir, memory),
        },
        createEngineCard: async ({ engineNumber, fields, otherVisitOf }) => {
          // Заведение карточки — той же дверью, что и правка: гейты дублей,
          // гейт вида двигателя и авто-этапы живут внутри неё. Номер двигателя
          // берётся из аргумента — он и есть ключ карточки.
          const engineId = randomUUID();
          const stageWritePerms = await ctx.currentPermissions();
          const res = await saveEngineCardGated(
            {
              db,
              actor,
              canWriteStageRow:
                stageWritePerms['work_sheets.edit'] === true || stageWritePerms['operations.edit'] === true,
            },
            engineId,
            { engine_number: engineNumber, ...fields },
            // Карточка ПРОШЛОГО заезда того же номера: гейт дублей пропускает
            // такой случай по явному указанию (номер у номера уже есть).
            otherVisitOf ? { otherVisitOf } : undefined,
          );
          if (!res.ok) return { ok: false as const, error: res.error };
          for (const warning of res.warnings ?? []) passNotes.push(warning);
          return { ok: true as const, engineId };
        },
        writeEngineFields: async (engineId, fields) => {
          // ЕДИНСТВЕННАЯ ДВЕРЬ записи в карточку: гейты дублей и авто-этапы
          // живут внутри неё.
          const stageWritePerms = await ctx.currentPermissions();
          const res = await saveEngineCardGated(
            {
              db,
              actor,
              canWriteStageRow:
                stageWritePerms['work_sheets.edit'] === true || stageWritePerms['operations.edit'] === true,
            },
            engineId,
            fields,
          );
          if (!res.ok) throw new Error(res.error);
          for (const warning of res.warnings ?? []) passNotes.push(warning);
        },
        askAi: async (request: EngineDataImportAiRequest) => {
          const res = await httpAuthed(
            db,
            apiBaseUrl,
            '/ai/data-import-advice',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(request),
            },
            // Запрос к нейросети не повторяем: повтор — это вторая консультация.
            { timeoutMs: 60_000, attempts: 1 },
          );
          if (!res.ok) return null;
          const json = res.json as { ok?: boolean; advice?: EngineDataImportAdvice } | undefined;
          if (!json?.ok || !json.advice) return null;
          return json.advice;
        },
      },
      sources,
      activity: {
        lastActivityAt: () => operatorActivity.snapshot().lastActivityAt,
        lastActivityKind: () => operatorActivity.snapshot().lastActivityKind,
        idleMs: () => operatorActivity.idleMs,
        waitUntilIdle: () => operatorActivity.waitUntilIdle(),
      },
      log: (line: string) => {
        try {
          appendMainLogLine(app, line);
        } catch {
          // журнал не должен ронять программу
        }
      },
      // Индикация оператору обновляется ПО ХОДУ прохода — и по кнопке, и по
      // расписанию (фоновый проход). Снимок приходит из отчёта, поэтому числа
      // в строке — это ровно то, что модуль реально сделал.
      onProgress: (progress) => {
        broadcastDataImportProgress(progress);
      },
    });

    // Замечания, собранные портами, — в отчёт (теперь отчёт уже инициализирован).
    report.notes.push(...passNotes);
    if (perms['engines.edit'] !== true) {
      report.notes.push('нет права на запись в карточку двигателя — перенос ничего не менял');
    }
    dataImportQuestions = report.questions;
    await saveEngineDataImportReport(dataImportDir, report);
    return report;
  }

  /** Проход переноса — с защитой от наложения (две задачи одновременно не идут). */
  async function runDataImportOnce(): Promise<EngineDataImportReport | null> {
    if (dataImportRunning) return null;
    dataImportRunning = true;
    dataImportLastStartedAt = Date.now();
    try {
      return await runDataImport();
    } catch (e) {
      appendMainLogLine(app, `engine-data-import: проход не удался — ${String(e)}`);
      return null;
    } finally {
      dataImportRunning = false;
    }
  }

  /**
   * Расписание обхода источников.
   *
   * Первый проход — через две минуты после старта программы (к этому времени
   * файлы оператора уже на месте), дальше — по настройке (по умолчанию раз в
   * шесть часов). Настройка: переменная окружения
   * `MATRICA_ENGINE_DATA_IMPORT_INTERVAL_MINUTES` → машинная настройка
   * `engineDataImport.intervalMinutes` → умолчание. Таймер не удерживает
   * программу: `unref`.
   */
  const DATA_IMPORT_FIRST_RUN_MS = 2 * 60_000;
  let dataImportTimer: ReturnType<typeof setTimeout> | null = null;

  async function scheduleDataImport(delayMs: number | null): Promise<void> {
    const interval = resolveEngineDataImportIntervalMs({
      envValue: process.env.MATRICA_ENGINE_DATA_IMPORT_INTERVAL_MINUTES ?? null,
      settingsValue: await machineSettingNumber(SettingsKey.EngineDataImportIntervalMinutes),
    });
    const delay = delayMs ?? interval.intervalMs;
    dataImportTimer = setTimeout(() => {
      void (async () => {
        try {
          await runDataImportOnce();
        } finally {
          await scheduleDataImport(null);
        }
      })();
    }, delay);
    dataImportTimer.unref?.();
  }

  void scheduleDataImport(DATA_IMPORT_FIRST_RUN_MS).catch((e) => {
    appendMainLogLine(app, `engine-data-import: расписание не настроено — ${String(e)}`);
  });

  /** Отчёт о переносе: что прочитано, что записано, что ждёт оператора. */
  ipcMain.handle(
    'fileSearch:dataImport:report',
    async (): Promise<
      | {
          ok: true;
          report: EngineDataImportReport | null;
          history: EngineDataImportReport[];
          questions: EngineDataImportQuestion[];
        }
      | Err
    > => {
      try {
        const history = await readEngineDataImportReports(dataImportDir);
        return { ok: true, report: history[0] ?? null, history, questions: dataImportQuestions };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Состояние фонового переноса: идёт ли сейчас и когда был последний проход. */
  ipcMain.handle(
    'fileSearch:dataImport:status',
    async (): Promise<{ ok: true; running: boolean; lastStartedAt: number } | Err> => {
      try {
        return { ok: true, running: dataImportRunning, lastStartedAt: dataImportLastStartedAt };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /**
   * Текущий снимок хода переноса — что модуль реально сделал.
   *
   * Нужен, чтобы панель показала СВЕЖИЕ значения, даже если оператор открыл её
   * после начала прохода (особенно фонового, по расписанию): подписка на
   * событие даст только то, что случится дальше, а этот канал отдаёт и то,
   * что уже сделано. `null` — проходов ещё не было.
   */
  ipcMain.handle(
    'fileSearch:dataImport:progress',
    async (): Promise<{ ok: true; progress: EngineDataImportProgress | null } | Err> => {
      try {
        return { ok: true, progress: dataImportProgress };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  /** Перенести сейчас — по кнопке оператора (тот же проход, что идёт по расписанию). */
  ipcMain.handle(
    'fileSearch:dataImport:run',
    async (): Promise<{ ok: true; report: EngineDataImportReport } | Err> => {
      const gate = await requirePermOrResult(ctx, 'engines.edit');
      if (!gate.ok) return gate as Err;
      if (isViewMode(ctx)) return viewModeWriteError();
      const report = await runDataImportOnce();
      if (!report) return { ok: false, error: 'перенос уже идёт — дождитесь окончания' };
      return { ok: true, report };
    },
  );

  /**
   * Ответ оператора на вопрос.
   *
   * `write` — записать в названное поле карточки (только после подтверждения
   * оператора, как просил владелец); `skip` — не записывать.
   *
   * Вопрос о ЗАВЕДЕНИИ карточки (двигателя не было в программе) — ответ другой:
   * оператор выбирает вид двигателя, и карточка заводится вместе с однозначными
   * полями строки.
   */
  ipcMain.handle(
    'fileSearch:dataImport:answer',
    async (
      _e,
      args: {
        questionId?: string;
        decision?: 'write' | 'skip';
        fieldCode?: string;
        kind?: 'military' | 'civil';
      },
    ): Promise<{ ok: true; applied: boolean; message: string } | Err> => {
      try {
        const gate = await requirePermOrResult(ctx, 'engines.edit');
        if (!gate.ok) return gate as Err;
        if (isViewMode(ctx)) return viewModeWriteError();

        const questionId = String(args?.questionId ?? '').trim();
        const question = dataImportQuestions.find((item) => item.id === questionId);
        if (!question) return { ok: false, error: 'вопрос не найден — проход уже завершён' };

        const decision = args?.decision === 'write' ? 'write' : 'skip';
        if (decision === 'skip') {
          dataImportQuestions = dataImportQuestions.filter((item) => item.id !== questionId);
          // Вопрос снят — запомнили: в следующем проходе он не задаётся заново.
          await rememberEngineDataImportDecision({
            storageDir: dataImportDir,
            gapId: question.gapId,
            newValue: question.newValue,
            status: 'skipped',
            engineId: question.engineId,
            decidedBy: 'operator',
          });
          appendMainLogLine(
            app,
            `engine-data-import: оператор отказался — ${question.sourceName}, строка ${question.rowNumber}, «${question.columnHeader}»`,
          );
          return { ok: true, applied: false, message: 'Записано не будем — вопрос снят' };
        }

        const db = ctx.dataDb();
        const actor = (await ctx.currentActor()) || 'local';
        const stageWritePerms = await ctx.currentPermissions();

        // ── Вопрос о заведении карточки ──────────────────────────────────────
        if (question.createCard) {
          const kind = args?.kind === 'civil' ? 'civil' : args?.kind === 'military' ? 'military' : null;
          if (!kind) {
            return { ok: false, error: 'выберите вид двигателя — без него карточку завести нельзя' };
          }
          // Заезд: карточка соседнего заезда того же номера (если заводится
          // ЗАЕЗД, а не новый двигатель).
          const visitLink = question.visitLink ?? null;
          const fields: Record<string, unknown> = {
            engine_number: question.engineNumber,
            engine_kind: kind,
          };
          for (const planned of question.plannedFields ?? []) {
            const target = engineDataImportTarget(planned.code);
            if (!target) continue;
            const payload = engineDataImportPayload(target, planned.value);
            if (payload == null) continue;
            fields[target.code] = payload;
            if (target.stageFlag) fields[target.stageFlag.code] = true;
          }
          // Заезд НОВЕЕ прежнего: новая карточка сама помечается «повторным
          // заездом» и ссылается на прежний заезд.
          if (visitLink && !visitLink.newCardIsEarlier) {
            fields.repeat_arrival_flag = true;
            fields.previous_arrival_id = visitLink.otherEngineId;
          }
          // Заезд ПРОШЛЫЙ: карточка идёт с флагом заездов — иначе серверный
          // гейт номера её не примет (номер уже занят карточкой текущего
          // заезда). МЕСТО в группе заездов карточка не читает своим флагом, а
          // берёт из общего правила (владелец 22.09.2026) — отклонение
          // зафиксировано в docs/pending/engine-import-visit-coherence-2026-12-17.md.
          if (visitLink?.newCardIsEarlier) {
            fields.repeat_arrival_flag = true;
          }
          const engineId = randomUUID();
          const res = await saveEngineCardGated(
            {
              db,
              actor,
              canWriteStageRow:
                stageWritePerms['work_sheets.edit'] === true || stageWritePerms['operations.edit'] === true,
            },
            engineId,
            fields,
            // Карточка ПРОШЛОГО заезда: гейт дублей по номеру её не пустит, а
            // это не дубль — пропускаем по явному указанию соседнего заезда.
            visitLink?.newCardIsEarlier ? { otherVisitOf: visitLink.otherEngineId } : undefined,
          );
          if (!res.ok) return { ok: false, error: res.error };
          // Заезд ПРОШЛЫЙ: карточка следующего заезда становится «повторным
          // заездом» и ссылается на новую карточку.
          if (visitLink?.newCardIsEarlier && visitLink.otherEngineId) {
            const other = await getEngineDetails(db, visitLink.otherEngineId).catch(() => null);
            const linked = String((other?.attributes as Record<string, unknown>)?.previous_arrival_id ?? '');
            const linkFields: Record<string, unknown> = { repeat_arrival_flag: true };
            if (!linked) linkFields.previous_arrival_id = engineId;
            const linkRes = await saveEngineCardGated(
              {
                db,
                actor,
                canWriteStageRow:
                  stageWritePerms['work_sheets.edit'] === true || stageWritePerms['operations.edit'] === true,
              },
              visitLink.otherEngineId,
              linkFields,
            );
            if (!linkRes.ok) return { ok: false, error: linkRes.error };
          }
          dataImportQuestions = dataImportQuestions.filter((item) => item.id !== questionId);
          // Карточка заведена — запомнили: повторный проход не заведёт её заново
          // и не спросит про то же самое.
          await rememberEngineDataImportDecision({
            storageDir: dataImportDir,
            gapId: question.gapId,
            newValue: question.newValue,
            status: 'applied',
            writtenValue: question.newValue,
            engineId: engineId,
            decidedBy: 'operator',
          });
          appendMainLogLine(
            app,
            `engine-data-import: оператор завёл карточку — ${question.engineNumber}, вид ${kind === 'military' ? 'ГОЗ' : 'гражданский'}, ` +
              `полей ${Object.keys(fields).length - 2}; из «${question.sourceName}», строка ${question.rowNumber}`,
          );
          // Карточка заведена и наполнена — это факт, который показываем в
          // индикации (оператор может сходить и посмотреть её глазами).
          noteDataImportOperatorWrite(
            question.engineNumber,
            (question.plannedFields ?? []).map((field) => field.label),
          );
          return {
            ok: true,
            applied: true,
            message: `Карточка «${question.engineNumber}» заведена`,
          };
        }

        const fieldCode = String(args?.fieldCode ?? question.fieldCode ?? '').trim();
        const target = engineDataImportTarget(fieldCode);
        if (!target) {
          return { ok: false, error: 'выберите поле карточки, куда записать значение' };
        }
        if (!question.engineId) {
          return { ok: false, error: 'двигатель не найден — записывать некуда' };
        }

        // Значение вида двигателя идёт ссылкой на марку из справочника, а не
        // набранным текстом (решение владельца 11.12.2026): тот же сборщик полей,
        // что и в автоматическом пути (engineDataImportFieldsFor).
        const reference = target.reference
          ? await findEngineBrandByName(db, question.newValue).catch(() => null)
          : null;
        const fields = engineDataImportFieldsFor({ target, value: question.newValue, reference });
        if (!fields) {
          return { ok: false, error: `значение «${question.newValue}» не подходит полю «${target.label}»` };
        }

        const res = await saveEngineCardGated(
          {
            db,
            actor,
            canWriteStageRow:
              stageWritePerms['work_sheets.edit'] === true || stageWritePerms['operations.edit'] === true,
          },
          question.engineId,
          fields,
        );
        if (!res.ok) return { ok: false, error: res.error };

        dataImportQuestions = dataImportQuestions.filter((item) => item.id !== questionId);
        // Оператор ответил — запомнили: в следующем проходе тот же вопрос ни
        // модели, ни оператору не задаётся заново.
        await rememberEngineDataImportDecision({
          storageDir: dataImportDir,
          gapId: question.gapId,
          newValue: question.newValue,
          status: 'applied',
          writtenValue: engineDataImportCardValueText(fields[target.code] ?? null),
          engineId: question.engineId,
          decidedBy: 'operator',
        });
        appendMainLogLine(
          app,
          `engine-data-import: оператор подтвердил — ${question.sourceName}, строка ${question.rowNumber}, ` +
            `поле «${target.label}» = «${question.newValue}»`,
        );
        // Поле записано оператором — показываем это в индикации: карточка
        // изменилась, оператор может её посмотреть.
        noteDataImportOperatorWrite(question.engineNumber, [target.label]);
        return { ok: true, applied: true, message: `Записано в «${target.label}»` };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );
}
