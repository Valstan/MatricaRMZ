import { SyncTableName, SyncTableRegistry, syncRowSchemaByTable } from '@matricarmz/shared';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  toProductionProgramInput,
  toProductionProgramLineInput,
} from '../services/sync/productionProgramSyncPublisherService.js';
import { describeError } from '../utils/logger.js';

// План ПП ведёт серверная дверь обычными insert/update, мимо пути записи
// синхронизации. Строка без номера журнала не доедет инкрементальным pull'ом
// НИКОГДА. Публикатор закрывает разрыв — и его входные строки обязаны проходить
// схему контракта.
const UID = '11111111-1111-4111-8111-111111111111';
const BASE = { id: UID, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_001_000, deletedAt: null, syncStatus: 'pending', lastServerSeq: null };

describe('публикация зеркала производственной программы', () => {
  const program = {
    ...BASE,
    periodStart: 1_762_000_000_000,
    periodEnd: 1_762_700_000_000,
    shop: 'Цех № 1',
    // Связь с цехом по id справочника (владелец 24.11.2026). null — программа
    // заведена до появления связи.
    workshopId: null as string | null,
    title: 'ПП Цех 1 с 01.11 по 15.11.2026',
    status: 'draft',
    signatureSlots: null,
    // Ссылка на шаблон подписей (промт КАРМАНА #120): null — шаблон не
    // применялся. Поле есть в строке программы, иначе зеркало отдало бы на
    // одну колонку меньше, чем ждёт реестр.
    signatureTemplateId: null as string | null,
    // Фото и документы программы: перечень файлов (JSON-текст). null — файлов
    // нет. Поле есть в строке программы, иначе зеркало отдало бы на одну
    // колонку меньше, чем ждёт реестр (а вкладка «Фото и документы» на чужом
    // компьютере была бы пустой).
    attachments: null as string | null,
  };
  const line = {
    ...BASE,
    programId: UID,
    orderNo: 1,
    contractId: UID,
    groupLabel: 'ООО «Заказчик» № 125/2026',
    contractKind: 'military',
    engineId: UID,
    engineMark: 'Д-245',
    engineNumber: '001',
    // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. null — строка
    // про двигателя, как у всех строк, заведённых до миграции 0143.
    nomenclatureId: null as string | null,
    nomenclatureName: '',
    productId: null as string | null,
    productName: '',
    productNumber: '',
    state: 'restoration',
    shippingPlanAt: null,
    factors: '',
    note: '',
    operatorNote: null,
    carriedFrom: '',
  };

  it('erp_production_programs: строка публикации проходит схему контракта', () => {
    const input = toProductionProgramInput({ ...program });
    const parsed = syncRowSchemaByTable[SyncTableName.ErpProductionPrograms].safeParse(input.row);
    expect(parsed.success, parsed.success ? '' : JSON.stringify((parsed as { error: { issues: unknown } }).error.issues)).toBe(true);
  });

  it('erp_production_program_rows: строка публикации проходит схему контракта', () => {
    const input = toProductionProgramLineInput({ ...line });
    const parsed = syncRowSchemaByTable[SyncTableName.ErpProductionProgramRows].safeParse(input.row);
    expect(parsed.success, parsed.success ? '' : JSON.stringify((parsed as { error: { issues: unknown } }).error.issues)).toBe(true);
  });

  it('живая строка — upsert, снятая — delete', () => {
    expect(toProductionProgramInput({ ...program }).type).toBe('upsert');
    expect(toProductionProgramInput({ ...program, deletedAt: 1_700_000_002_000 }).type).toBe('delete');
    expect(toProductionProgramLineInput({ ...line }).type).toBe('upsert');
    expect(toProductionProgramLineInput({ ...line, deletedAt: 1_700_000_002_000 }).type).toBe('delete');
  });

  it('отметка оператора едет в зеркало вместе со строкой', () => {
    // Отметка нужна на других компьютерах: она и есть «обмен данными между
    // операторами». Без неё зеркало привезло бы строку без отметки.
    expect(toProductionProgramLineInput({ ...line, operatorNote: 'attention' }).row.operator_note).toBe(
      'attention',
    );
    expect(toProductionProgramLineInput({ ...line }).row.operator_note).toBeNull();
  });

  it('связь с цехом едет в зеркало — по ней ищут и фильтруют программы по цехам', () => {
    const workshopId = '22222222-2222-4222-8222-222222222222';
    expect(toProductionProgramInput({ ...program, workshopId }).row.workshop_id).toBe(workshopId);
    expect(toProductionProgramInput({ ...program }).row.workshop_id).toBeNull();
  });

  it('позиция номенклатуры едет в зеркало вместе со строкой', () => {
    // Деталь в плане (промт КАРМАНА #876, п.13) — такая же строка, только вместо
    // двигателя у неё позиция номенклатуры. Без этих полей в зеркале деталь была
    // бы пустой строкой, а на листе печаталась бы как ни в чём не побывавшая.
    const detailId = '33333333-3333-4333-8333-333333333333';
    const row = toProductionProgramLineInput({
      ...line,
      engineId: null,
      engineMark: '',
      engineNumber: '',
      nomenclatureId: detailId,
      nomenclatureName: 'Фильтр масляный 3301-15-30',
    }).row;
    expect(row.nomenclature_id).toBe(detailId);
    expect(row.nomenclature_name).toBe('Фильтр масляный 3301-15-30');
    // У строки-двигателя позиции нет — и в зеркале её тоже нет.
    expect(toProductionProgramLineInput({ ...line }).row.nomenclature_id).toBeNull();
  });

  it('перечень файлов программы едет в зеркало — иначе чужая машина увидит пустую вкладку', () => {
    // Файлы программы (заказ владельца 04.12.2026): открытая программа
    // читается клиентом ИЗ РЕПЛИКИ, поэтому перечень обязан ехать в зеркало.
    const json = JSON.stringify([{ id: 'file-a', name: 'ПП скан.pdf', size: 10 }]);
    expect(toProductionProgramInput({ ...program, attachments: json }).row.attachments).toBe(json);
    expect(toProductionProgramInput({ ...program }).row.attachments).toBeNull();
  });

  it('карта полей синка знает про перечень файлов (иначе колонка молча теряется)', () => {
    // Класс M265: колонка в Postgres есть, в карте полей — нет, и клиент её не
    // видит; ни один тест не краснеет.
    const row = SyncTableRegistry.toSyncRow(SyncTableName.ErpProductionPrograms, {
      ...program,
      attachments: JSON.stringify([]),
    });
    expect(Object.keys(row)).toContain('attachments');
  });

  it('поля в snake_case ровно как ждёт реестр (кроме ledger-owned)', () => {
    const ledgerOwned = new Set(['last_server_seq', 'sync_status']);
    for (const [table, input, row] of [
      [SyncTableName.ErpProductionPrograms, toProductionProgramInput({ ...program }), program] as const,
      [SyncTableName.ErpProductionProgramRows, toProductionProgramLineInput({ ...line }), line] as const,
    ]) {
      const fromRegistry = SyncTableRegistry.toSyncRow(table, { ...row });
      const expected = Object.keys(fromRegistry).filter((key) => !ledgerOwned.has(key));
      expect(Object.keys(input.row).sort()).toEqual(expected.sort());
    }
  });
});

