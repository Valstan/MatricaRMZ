import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Дверь «утиль → ремонтный фонд» ДОЛЖНА быть видна оператору (промт КАРМАНА #483).
 *
 * Сторож держит три вещи, которые молча ломаются:
 *  · действие есть в карточке двигателя и окно его открывает;
 *  · окно зовёт новую дверь моста (а не соседнюю приходную);
 *  · ответ показывается поимённо: по каждой позиции — что перемещено и почему нет.
 */

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DIALOG = src('./ScrapReturnToFundDialog.tsx');
const CARD = src('../pages/EngineDetailsPage.tsx');
const PRELOAD = src('../../../../preload/index.ts');
const MAIN = src('../../../../main/ipc/register/erp.ts');

describe('окно «Отдать в ремонтный фонд» доступно оператору', () => {
  it('действие есть в карточке двигателя и открывает окно', () => {
    expect(CARD).toContain('data-scrap-return-open');
    expect(CARD).toContain('Отдать в ремонтный фонд');
    expect(CARD).toContain('<ScrapReturnToFundDialog');
  });

  it('окно зовёт новую дверь моста, а не соседнюю приходную', () => {
    expect(DIALOG).toContain('window.matrica.warehouse.scrapReturnToRepairFund');
    expect(DIALOG).not.toContain('warehouse.repairFundIntake');
  });

  it('мост на месте во всех трёх слоях: preload → main → контракт', () => {
    expect(PRELOAD).toContain("ipcRenderer.invoke('warehouse:scrap:returnToRepairFund'");
    expect(MAIN).toContain("ipcMain.handle('warehouse:scrap:returnToRepairFund'");
  });

  it('движение под складским правом, а замер — под правом чтения', () => {
    const writeAt = MAIN.indexOf("ipcMain.handle('warehouse:scrap:returnToRepairFund'");
    const readAt = MAIN.indexOf("ipcMain.handle('warehouse:scrap:fundDiscrepancies'");
    expect(writeAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(-1);
    const writeBody = MAIN.slice(writeAt, readAt);
    const readBody = MAIN.slice(readAt, readAt + 600);
    expect(writeBody).toContain("requirePermOrResult(ctx, 'erp.documents.post')");
    expect(readBody).toContain("requirePermOrResult(ctx, 'erp.documents.view')");
  });

  it('результат показывается по позициям с причиной — молчаливых отказов нет', () => {
    expect(DIALOG).toContain('data-scrap-return-result');
    expect(DIALOG).toContain('r.reason');
    expect(DIALOG).toContain('не перемещено');
    expect(DIALOG).toContain('Состояние склада не изменилось');
  });

  it('до отправки можно отказаться, отправка требует подтверждения', () => {
    expect(DIALOG).toContain('data-scrap-return-confirm');
    expect(DIALOG).toContain('Подтверждаю');
    expect(DIALOG).toContain('data-scrap-return-cancel');
  });
});
