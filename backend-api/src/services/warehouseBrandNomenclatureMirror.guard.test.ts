import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * ЗЕРКАЛО МАРКИ ДВИГАТЕЛЯ в номенклатуре (нитка «карточка продукции», шаг Э3.1).
 *
 * Зеркало марки — позиция номенклатуры, которой карточка экземпляра ссылается
 * (`nomenclature_id`). Правил тут три, и все три — про то, чтобы не появился
 * дубль и не пропала марка:
 *
 *  1. **Одна марка — одна позиция.** Идемпотентность по ОБЕИМ конвенциям:
 *     `id` позиции равен id марки ИЛИ `directory_ref_id` равен id марки.
 *     Уникального индекса на `directory_ref_id` нет ⇒ без явной проверки
 *     второй дубль прошёл бы (владелец дубли в номенклатуре прямо запретил).
 *  2. **Посторонняя позиция не выдаёт себя за зеркало.** Совпадение по id
 *     само по себе ничего не значит: строка с другим `directory_kind` — это
 *     другая позиция, и её нельзя молча считать зеркалом марки.
 *  3. **Снятое зеркало не воскресает.** Снятая строка занимает id ⇒ бэкофилл
 *     отдаёт такую марку отдельным списком, а не переписывает её.
 *
 * Почему исходником, а не поведением. Зеркало пишется через подписанный путь
 * (`upsertWarehouseNomenclature`): там сверка типа позиции с шаблоном, группа,
 * единица и журнал — поведение проверяется только настоящей записью в базу.
 * А вот СМЫСЛ правил (что считается зеркалом, что затирается, какой тип у
 * позиции) — это контракт, и он читается из исходника.
 */
const SERVICE = readFileSync(new URL('./warehouseService.ts', import.meta.url), 'utf8');
const SCRIPT = readFileSync(new URL('../scripts/backfillEngineBrandNomenclature.ts', import.meta.url), 'utf8');

/** Тело функции по имени. */
function bodyOf(fn: string): string {
  const start = SERVICE.indexOf(fn);
  expect(start, `в warehouseService нет ${fn}`).toBeGreaterThan(-1);
  return SERVICE.slice(start, SERVICE.indexOf('\n}', start));
}

describe('зеркало марки двигателя в номенклатуре', () => {
  it('идемпотентно по обеим конвенциям: id зеркала и directory_ref_id', () => {
    const body = bodyOf('export async function ensureEngineBrandNomenclatureMirror');
    expect(body).toContain('eq(erpNomenclature.id, brandId as any)');
    expect(body).toContain('eq(erpNomenclature.directoryRefId, brandId as any)');
  });

  it('зеркалом считается только строка с источником engine_brand', () => {
    const body = bodyOf('export async function ensureEngineBrandNomenclatureMirror');
    // Посторонняя позиция с совпавшим id — не зеркало: отдельный отказ, а не
    // молчаливое «зеркало есть».
    expect(body).toContain("String(row.directoryKind ?? '') === 'engine_brand'");
    expect(body).toContain('id занят посторонней позицией номенклатуры');
  });

  it('снятое зеркало не воскресает', () => {
    const body = bodyOf('export async function ensureEngineBrandNomenclatureMirror');
    // Снятая строка занимает id ⇒ отказ с разбором вручную, а не перезапись.
    expect(body).toContain('if (mirror.deletedAt != null)');
    expect(body).toContain('зеркало марки снято');
    // Бэкофилл такие марки отдаёт отдельным списком (не молча переписывает).
    const backfill = bodyOf('export async function backfillMissingEngineBrandNomenclature');
    expect(backfill).toContain('withDeletedMirror');
  });

  it('позиция марки: тип engine_brand, категория engine, без артикула', () => {
    const body = bodyOf('export async function ensureEngineBrandNomenclatureMirror');
    expect(body).toContain("itemType: 'engine_brand'");
    expect(body).toContain("category: 'engine'");
    expect(body).toContain("directoryKind: 'engine_brand'");
    expect(body).toContain("directoryRefId: brandId");
    // Артикула у марки нет ⇒ пустой код (частичный unique допускает пусто).
    expect(body).toContain("code: ''");
  });

  it('спека зеркала несёт признак источника и шаблон номенклатуры', () => {
    const body = bodyOf('export async function ensureEngineBrandNomenclatureMirror');
    expect(body).toContain('source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_ENGINE_BRAND');
    expect(body).toContain('brandId,');
    // Шаблон `default_engine_brand` — тот же, что у клиентского пути: с ним
    // сервер сверяет тип позиции и источник.
    expect(body).toContain("'default_engine_brand'");
    expect(body).toContain('templateId');
  });

  it('бэкофилл без --apply ничего не пишет', () => {
    expect(SCRIPT).toContain('const apply = hasFlag(\'--apply\');');
    expect(SCRIPT).toContain('Dry-run. Re-run with --apply');
    // Снятые и «занятые чужим» марки — отдельные списки, а не молчаливая запись.
    expect(SCRIPT).toContain('withDeletedMirror');
    expect(SCRIPT).toContain('withForeignPosition');
  });

  it('одна карточка-источник — одна позиция: повторное создание обновляет найденную', () => {
    // Уникального индекса на `directory_ref_id` нет ⇒ без этой проверки второй
    // save марки (когда клиент ещё не увидел позицию в реплике) завёл бы ДУБЛЬ
    // позиции. Владелец дубли в номенклатуре прямо запретил.
    // Ищем по всему файлу: сигнатура функции многострочная, и срез «до первого
    // \n}» обрезал бы её по типам аргументов.
    expect(SERVICE).toContain('eq(erpNomenclature.directoryKind, sourceKind)');
    expect(SERVICE).toContain('eq(erpNomenclature.directoryRefId, sourceRefId as any)');
    expect(SERVICE).toContain('if (existing[0]?.id) id = String(existing[0].id);');
  });
});
