// Автосбор фотографий двигателей из сетевых папок (промт КАРМАНА #279).
//
// ЗАДАЧА. У клиента есть сетевые папки с фотографиями двигателей, и в именах
// папок — номера двигателей («Э06АТ0889»). Программа сама находит такие папки,
// копирует фотографии в хранилище программы и кладёт их в «Фото и документы»
// карточки двигателя — без действий оператора.
//
// НА ЧЁМ ЕДЕТ. На существующем модуле поиска по папкам: обход дерева идёт
// отдельным процессом (`folderIndexService.ts`), а здесь мы читаем ГОТОВУЮ КАРТУ
// (`FolderIndexLookup.load`) — своего обхода с нуля у модуля не появилось, и
// потолки те же (глубина, папки, файлы, картинки на находку).
//
// ГЛАВНОЕ ПРАВИЛО. Спорное — не угадываем. Номер подходит нескольким
// двигателям, движок не найден, в папке нет фото или в папке видно несколько
// номеров — такая находка НИКУДА не кладётся: она попадает в список «пропущено
// — с какой причиной», и по ней спрашивается нейросеть (через серверный реестр
// инструментов с проверкой прав). Не решила нейросеть — решает человек.
//
// ИДЕМПОТЕНТНОСТЬ. Фотография, которая уже лежит в карточке (то же имя и тот
// же размер), не грузится заново; список вложений только дополняется, ничего
// не перезаписывается. На исходных папках сбор ничего не пишет и не удаляет:
// файлы читаются для копирования в хранилище программы.
//
// ЗАПИСЬ В КАРТОЧКУ. Тем же путём, что и кнопка «Прикрепить» у оператора:
// `filesUpload` (копия в хранилище программы) + запись атрибута `attachments`.
// Других путей записи в карточку модуль не заводит.

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

import {
  attachmentAlreadyInCard,
  enginePhotoNumberTail,
  enginePhotoNumberTokens,
  enginePhotoOperatorActivityKindText,
  emptyEnginePhotoCollectReport,
  folderForeignEngineNumbers,
  isOperatorIdleSince,
  mergeEnginePhotoAttachments,
  resolveEnginePhotoCandidates,
  type EnginePhotoAiRequest,
  type EnginePhotoCollectAdvice,
  type EnginePhotoCollectReport,
  type EnginePhotoCollectSkip,
  type EnginePhotoEngineCandidate,
  type EnginePhotoOperatorActivity,
  type FileRef,
  type FileSearchFolderIndex,
  type FileSearchFolderSource,
} from '@matricarmz/shared';

import {
  MAX_FOLDER_MATCHES,
  MAX_IMAGES_PER_MATCH,
  MAX_SCANNED_FOLDERS,
  type FolderIndexLookup,
} from './fileSearchFolderService.js';

/** Потолок папок двигателей за один проход — как у поиска по папкам. */
export const ENGINE_PHOTO_COLLECT_MAX_FOLDERS = MAX_FOLDER_MATCHES;
/** Потолок фотографий из одной папки за проход — как у поиска по папкам. */
export const ENGINE_PHOTO_COLLECT_MAX_PHOTOS_PER_FOLDER = MAX_IMAGES_PER_MATCH;
/** Потолок загрузок за проход: иначе одна большая сеть задавит машину. */
export const ENGINE_PHOTO_COLLECT_MAX_UPLOADS_PER_RUN = 1000;
/** Сколько отчётов храним рядом с программой (машинно-локально). */
export const ENGINE_PHOTO_COLLECT_REPORT_HISTORY = 20;

/**
 * Двери, через которые сбор ходит наружу.
 *
 * Вынесены в порты намеренно: правила сбора должны проверяться без диска, без
 * сервера и без базы — иначе «идемпотентность» и «спорное не угадываем» было бы
 * нечем доказать.
 */
