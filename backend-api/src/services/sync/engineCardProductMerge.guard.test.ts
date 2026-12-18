import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * КАРТОЧКА ПРОДУКЦИИ — merge в push (заказ владельца 17.12.2026, шаг Э2.4б).
 *
 * Семантика полей карточки продукции в merge разная, и разная не случайно:
 *
 *  · `product_type`, `work_kind` — закрытые списки (CHECK на сервере: только
 *    'engine'/'product'/'part' и 'repair'/'manufacturing'). Пустая строка ⇒
 *    «не задано»: нормализация `t()` сворачивает её в null, а COALESCE не даёт
 *    затереть серверное значение. Снять эти поля с клиента нельзя — снимает
 *    серверная дверь карточки.
 *
 *  · `product_name` — обычный текст без CHECK, и здесь нужен ЯВНЫЙ признак
 *    снятия: пустая строка. Иначе оператор не смог бы убрать имя изделия
 *    (null по COALESCE не затирает), а правка молча возвращалась бы.
 *    Признак тот же, что у ручного вида двигателя (`engine_kind`): '' — «снято
 *    оператором», null — «не было» (либо строка пришла без поля от клиента
 *    старой версии — такой null затирать не должен).
 *
 * Почему исходником, а не поведением. Merge карточки живёт внутри
 * `applyPushBatch` — функции на тысячи строк с транзакцией и подписями; её
 * поведение проверяется только настоящим push'ем против живой базы, а здесь
 * нужен СМЫСЛ правила: какое значение что значит и что чем затирается. Истина
 * очищается на двух местах (нормализация строки и SET в merge), и они обязаны
 * говорить одно и то же — расхождение здесь тихо ломает снятие имени.
 */
const APPLY = readFileSync(new URL('./applyPushBatch.ts', import.meta.url), 'utf8');
const DOOR = readFileSync(new URL('../engineStrictService.ts', import.meta.url), 'utf8');
const DTO = readFileSync(new URL('../../../../shared/src/sync/dto.ts', import.meta.url), 'utf8');

/** Нормализация значения строки карточки перед записью. */
function normalization(source: string, field: string): string {
  // В строке карточки поле названо по-серверному (product_name), а колонка —
  // по-клиентски (productName); ищем нормализатор по ИМЕНИ ПОЛЯ СТРОКИ.
  const re = new RegExp(`\\w+:\\s*(t|kindT)\\(r\\.${field}\\)`);
  const m = source.match(re);
  expect(m, `в applyPushBatch нет нормализации поля ${field}`).toBeTruthy();
  return m![1]!;
}

describe('merge карточки продукции: что чем затирается', () => {
  it('имя изделия: пустая строка доезжит как «снято» (нормализация её не теряет)', () => {
    // `t()` сворачивает '' в null ⇒ COALESCE не затирает имя ⇒ снять имя с
    // клиента нельзя. Для снятия нужна `kindT()` — она '' сохраняет.
    expect(normalization(APPLY, 'product_name')).toBe('kindT');
  });

  it('имя изделия: merge затирает его пустой строкой, а неприсланное — нет', () => {
    expect(APPLY).toContain('productName: sql`COALESCE(excluded.product_name, ${erpEngineCards.productName})`');
  });

  it('вид экземпляра и вид работ: закрытый список, пустая строка — «не задано»', () => {
    expect(normalization(APPLY, 'product_type')).toBe('t');
    expect(normalization(APPLY, 'work_kind')).toBe('t');
    expect(APPLY).toContain('productType: sql`COALESCE(excluded.product_type, ${erpEngineCards.productType})`');
    expect(APPLY).toContain('workKind: sql`COALESCE(excluded.work_kind, ${erpEngineCards.workKind})`');
  });

  it('серверная дверь трактует пустое имя так же, как merge', () => {
    // Дверь — второй писатель тех же колонок. Если она сворачивает '' в null,
    // а merge сохраняет '', то «снято» значит два разных ⇒ правка карточки
    // разъезжается между путями.
    expect(DOOR).toContain('productName: patch.product_name ?? null');
    expect(DOOR).not.toContain('productName: textOrNullDb(patch.product_name)');
  });

  it('контракт синка принимает пустое имя (обычный текст, не перечисление)', () => {
    expect(DTO).toContain('product_name: z.string().nullable().optional()');
    // Вид экземпляра и вид работ — перечисления из домена: пустая строка там
    // недопустима, и это зафиксировано самим DTO.
    expect(DTO).toContain('product_type: z.enum(PRODUCT_CARD_TYPES).nullable().optional()');
    expect(DTO).toContain('work_kind: z.enum(PRODUCT_WORK_KINDS).nullable().optional()');
  });
});
