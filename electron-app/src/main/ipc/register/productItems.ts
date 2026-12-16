import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { getProductItem, listProductItems, markProductItemStage } from '../../services/productItemsService.js';

type Err = { ok: false; error: string };

/**
 * Изделия (продукция) — IPC-клиентский контур новой сущности (заказ владельца
 * 09.12.2026).
 *
 * Права ОТДЕЛЬНЫЕ от движковых: `products.view` на чтение, `products.edit` на
 * отметку этапа. Иначе изделие правилось бы правом «двигатели» — и граница,
 * ради которой всё затевалось, протёк бы обратно через права.
 *
 * Чтение — из локальной реплики (офлайн работает), запись этапа — локально в
 * журнал `operations` со статусом `pending` (уходит в push тем же путём, что и
 * этапы двигателя).
 */
export function registerProductItemsIpc(ctx: IpcContext) {
  ipcMain.handle('products:list', async () => {
    const gate = await requirePermOrResult(ctx, 'products.view');
    if (!gate.ok) return gate as Err;
    try {
      const rows = await listProductItems(ctx.dataDb());
      return { ok: true as const, rows };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('products:get', async (_e, id: string) => {
    const gate = await requirePermOrResult(ctx, 'products.view');
    if (!gate.ok) return gate as Err;
    try {
      const card = await getProductItem(ctx.dataDb(), String(id ?? ''));
      return { ok: true as const, card };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('products:stage', async (_e, args: { id: string; code: string; at: number }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'products.edit');
    if (!gate.ok) return gate as Err;
    try {
      const actor = (await ctx.currentActor()) || 'local';
      return await markProductItemStage(ctx.dataDb(), {
        id: String(args?.id ?? ''),
        code: String(args?.code ?? ''),
        at: Number(args?.at ?? 0),
        actor,
      });
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });
}