export type EnginePhotoCollectPorts = {
  /** Подсказки по номеру — тот же сервис, что и в поиске по папкам. */
  suggestEngines: (q: string) => Promise<{ suggestions: Array<{ id: string; engineNumber: string }> }>;
  /** Копирование файла в хранилище программы (файл открывается без сети). */
  uploadFile: (args: {
    path: string;
    fileName: string;
    scope: { ownerType: string; ownerId: string; category: string };
  }) => Promise<{ ok: true; file: FileRef } | { ok: false; error: string }>;
  /** Что уже лежит в карточке двигателя. */
  readAttachments: (engineId: string) => Promise<FileRef[]>;
  /** Запись вложений в карточку — тем же путём, что у кнопки «Прикрепить». */
  writeAttachments: (engineId: string, files: FileRef[]) => Promise<void>;
  /** Совет нейросети по спорной находке (серверный реестр инструментов). */
  askAi: (request: EnginePhotoAiRequest) => Promise<EnginePhotoCollectAdvice | null>;
};

/** Что сбору нужно снаружи. */
export type EnginePhotoCollectOptions = {
  ports: EnginePhotoCollectPorts;
  /** Папки, добавленные оператором (машинно-локальная настройка). */
  folders: readonly FileSearchFolderSource[];
  /** Карта дерева папки: есть свежая — идём по ней, нет — строим в фоне. */
  index: FolderIndexLookup | null;
  /**
   * Активность оператора — чтобы закачка вставала, пока он в программе работает.
   *
   * Не задана — закачка идёт без оглядки на оператора (как раньше).
   */
  activity?: EnginePhotoOperatorActivity;
  /** Журнал клиента. */
  log: (line: string) => void;
  /** Часы (для тестов). */
  now?: () => number;
};

/** Запись карточки: что в неё положим и что уже лежит. */
type EngineBucket = {
  engineNumber: string;
  existing: FileRef[];
  added: FileRef[];
};

/** Файл карты индекса, приведённый к виду, удобному сбору. */
type IndexFile = { relativePath: string; name: string; size: number | null; isImage: boolean };

/** Папка карты индекса. */
type IndexFolder = { relativePath: string; name: string };

function parentPathOf(relativePath: string): string {
  const at = relativePath.lastIndexOf(sep);
  return at <= 0 ? '' : relativePath.slice(0, at);
}

function childFoldersOf(folders: readonly IndexFolder[], relativePath: string): IndexFolder[] {
  return folders.filter((folder) => folder.relativePath !== relativePath && parentPathOf(folder.relativePath) === relativePath);
}

/**
 * Кому принадлежит фотография: самой глубокой папке двигателя, внутри которой она лежит.
 *
 * Фотография в подпапке «Э06АТ0890» не должна попасть и в «Э06АТ0889» (папку
 * выше): иначе одно и то же фото уедет в две карточки. Владелец — тот, у кого
 * путь длиннее.
 */
function ownerFolderOf(
  photo: IndexFile,
  engineFolders: readonly IndexFolder[],
): IndexFolder | null {
  let best: IndexFolder | null = null;
  for (const folder of engineFolders) {
    // Корень источника (relativePath = '') — префикс пустой, он подходит всему
    // дереву; остальные папки подходят только своему поддереву.
    const prefix = folder.relativePath ? folder.relativePath + sep : '';
    if (!photo.relativePath.startsWith(prefix)) continue;
    if (!best || folder.relativePath.length > best.relativePath.length) best = folder;
  }
  return best;
}

/**
 * Живой ли оператор? Пока он в программе работает — закачка встаёт.
 *
 * МЯГКО. Проверка стоит МЕЖДУ файлами: уже начатая передача доживает до конца,
 * недозагруженных фотографий не остаётся. Дождавшись простоя, сбор продолжает
 * с того же места — сам, без участия человека.
 *
 * `stop` — ждать простоя не удалось (перебили, часы ушли): дальше идти нельзя,
 * файл не трогаем.
 */