/**
 * Причина отказа публикатора должна доходить до ленты владельца.
 *
 * Инцидент 03.12.2026 (промт КАРМАНА #1090): публикатор писал
 * `{ error: String(e) }` — у ошибки запроса к базе верхний текст всегда
 * «Failed query: select …», а настоящая причина (`column "nomenclature_id"
 * does not exist`, SQLSTATE 42703) лежит в `cause`. В ленте владельца событие
 * приходило без причины — разбирать пришлось по журналу сервера.
 *
 * Тот же урок уже применён к остальным публикаторам (промт КАРМАНА #915):
 * причина кладётся через `describeError`.
 */
describe('публикатор зеркала ПП — причина отказа не теряется', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../services/sync/productionProgramSyncPublisherService.ts', import.meta.url)),
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('отказ пишется через describeError, а не через String(e)', () => {
    const catchBlock = source.slice(source.indexOf('catch (e)'));
    expect(catchBlock).toContain('describeError(e)');
    expect(catchBlock).not.toContain('{ error: String(e) }');
  });

  it('описатель причины действительно сохраняет cause и код SQLSTATE', () => {
    const cause = Object.assign(new Error('column "nomenclature_id" does not exist'), { code: '42703' });
    const described = describeError(new Error('Failed query: select 1', { cause }));
    expect(described.cause).toContain('nomenclature_id');
    expect(described.code).toBe('42703');
  });
});
