import { and, asc, inArray, isNull } from 'drizzle-orm';
import { ipcMain } from 'electron';

import type { FileRef, ProductionProgramSignatureTemplate } from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, viewModeWriteError } from '../ipcContext.js';
import { erpProductionProgramRows, erpProductionPrograms } from '../../database/schema.js';
import { httpAuthed } from '../../services/httpClient.js';
import { httpFailureText } from '../../services/httpFailureText.js';

type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };
type Result<T> = Ok<T> | Err;

function toResult<T>(r: { ok: boolean; status: number; json?: unknown; text?: string }): Result<T> {
  if (r.ok && r.json && typeof r.json === 'object') return r.json as Result<T>;
  if (r.ok) return { ok: true } as Ok<T>;
  const msg = httpFailureText(r);
  return { ok: false, error: String(msg) };
}

export type ProductionProgramDto = {
  id: string;
  periodStart: number;
  periodEnd: number;
  /** Снимок имени цеха — ради печати и выгрузки. */
  shop: string;
  /** Цех из справочника `directory_workshops`; null — связи пока нет. */
  workshopId: string | null;
  title: string;
  status: string;
  signatureSlots: string | null;
  /** Шаблон подписей, из которого взят состав; null — шаблон не применялся. */
  signatureTemplateId: string | null;
  /**
   * Фото и документы программы: перечень файлов (JSON-текст со ссылками
   * `FileRef`); null — файлов нет.
   */
  attachments: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

/**
 * Шаблон подписей ПП — как его отдаёт сервер (промт КАРМАНА #120).
 *
 * Форма — общая с `shared/src/domain/productionProgramSignatureTemplate.ts`.
 */
export type ProductionProgramSignatureTemplateDto = ProductionProgramSignatureTemplate;

export type ProductionProgramLineDto = {
  id: string;
  programId: string;
  orderNo: number;
  contractId: string | null;
  groupLabel: string;
  contractKind: string | null;
  engineId: string | null;
  engineMark: string;
  engineNumber: string;
  /** Позиция номенклатуры (деталь) в строке плана — промт КАРМАНА #876, п.13. */
  nomenclatureId: string | null;
  nomenclatureName: string;
  productId: string | null;
  productName: string;
  productNumber: string;
  state: string | null;
  shippingPlanAt: number | null;
  factors: string;
  note: string;
  /** Ручная отметка оператора ('attention') — свой фон строки; null — отметки нет. */
  operatorNote: string | null;
  /** Из какого периода строка перенесена (подпись периода); пусто — не переносилась. */
  carriedFrom: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

/**
 * Производственная программа (ПП) — клиентский контур.
 *
 * План живёт в pull-only реплике (`erp_production_programs` /
 * `erp_production_program_rows`, владение server): чтение — из локальной SQLite,
 * чтобы план был доступен и без сети. Запись — только серверной дверью REST
 * `/production-program` (права `production_program.view` / `.edit` проверяет
 * сервер; клиентский push в эти таблицы закрыт backstop'ом).
 */
export function registerProductionProgramIpc(ctx: IpcContext) {
  const base = () => ctx.mgr.getApiBaseUrl();

  ipcMain.handle(
    'productionProgram:list',
    async (): Promise<Result<{ rows: ProductionProgramDto[]; lines: ProductionProgramLineDto[] }>> => {
      try {
        const db = ctx.dataDb();
        const programs = await db
          .select()
          .from(erpProductionPrograms)
          .where(isNull(erpProductionPrograms.deletedAt))
          .orderBy(asc(erpProductionPrograms.periodStart), asc(erpProductionPrograms.createdAt));
        const ids = programs.map((p) => String(p.id));
        const lines =
          ids.length === 0
            ? []
            : await db
                .select()
                .from(erpProductionProgramRows)
                .where(
                  and(
                    inArray(erpProductionProgramRows.programId, ids as any),
                    isNull(erpProductionProgramRows.deletedAt),
                  ),
                )
                .orderBy(asc(erpProductionProgramRows.orderNo));
        return {
          ok: true,
          rows: programs.map((p) => ({
            id: String(p.id),
            periodStart: Number(p.periodStart),
            periodEnd: Number(p.periodEnd),
            shop: String(p.shop),
            workshopId: p.workshopId == null ? null : String(p.workshopId),
            title: String(p.title),
            status: String(p.status),
            signatureSlots: p.signatureSlots == null ? null : String(p.signatureSlots),
            signatureTemplateId: p.signatureTemplateId == null ? null : String(p.signatureTemplateId),
            attachments: p.attachments == null ? null : String(p.attachments),
            createdAt: Number(p.createdAt),
            updatedAt: Number(p.updatedAt),
            deletedAt: p.deletedAt == null ? null : Number(p.deletedAt),
          })),
          lines: lines.map((r) => ({
            id: String(r.id),
            programId: String(r.programId),
            orderNo: Number(r.orderNo),
            contractId: r.contractId == null ? null : String(r.contractId),
            groupLabel: String(r.groupLabel),
            contractKind: r.contractKind == null ? null : String(r.contractKind),
            engineId: r.engineId == null ? null : String(r.engineId),
            engineMark: String(r.engineMark),
            engineNumber: String(r.engineNumber),
            // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13.
            nomenclatureId: r.nomenclatureId == null ? null : String(r.nomenclatureId),
            nomenclatureName: String(r.nomenclatureName ?? ''),
            productId: r.productId == null ? null : String(r.productId),
            productName: String(r.productName ?? ''),
            productNumber: String(r.productNumber ?? ''),
            state: r.state == null ? null : String(r.state),
            shippingPlanAt: r.shippingPlanAt == null ? null : Number(r.shippingPlanAt),
            factors: String(r.factors),
            note: String(r.note),
            operatorNote: r.operatorNote == null ? null : String(r.operatorNote),
            carriedFrom: String(r.carriedFrom ?? ''),
            createdAt: Number(r.createdAt),
            updatedAt: Number(r.updatedAt),
            deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
          })),
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle(
    'productionProgram:get',
    async (
      _e,
      id: string,
    ): Promise<Result<{ row: ProductionProgramDto; lines: ProductionProgramLineDto[] }>> => {
      // Чтение плана С СЕРВЕРА, а не из реплики: зеркало программ публикуется раз
      // в минуту, а замена набора строк на сервере — полная. Собирать набор по
      // устаревшей реплике значит снести строку, добавленную другим оператором.
      return toResult(
        await httpAuthed(ctx.sysDb, base(), `/production-program/${encodeURIComponent(String(id ?? ''))}`, {
          method: 'GET',
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:create',
    async (
      _e,
      args: {
        periodStart: number;
        periodEnd: number;
        shop: string;
        workshopId?: string | null;
        title: string;
        status?: string;
        signatureSlots?: string | null;
        signatureTemplateId?: string | null;
      },
    ): Promise<Result<{ id: string }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      return toResult(
        await httpAuthed(ctx.sysDb, base(), '/production-program', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args ?? {}),
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:update',
    async (
      _e,
      args: {
        id: string;
        periodStart?: number;
        periodEnd?: number;
        shop?: string;
        workshopId?: string | null;
        title?: string;
        status?: string;
        signatureSlots?: string | null;
        signatureTemplateId?: string | null;
        /**
         * Фото и документы программы: что ПРИКРЕПИТЬ (дельта, а не весь
         * перечень — иначе чужой файл, приложенный на другой машине, затёрся бы).
         */
        attachments?: FileRef[];
        /** Что СНЯТЬ с программы — по id файла. */
        removeAttachmentIds?: string[];
      },
    ): Promise<Result<{ id: string }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const { id, ...rest } = args ?? ({} as { id: string });
      return toResult(
        await httpAuthed(ctx.sysDb, base(), `/production-program/${encodeURIComponent(String(id ?? ''))}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rest),
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:saveRows',
    async (
      _e,
      args: {
        id: string;
        rows: Array<{
          id?: string | null;
          orderNo: number;
          contractId?: string | null;
          groupLabel: string;
          contractKind?: string | null;
          engineId?: string | null;
          engineMark?: string;
          engineNumber?: string;
          /** Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. */
          nomenclatureId?: string | null;
          nomenclatureName?: string;
          state?: string | null;
          shippingPlanAt?: number | null;
          factors?: string;
          note?: string;
        }>;
      },
    ): Promise<Result<{ count: number }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const id = String(args?.id ?? '');
      const rows = Array.isArray(args?.rows) ? args.rows : [];
      return toResult(
        await httpAuthed(ctx.sysDb, base(), `/production-program/${encodeURIComponent(id)}/rows`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rows }),
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:remove',
    async (_e, id: string): Promise<Result<{ id: string }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      return toResult(
        await httpAuthed(ctx.sysDb, base(), `/production-program/${encodeURIComponent(String(id ?? ''))}`, {
          method: 'DELETE',
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:moveRowsToNextPeriod',
    async (
      _e,
      args: { programId: string; rowIds: string[] },
    ): Promise<Result<{ targetProgramId: string; moved: number; targetCreated: boolean }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const programId = String(args?.programId ?? '');
      const rowIds = Array.isArray(args?.rowIds) ? args.rowIds.map((id) => String(id ?? '')) : [];
      return toResult(
        await httpAuthed(
          ctx.sysDb,
          base(),
          `/production-program/${encodeURIComponent(programId)}/rows/move-next`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rowIds }),
          },
        ),
      );
    },
  );

  /**
   * Ручная отметка оператора на строке плана («особое внимание»).
   *
   * Своя дверь, а не поле в замене набора строк: замена набора — полная, и она
   * приходит из клиента, чья реплика отстаёт на минуту. Отметка ехала бы в
   * наборе — правка одного оператора затирала бы чужую отметку.
   */
  ipcMain.handle(
    'productionProgram:setRowOperatorNote',
    async (
      _e,
      args: { programId: string; rowId: string; mark: string | null },
    ): Promise<Result<{ id: string; operatorNote: string | null }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const programId = String(args?.programId ?? '');
      const rowId = String(args?.rowId ?? '');
      const mark = args?.mark == null ? null : String(args.mark);
      return toResult(
        await httpAuthed(
          ctx.sysDb,
          base(),
          `/production-program/${encodeURIComponent(programId)}/rows/${encodeURIComponent(rowId)}/operator-note`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mark }),
          },
        ),
      );
    },
  );

  /**
   * Шаблон подписей ПП (промт КАРМАНА #120): общий для завода набор подписей,
   * который подставляют в новые программы.
   *
   * Таблица шаблонов живёт на сервере (вне sync-контракта), поэтому клиент
   * ходит к ней своей дверью REST, а не тянет из реплики.
   */
  ipcMain.handle(
    'productionProgram:listSignatureTemplates',
    async (): Promise<Result<{ rows: ProductionProgramSignatureTemplateDto[] }>> => {
      return toResult(
        await httpAuthed(ctx.sysDb, base(), '/production-program-signature-templates', {
          method: 'GET',
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:saveSignatureTemplate',
    async (
      _e,
      args: {
        id?: string | null;
        name: string;
        slots: string;
        isDefault?: boolean;
      },
    ): Promise<Result<{ id: string }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      return toResult(
        await httpAuthed(ctx.sysDb, base(), '/production-program-signature-templates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args ?? {}),
        }),
      );
    },
  );

  ipcMain.handle(
    'productionProgram:deleteSignatureTemplate',
    async (_e, id: string): Promise<Result<{ id: string }>> => {
      if (isViewMode(ctx)) return viewModeWriteError();
      return toResult(
        await httpAuthed(
          ctx.sysDb,
          base(),
          `/production-program-signature-templates/${encodeURIComponent(String(id ?? ''))}`,
          { method: 'DELETE' },
        ),
      );
    },
  );
}