async function pauseWhileOperatorWorks(
  options: EnginePhotoCollectOptions,
  report: EnginePhotoCollectReport,
  context: string,
): Promise<'go' | 'stop'> {
  const activity = options.activity;
  if (!activity) return 'go';

  const now = options.now ? options.now() : Date.now();
  const idleMs = activity.idleMs();
  const lastActivityAt = activity.lastActivityAt();
  if (isOperatorIdleSince({ lastActivityAt, now, idleMs })) return 'go';

  const kind = activity.lastActivityKind();
  const why = kind ? enginePhotoOperatorActivityKindText(kind) : 'работа в программе';
  const since = lastActivityAt > 0 ? Math.max(0, now - lastActivityAt) : 0;
  report.pauses.push({ kind: 'paused', at: now, idleMs: since, reason: why });
  options.log(
    `engine-photo-collect: пауза — оператор работает в программе (${why}; ${context}); ` +
      `простой ${since} мс < порога ${idleMs} мс — ждём тишины`,
  );

  if (!activity.waitUntilIdle) return 'stop';
  try {
    const resumed = await activity.waitUntilIdle();
    report.pauses.push({
      kind: 'resumed',
      at: resumed.at,
      idleMs: resumed.idleMs,
      reason: `тишина ${resumed.idleMs} мс — не меньше порога ${idleMs} мс`,
    });
    options.log(
      `engine-photo-collect: возобновление — простой ${resumed.idleMs} мс (порог ${idleMs} мс)`,
    );
    return 'go';
  } catch (e) {
    report.notes.push(`Ожидание простоя оператора прервано — ${String(e)}`);
    options.log(`engine-photo-collect: ожидание простоя прервано — ${String(e)}`);
    return 'stop';
  }
}

/**
 * Собрать фотографии двигателей из добавленных папок.
 *
 * Возвращает отчёт: сколько папок просмотрено, сколько фотографий добавлено,
 * что пропущено и почему, кого и о чём спрашивали у нейросети.
 */
