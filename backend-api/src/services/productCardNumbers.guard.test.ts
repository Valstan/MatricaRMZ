import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э5.1 — сервер выдаёт номер карточки ИЗДЕЛИЯ (решение владельца 17.12.2026 —
 * «нужен авто-выпуск», номер выдаёт сервер).
 *
 * Сторож держит три вещи, которые легко разъехались бы:
 *
 *  1) **«Ровно один номер у карточки».** Карточка изделия — та же карточка
 *     двигателя (вид различает `erp_engine_cards.product_type`), поэтому её можно
 *     спутать с двигателем: выдача РМЗ-номеров такую карточку ПРОПУСКАЕТ, а номер
 *     изделия выдаёт свой реестр. Если этот фильтр пропадёт, у изделия окажется два
 *     номера, а в списке «Продукция» покажется RMZ вместо номера изделия.
 *  2) **Номер не переиспользуется.** id строки реестра = id карточки (как у реестра
 *     номеров РМЗ) ⇒ повторная выдача — тот же upsert по тому же ключу, а не вторая
 *     строка с другим номером. Плюс частичный уникальный индекс на `product_id`.
 *  3) **Номер выдаёт последовательность**, а не MAX(seq)+1: nextval не транзакционен,
 *     и откат «сжигает» номер — так и просил владелец.
 */
const here = dirname(fileURLToPath(import.meta.url));

function read(rel: string): string {
  return readFileSync(join(here, rel), 'utf8').replace(/\r\n/g, '\n');
}

const SERVICE = read('productCardNumbersService.ts');
const ENGINE_SERVICE = read('engineNumbersService.ts');
const MIGRATION = read('../../drizzle/0150_product_card_numbers_seq.sql');
const SCHEMA = read('../database/schema.ts');
const WRITE = read('sync/syncWriteService.ts');
const PUSH = read('sync/applyPushBatch.ts');
const OWNERSHIP = read('../../../shared/src/domain/ledgerAuthz.ts');

describe('Э5.1: сервер выдаёт номер карточки изделия', () => {
  it('номер выдаёт последовательность product_card_seq, а не MAX(seq)+1', () => {
    expect(MIGRATION).toContain('CREATE SEQUENCE IF NOT EXISTS product_card_seq;');
    expect(SERVICE).toContain("nextval('product_card_seq')");
  });

  it('карточка изделия — это карточка двигателя с видом product/part', () => {
    // Вид экземпляра — по доменному правилу (`domain/productCard.ts`): product/part ⇒
    // изделие; пусто, null или явное 'engine' ⇒ двигатель. Наборы — ОБЩИЕ с
    // выдачей RMZ, а не литералы в двух местах: разошлись бы — у карточки изделия
    // оказалось бы два номера.
    expect(SERVICE).toContain('inArray(erpEngineCards.productType, [...PRODUCT_CARD_PRODUCT_TYPES])');
    expect(ENGINE_SERVICE).toContain('inArray(erpEngineCards.productType, [...ENGINE_CARD_PRODUCT_TYPES])');
    // Пустой вид экземпляра (null) — тоже двигатель: пропуск не должен его терять.
    expect(ENGINE_SERVICE).toContain('isNull(erpEngineCards.productType)');
  });

  it('номер у карточки один: id строки реестра = id карточки', () => {
    expect(SERVICE).toContain('row_id: c.id');
    expect(SERVICE).toContain('id: c.id');
    expect(SERVICE).toContain('product_id: c.id');
  });

  it('частичный уникальный индекс на product_id — «ровно один номер» держит база', () => {
    expect(MIGRATION).toContain('erp_product_card_numbers_product_id_uq');
    expect(MIGRATION).toContain('WHERE "deleted_at" IS NULL');
    expect(SCHEMA).toContain("productIdUq: uniqueIndex('erp_product_card_numbers_product_id_uq')");
  });

  it('сверка запускается и после push-батча с карточками', () => {
    expect(WRITE).toContain('kickProductCardNumberReconcile');
    expect(SERVICE).toContain('export async function kickProductCardNumberReconcile');
  });

  it('сверка запускается и после КЛИЕНТСКОГО push карточки', () => {
    // Карточка изделия приходит к серверу push'ом от клиента (цех с планшета, офлайн), а
    // пинок выдачи номера живёт в `writeSyncChanges` — в серверных записях. Без пинка в
    // клиентском push-пути номер изделия не выдавался: карточка оставалась без номера до
    // следующего серверного прихода (поймано смоуком 21.12.2026 на локальном стенде).
    expect(PUSH).toContain('kickProductCardNumberReconcile');
    // Пинок — ПОСЛЕ коммита транзакции: номер выдаётся по committed-данным, до коммита
    // сверка не увидит применённую карточку.
    expect(PUSH.indexOf('kickProductCardNumberReconcile')).toBeGreaterThan(
      PUSH.indexOf('const idRemaps'),
    );
  });

  it('выданный номер ДОЕЗЖАЕТ до таблицы — у реестра есть обработчик в apply-пути', () => {
    // Без обработчика строка оставалась в журнале и не доезжала до
    // `erp_product_card_numbers`: сверка отчитывалась «выдано 1», а таблица была пуста,
    // поэтому номер изделия не доезжал ни до клиента, ни до UI (поймано смоуком
    // 21.12.2026 на локальном стенде).
    expect(PUSH).toContain('grouped.get(SyncTableName.ErpProductCardNumbers)');
    expect(PUSH).toContain('.insert(erpProductCardNumbers)');
    expect(PUSH).toContain('updateSeqAndCollect(erpProductCardNumbers, SyncTableName.ErpProductCardNumbers');
  });

  it('номер выдаёт сервер: клиентская строка реестра не применяется', () => {
    // Реестр номеров изделий — server-owned: клиентский push отбивается табличным
    // backstop'ом в `ledgerAuthzGuard` ещё ДО журнала, а обработчик в apply-пути
    // применяет только доверенную серверную запись (сверка номера идёт с
    // `allowSyncConflicts: true`).
    expect(OWNERSHIP).toContain("[SyncTableName.ErpProductCardNumbers]: { owner: 'server'");
    expect(PUSH).toContain('const trustedServerWrite = isReplayClient || applyOpts.allowSyncConflicts === true;');
    expect(PUSH).toContain('reason: \'forbidden:server_managed_table\'');
  });
});
