import type { FileRef } from './fileStorage.js';

/**
 * Фото и документы производственной программы — домен.
 *
 * Файлы лежат в файловом хранилище (байты), а ПЕРЕЧЕНЬ ссылок на них — в самой
 * программе: колонка `erp_production_programs.attachments` (JSON-текст, как
 * `signature_slots` рядом). Правило одно и на всех сторонах: сервер и клиент
 * читают и пишут список через эти функции, иначе программа начнёт хранить
 * два разных формата одного и того же.
 *
 * Заказ владельца 04.12.2026: к производственной программе прикрепляются
 * отсканированные и подписанные её же бумажные экземпляры.
 */

/** Ссылка на файл в перечне: то, что мы храним и показываем. */
export type ProductionProgramAttachment = FileRef;

function isFileRefLike(value: unknown): value is FileRef {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && v.id.length > 0 && typeof v.name === 'string';
}

/**
 * Привести ссылку к полной форме `FileRef`.
 *
 * Перечень приезжает из зеркала и может быть записан не полным (старый клиент,
 * ручная правка). Файл из-за недостающих полей терять нельзя — файл существует,
 * а `mime`/`sha256`/`createdAt` — диагностические поля: неизвестное значение
 * честнее пустого, чем молчаливая потеря файла у оператора.
 */
function normalizeFileRef(value: FileRef): FileRef {
  return {
    ...value,
    mime: value.mime ?? null,
    sha256: typeof value.sha256 === 'string' ? value.sha256 : '',
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
  };
}

/**
 * Перечень из JSON-строки колонки.
 *
 * Мусор в строке — не повод падать: колонка приходит из зеркала, и битая
 * строка у одного компьютера не должна ронять программу у всех. Плохое
 * значение молча отбрасывается (файл просто не покажется).
 */
export function parseProductionProgramAttachments(json: string | null | undefined): FileRef[] {
  const raw = String(json ?? '').trim();
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isFileRefLike).map(normalizeFileRef);
}

/** Перечень в строку для хранения. Пустой перечень — `null`, а не `[]`. */
export function serializeProductionProgramAttachments(files: readonly FileRef[] | null | undefined): string | null {
  const list = (files ?? []).filter(isFileRefLike).map(normalizeFileRef);
  if (list.length === 0) return null;
  return JSON.stringify(list);
}

/**
 * Слияние перечня на сервере: что добавили + что сняли.
 *
 * Почему не «замена целиком»: перечень приезжает из реплики, а она отстаёт
 * на минуту. Машина А прикладывает файл, машина Б (с устаревшей репликой)
 * прикладывает свой — и замена целиком затирает чужой файл. Тот же класс,
 * что «подписи то появляются, то исчезают» (см. `productionProgramService.ts`).
 *
 * Правило: добавление — союз по `id` (уже приложенный файл не двоится),
 * снятие — явное по `id`.
 */
export function mergeProductionProgramAttachments(
  current: readonly FileRef[] | null | undefined,
  add: readonly FileRef[] | null | undefined,
  removeIds: readonly string[] | null | undefined,
): FileRef[] {
  const removed = new Set((removeIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean));
  const merged: FileRef[] = [];
  const seen = new Set<string>();
  for (const file of current ?? []) {
    if (!isFileRefLike(file)) continue;
    if (removed.has(file.id)) continue;
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    merged.push(normalizeFileRef(file));
  }
  for (const file of add ?? []) {
    if (!isFileRefLike(file)) continue;
    if (removed.has(file.id)) continue;
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    merged.push(normalizeFileRef(file));
  }
  return merged;
}

/**
 * Разница «было → стало» — что клиент отправляет серверу.
 *
 * Клиент знает только свой перечень; сервер знает полный. Поэтому клиент
 * шлёт ДЕЛЬТУ (что добавил, что снял), а не весь список: так чужой файл,
 * добавленный на другой машине, не затирается.
 */
export function diffProductionProgramAttachments(
  known: readonly FileRef[] | null | undefined,
  next: readonly FileRef[] | null | undefined,
): { added: FileRef[]; removedIds: string[] } {
  const knownIds = new Set((known ?? []).filter(isFileRefLike).map((f) => f.id));
  const nextIds = new Set((next ?? []).filter(isFileRefLike).map((f) => f.id));
  const added = (next ?? []).filter((f): f is FileRef => isFileRefLike(f) && !knownIds.has(f.id));
  const removedIds = [...knownIds].filter((id) => !nextIds.has(id));
  return { added, removedIds };
}