export async function collectEnginePhotos(options: EnginePhotoCollectOptions): Promise<EnginePhotoCollectReport> {
  const now = options.now ?? (() => Date.now());
  const report = emptyEnginePhotoCollectReport(now());
  const folders = options.folders ?? [];
  if (folders.length === 0) {
    report.notes.push('Папки не добавлены — собирать нечего');
    return report;
  }

  const buckets = new Map<string, EngineBucket>();
  let uploads = 0;
  /** Ждать простоя не удалось — проход останавливаем целиком. */
  let halted = false;

  for (const source of folders) {
    if (halted) break;
    const index: FileSearchFolderIndex | null = options.index ? await options.index.load(source) : null;
    if (!index) {
      // Карты нет — она строится в фоне. Своего обхода с нуля не делаем:
      // следующий проход уже пойдёт по карте.
      options.index?.requestBuild(source);
      report.notes.push(`«${source.name}»: карта дерева ещё строится — в этом проходе папка не просмотрена`);
      continue;
    }
    report.sourcesScanned += 1;

    const indexFolders: IndexFolder[] = [];
    const indexFiles: IndexFile[] = [];
    for (const entry of index.entries ?? []) {
      if (entry.kind === 'folder') {
        indexFolders.push({ relativePath: entry.relativePath, name: entry.name });
        continue;
      }
      indexFiles.push({
        relativePath: entry.relativePath,
        name: entry.name,
        size: entry.size ?? null,
        isImage: entry.isImage === true,
      });
    }

    // Папки двигателя — те, в имени которых есть цифровая серия.
    const engineFolders = indexFolders.filter((folder) => enginePhotoNumberTokens(folder.name).length > 0);
    if (engineFolders.length === 0) continue;

    for (const folder of engineFolders) {
      if (halted) break;
      if (report.engineFolders >= ENGINE_PHOTO_COLLECT_MAX_FOLDERS) {
        report.notes.push(`Папок двигателей больше ${ENGINE_PHOTO_COLLECT_MAX_FOLDERS} — остальные в этом проходе не смотрели`);
        break;
      }
      report.engineFolders += 1;

      const folderPath = folder.relativePath ? join(source.path, folder.relativePath) : source.path;
      const photos = indexFiles
        .filter((file) => file.isImage)
        .filter((file) => ownerFolderOf(file, engineFolders) === folder)
        .slice(0, ENGINE_PHOTO_COLLECT_MAX_PHOTOS_PER_FOLDER);

      const skip = (reason: EnginePhotoCollectSkip['reason'], detail: string, candidates: EnginePhotoEngineCandidate[] = [], advice: EnginePhotoCollectAdvice | null = null) => {
        report.skipped.push({ folderPath, folderName: folder.name, reason, detail, candidates, advice });
      };

      // В папке видно чужой номер (в подпапках) — это «несколько двигателей».
      // Проверка идёт ДО проверки фотографий: если внутри папки лежит другое
      // изделие, «нет фотографий» — не главная причина, главная — «здесь несколько
      // двигателей».
      const children = childFoldersOf(indexFolders, folder.relativePath).map((child) => child.name);
      const foreign = folderForeignEngineNumbers({ folderName: folder.name, childFolderNames: children });
      if (foreign.length > 0) {
        skip('multiple_engines', `в папке видны номера: ${foreign.join(', ')}`);
        report.photosSkipped += photos.length;
        continue;
      }

      if (photos.length === 0) {
        skip('not_engine_photo', 'в папке нет ни одной фотографии');
        continue;
      }

      // Двигатель — по подсказкам на хвост номера (тот же путь, что у оператора).
      const tokens = enginePhotoNumberTokens(folder.name);
      const suggestions = new Map<string, { id: string; engineNumber: string }>();
      for (const token of tokens) {
        const found = await options.ports.suggestEngines(token).catch(() => ({ suggestions: [] }));
        for (const item of found.suggestions ?? []) {
          const id = String(item?.id ?? '').trim();
          if (!id) continue;
          if (!suggestions.has(id)) suggestions.set(id, { id, engineNumber: String(item?.engineNumber ?? '').trim() });
        }
      }
      const resolved = resolveEnginePhotoCandidates({
        folderName: folder.name,
        suggestions: [...suggestions.values()],
      });

      let targetEngineId: string | null = null;
      let targetEngineNumber = '';
      let advice: EnginePhotoCollectAdvice | null = null;

      if (resolved.status === 'unique') {
        const only = resolved.candidates[0]!;
        targetEngineId = only.engineId;
        targetEngineNumber = only.engineNumber;
      } else {
        // Спорно: спрашиваем нейросеть. Её ответ — совет, а не приговор:
        // не ответила — решает человек.
        report.aiConsulted += 1;
        const request: EnginePhotoAiRequest = {
          folderName: folder.name,
          numberTail: enginePhotoNumberTail(folder.name),
          reason: resolved.status === 'ambiguous' ? 'multiple_engines' : 'engine_not_found',
          photoCount: photos.length,
          fileNames: photos.slice(0, 20).map((photo) => photo.name),
          candidates: resolved.candidates,
          duplicateNote: null,
        };
        advice = await options.ports.askAi(request).catch(() => null);
        if (advice?.disposition === 'engine_card' && advice.targetEngineId) {
          const chosenId = advice.targetEngineId;
          targetEngineId = chosenId;
          targetEngineNumber =
            resolved.candidates.find((item) => item.engineId === chosenId)?.engineNumber ?? '';
        } else if (advice?.disposition === 'archive') {
          // Архив: файлы копируются в хранилище программы, но в карточку не идут.
          const gate = await pauseWhileOperatorWorks(options, report, `архив папки «${folder.name}»`);
          if (gate === 'stop') {
            halted = true;
            break;
          }
          const archived = await uploadFolderPhotos(options, photos, source.path, {
            ownerType: 'engine-photo-archive',
            ownerId: folderPath,
            category: 'attachments',
          });
          uploads += archived.uploaded + archived.failed;
          report.photosArchived += archived.uploaded;
          report.photosSkipped += archived.failed;
          report.advised.push({
            folderPath,
            folderName: folder.name,
            reason: request.reason,
            detail: `нейросеть предложила архив: ${advice.reason}`,
            candidates: resolved.candidates,
            advice,
            targetEngineId: null,
            photosAdded: 0,
          });
          continue;
        } else {
          // Причина пропуска — ФАКТИЧЕСКАЯ (номер подходит нескольким / движок не
          // найден), а не «нейросеть не ответила»: список «пропущено — с какой
          // причиной» должен называть беду. Ответ нейросети виден отдельно.
          // Ответила нейросеть, но сказала «на разбор» — это её решение, и
          // причина тогда именно такая.
          const reason: EnginePhotoCollectSkip['reason'] = advice
            ? 'ai_undecided'
            : resolved.status === 'ambiguous'
              ? 'multiple_engines'
              : 'engine_not_found';
          skip(
            reason,
            advice ? `нейросеть: ${advice.reason}` : 'нейросеть не ответила — решает человек',
            resolved.candidates,
            advice,
          );
          report.photosSkipped += photos.length;
          continue;
        }
      }

      // Кладём в карточку: чего не хватает — копируем в хранилище программы.
      const bucket = buckets.get(targetEngineId) ?? {
        engineNumber: targetEngineNumber,
        existing: await options.ports.readAttachments(targetEngineId).catch(() => [] as FileRef[]),
        added: [] as FileRef[],
      };
      buckets.set(targetEngineId, bucket);

      const known: FileRef[] = [...bucket.existing, ...bucket.added];
      let addedHere = 0;
      let duplicates = 0;
      for (const photo of photos) {
        if (uploads >= ENGINE_PHOTO_COLLECT_MAX_UPLOADS_PER_RUN) {
          report.notes.push(`Загрузок больше ${ENGINE_PHOTO_COLLECT_MAX_UPLOADS_PER_RUN} за проход — остальные ждут следующего`);
          break;
        }
        if (attachmentAlreadyInCard(known, { name: photo.name, size: photo.size })) {
          duplicates += 1;
          continue;
        }
        // Оператор в программе работает — закачка встаёт МЕЖДУ файлами: уже
        // начатая передача доживает до конца, недозагруженных фото не остаётся.
        const gate = await pauseWhileOperatorWorks(options, report, `файл «${photo.name}»`);
        if (gate === 'stop') {
          halted = true;
          break;
        }
        const uploaded = await uploadFolderPhotos(
          options,
          [photo],
          source.path,
          { ownerType: 'engine', ownerId: targetEngineId, category: 'attachments' },
        );
        uploads += 1;
        if (uploaded.uploaded > 0 && uploaded.files[0]) {
          bucket.added.push(uploaded.files[0]);
          known.push(uploaded.files[0]);
          addedHere += 1;
          continue;
        }
        report.photosSkipped += 1;
        skip(
          'upload_failed',
          `файл «${photo.name}» не загрузился: ${uploaded.error ?? 'причина неизвестна'}`,
          resolved.candidates,
        );
      }
      report.photosAdded += addedHere;
      report.photosSkipped += duplicates;
      if (duplicates > 0) {
        skip('duplicate', `уже в карточке: ${duplicates} фото`, resolved.candidates);
      }
      // Находку, которую решили по совету нейросети, тоже видно: спросили — и
      // какое решение принято.
      if (advice) {
        report.advised.push({
          folderPath,
          folderName: folder.name,
          reason: resolved.status === 'ambiguous' ? 'multiple_engines' : 'engine_not_found',
          detail: `нейросеть: ${advice.reason}`,
          candidates: resolved.candidates,
          advice,
          targetEngineId,
          photosAdded: addedHere,
        });
      }
    }
  }

  // Запись в карточки — по одной на двигателя, и только когда есть что дописать.
  for (const [engineId, bucket] of buckets) {
    const merged = mergeEnginePhotoAttachments(bucket.existing, bucket.added);
    if (merged.length === bucket.existing.length) continue;
    try {
      await options.ports.writeAttachments(engineId, merged);
      report.enginesTouched += 1;
    } catch (e) {
      report.notes.push(`Карточка ${bucket.engineNumber || engineId}: вложения не записаны — ${String(e)}`);
    }
  }

  report.finishedAt = now();
  options.log(
    `engine-photo-collect: папок ${report.sourcesScanned}, фото добавлено ${report.photosAdded}, ` +
      `пропущено ${report.skipped.length}, нейросеть спрошена ${report.aiConsulted} раз` +
      (report.pauses.length > 0 ? `, пауз из-за оператора ${report.pauses.length}` : ''),
  );
  return report;
}

