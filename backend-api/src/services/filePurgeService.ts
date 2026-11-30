// Физическая уборка файла: байты из хранилища и копии с бокса (промт КАРМАНА #287).
//
// ПРОБЛЕМА, КОТОРУЮ ЭТО ЗАКРЫВАЕТ. Строка файла удалялась, а байты оставались:
// «удалить окончательно» (`purgeDeletedObject`) и авто-уборка трёхдневного окна
// сносили только строку БД — объект на Яндекс.Диске и превью на боксе оставались
// навсегда. Итог: «файл удалён», а места он занимает — нет; на диске копился мусор,
// которого никто не видел.
//
// ПРАВИЛО ЧЕСТНОСТИ. Физическая уборка — best-effort, но НЕ молчаливая: что не
// снялось — попадает в журнал с причиной. Строка при этом уже помечена удалённой
// (восстановление возможно), но её физические копии могут остаться — и это должно
// быть видно, а не считаться «убрано по умолчанию».

import { unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { logInfo, logWarn } from '../utils/logger.js';
import { uploadsDir } from './fileCache.js';
import { deletePath } from './yandexDisk.js';

/** Что нужно снять с файла: места, где лежат его байты. */
export type FileCopiesTarget = {
  id: string;
  storageKind: string | null;
  localRelPath: string | null;
  yandexDiskPath: string | null;
  previewLocalRelPath: string | null;
};

export type FilePurgeOutcome = {
  fileId: string;
  /** Что снято (превью / копия на боксе / объект на Яндекс.Диске). */
  removed: string[];
  /** Что не снялось — с причиной. */
  failed: Array<{ what: string; reason: string }>;
};

async function unlinkQuiet(what: string, path: string, out: FilePurgeOutcome): Promise<void> {
  try {
    await unlink(path);
    out.removed.push(what);
  } catch (e) {
    const reason = String(e);
    // Нет файла — это не беда: снимать было нечего.
    if ((e as { code?: string })?.code === 'ENOENT') {
      out.removed.push(what);
      return;
    }
    out.failed.push({ what, reason });
  }
}

/**
 * Снять физические копии файла: превью на боксе, копию на боксе и объект на
 * Яндекс.Диске.
 *
 * Копия на боксе есть и у `local` (единственная), и у `yandex` (кэш) — снимаем
 * обе. У `yandex` снимается ещё и объект на диске.
 */
export async function purgeFileCopies(target: FileCopiesTarget): Promise<FilePurgeOutcome> {
  const out: FilePurgeOutcome = { fileId: String(target.id ?? ''), removed: [], failed: [] };

  const previewRel = String(target.previewLocalRelPath ?? '').trim();
  if (previewRel) await unlinkQuiet('превью', join(uploadsDir(), previewRel), out);

  const localRel = String(target.localRelPath ?? '').trim();
  if (localRel) await unlinkQuiet('копия на боксе', join(uploadsDir(), localRel), out);

  if (String(target.storageKind ?? '') === 'yandex') {
    const diskPath = String(target.yandexDiskPath ?? '').trim();
    if (diskPath) {
      try {
        await deletePath(diskPath);
        out.removed.push('объект на Яндекс.Диске');
      } catch (e) {
        out.failed.push({ what: 'объект на Яндекс.Диске', reason: String(e) });
      }
    }
  }

  if (out.failed.length) {
    logWarn('file purge: копии сняты не все', { fileId: out.fileId, failed: out.failed });
  } else if (out.removed.length) {
    logInfo('file purge: копии сняты', { fileId: out.fileId, removed: out.removed });
  }
  return out;
}