/** Загрузить фотографии папки в хранилище программы. */
async function uploadFolderPhotos(
  options: EnginePhotoCollectOptions,
  photos: readonly IndexFile[],
  sourcePath: string,
  scope: { ownerType: string; ownerId: string; category: string },
): Promise<{ uploaded: number; failed: number; files: FileRef[]; error: string | null }> {
  const files: FileRef[] = [];
  let failed = 0;
  let error: string | null = null;
  for (const photo of photos) {
    const path = join(sourcePath, photo.relativePath);
    const result = await options.ports.uploadFile({ path, fileName: photo.name, scope }).catch((e) => ({
      ok: false as const,
      error: String(e),
    }));
    if (result.ok) {
      files.push(result.file);
      continue;
    }
    failed += 1;
    error = result.error;
  }
  return { uploaded: files.length, failed, files, error };
}

/** Имя каталога машинно-локального хранилища отчётов сбора. */
export const ENGINE_PHOTO_COLLECT_DIR_NAME = 'engine-photo-collect';

/**
 * Сохранить отчёт рядом с программой.
 *
 * Отчёт лежит машинно-локально (профиль роумится, а находки — про машину
 * оператора) и в журнале: «что собрано, что пропущено и почему» должно быть
 * видно и через год.
 */
export async function saveEnginePhotoCollectReport(
  storageDir: string,
  report: EnginePhotoCollectReport,
): Promise<void> {
  try {
    await mkdir(storageDir, { recursive: true });
    await writeFile(join(storageDir, 'last-report.json'), JSON.stringify(report), 'utf8');
    await writeFile(
      join(storageDir, `report-${report.startedAt}.json`),
      JSON.stringify(report),
      'utf8',
    );
    // История не растёт бесконечно: старые отчёты убираем.
    const files = await readdir(storageDir).catch(() => [] as string[]);
    const reports = files.filter((name) => /^report-\d+\.json$/.test(name)).sort();
    for (const name of reports.slice(0, Math.max(0, reports.length - ENGINE_PHOTO_COLLECT_REPORT_HISTORY))) {
      await rm(join(storageDir, name), { force: true }).catch(() => undefined);
    }
  } catch {
    // Отчёт — не дело жизни и смерти: его не удалось сохранить — пишем в журнал.
  }
}

/** Прочитать сохранённые отчёты (новые сверху). */
export async function readEnginePhotoCollectReports(
  storageDir: string,
  limit = ENGINE_PHOTO_COLLECT_REPORT_HISTORY,
): Promise<EnginePhotoCollectReport[]> {
  try {
    const files = await readdir(storageDir);
    const names = files.filter((name) => /^report-\d+\.json$/.test(name)).sort().reverse().slice(0, limit);
    const out: EnginePhotoCollectReport[] = [];
    for (const name of names) {
      const raw = await readFile(join(storageDir, name), 'utf8').catch(() => '');
      if (!raw) continue;
      try {
        out.push(JSON.parse(raw) as EnginePhotoCollectReport);
      } catch {
        // битый отчёт — пропускаем
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Потолки прохода — наружу, чтобы их можно было проверить тестом. */
export const ENGINE_PHOTO_COLLECT_LIMITS = {
  folders: ENGINE_PHOTO_COLLECT_MAX_FOLDERS,
  photosPerFolder: ENGINE_PHOTO_COLLECT_MAX_PHOTOS_PER_FOLDER,
  uploadsPerRun: ENGINE_PHOTO_COLLECT_MAX_UPLOADS_PER_RUN,
  scannedFolders: MAX_SCANNED_FOLDERS,
} as const;
