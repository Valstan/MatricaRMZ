import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { ENGINE_INVENTORY_STAGE, WAREHOUSE_LOCATION_SCRAP } from '@matricarmz/shared';

import { Button } from './Button.js';
import { Input } from './Input.js';
import {
  buildScrapReturnOutcome,
  collectScrapPositions,
  scrapBalancesFromStockRows,
  type ScrapReturnOutcome,
  type ScrapReturnPosition,
} from '../utils/scrapReturnToFund.js';

/**
 * ДВЕРЬ «УТИЛЬ → РЕМОНТНЫЙ ФОНД» (промт КАРМАНА #483).
 *
 * Серверное движение сделано в нитке #380 (`POST /warehouse/scrap/return-to-repair-fund`),
 * но оператор отдать деталь из утиля в фонд из окна клиента не мог — двери не было.
 * Здесь она появилась: выбор деталей и количества, подтверждение, затем ВИДИМЫЙ результат.
 *
 * Что здесь принципиально:
 *  · **Отказ — не тишина.** Причина отказа сервера показывается словами, и оператор видит,
 *    что склад не изменился.
 *  · **Частичное исполнение — видно.** Что перемещено, что нет и почему — поимённо.
 *  · **Отмена до отправки.** До подтверждения ничего не записано; после — только видимый
 *    след движения в истории склада (документ перемещения).
 *  · **Повтор не двоит.** Сервер держит идемпотентность по двигателю (high-water-mark),
 *    клиент — блокировку кнопки на время запроса; повтор приходит как «без изменений».
 */

type Balances = { balances: Record<string, number>; remote: boolean };

/** Остатки локации «утиль» с сервера. При недоступном сервере — честный отказ, а не тишина. */
async function readUtilBalances(): Promise<Balances> {
  const rows: Array<{ nomenclatureId?: string | null; qty?: number | null }> = [];
  let meta: { dataSource?: string } | null = null;
  let offset = 0;
  while (true) {
    const r = await window.matrica.warehouse.stockList({
      warehouseId: WAREHOUSE_LOCATION_SCRAP,
      limit: 500,
      offset,
    });
    if (!r?.ok) throw new Error(String(r?.error ?? 'Не удалось прочитать остатки утиля'));
    if (offset === 0) meta = r.meta ?? null;
    const batch = r.rows ?? [];
    rows.push(...batch);
    if (!r.hasMore || batch.length === 0) break;
    offset += 500;
    if (offset > 200_000) break;
  }
  return { balances: scrapBalancesFromStockRows(rows), remote: meta?.dataSource === 'remote' };
}

export function ScrapReturnToFundDialog(props: {
  engineId: string;
  /** Подпись двигателя для оператора («Д-001», номер). */
  engineLabel?: string;
  /** Есть ли право вести складские документы (`erp.documents.post`). */
  canPost: boolean;
  onClose: () => void;
}) {
  const [positions, setPositions] = useState<ScrapReturnPosition[]>([]);
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [before, setBefore] = useState<Balances | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<ScrapReturnOutcome | null>(null);
  const [sendError, setSendError] = useState('');

  /** Строки акта дефектовки — из них берутся детали, ушедшие в утиль. */
  const loadAct = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [act, util] = await Promise.all([
        window.matrica.checklists.engineGet({ engineId: props.engineId, stage: ENGINE_INVENTORY_STAGE }),
        readUtilBalances().catch((e) => {
          setLoadError(`Остатки утиля прочитать не удалось: ${String(e)}`);
          return null;
        }),
      ]);
      if (!act.ok) {
        setLoadError(`Акт дефектовки не прочитан: ${act.error}`);
        setPositions([]);
        return;
      }
      const answers = (act.payload?.answers ?? {}) as Record<string, unknown>;
      const table = answers.engine_inventory_items as { kind?: string; rows?: Array<Record<string, unknown>> } | undefined;
      const rows = Array.isArray(table?.rows) ? table.rows : [];
      const found = collectScrapPositions(rows);
      setPositions(found);
      const nextQtys: Record<string, string> = {};
      for (const p of found) nextQtys[p.partId] = String(p.qty);
      setQtys(nextQtys);
      setBefore(util);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  }, [props.engineId]);

  useEffect(() => {
    void loadAct();
  }, [loadAct]);

  const requested = useMemo<ScrapReturnPosition[]>(
    () =>
      positions
        .map((p) => ({ ...p, qty: Math.max(0, Math.trunc(Number(qtys[p.partId] ?? p.qty) || 0)) }))
        .filter((p) => p.qty > 0),
    [positions, qtys],
  );
  const requestedQty = requested.reduce((sum, p) => sum + p.qty, 0);

  const utilQty = (partId: string): number | null => (before ? before.balances[partId] ?? 0 : null);

  async function send() {
    if (busy) return;
    if (requested.length === 0) {
      setSendError('Выберите детали и количество — отправлять нечего.');
      return;
    }
    setBusy(true);
    setSendError('');
    try {
      // «До» читается в момент отправки: окно может лежать открытым, а остаток утиля —
      // живая величина. Снимок, снятый при открытии, берётся запасным, если чтение не вышло.
      const freshBefore = await readUtilBalances().catch(() => null);
      const beforeRead = freshBefore ?? before;
      const response = await window.matrica.warehouse.scrapReturnToRepairFund({
        engineId: props.engineId,
        items: requested.map((p) => ({ partId: p.partId, partLabel: p.partLabel, qty: p.qty })),
      });
      // «После» читается только если движение прошло: при отказе склад не менялся,
      // и читать остатки незачем.
      const afterRead = response.ok ? await readUtilBalances().catch(() => null) : null;
      setOutcome(
        buildScrapReturnOutcome({
          requested,
          response,
          balancesBefore: beforeRead?.balances ?? null,
          balancesAfter: afterRead?.balances ?? null,
        }),
      );
      setConfirming(false);
    } catch (e) {
      setSendError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const rows = outcome?.rows ?? [];

  return (
    <div
      role="dialog"
      aria-label="Отдать детали из утиля в ремонтный фонд"
      data-scrap-return-to-fund
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
      onClick={() => {
        if (!busy && !outcome) props.onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: 'var(--panel-bg, #fff)', color: 'var(--text, #111)', borderRadius: 12, padding: 18, minWidth: 520, maxWidth: 760, display: 'grid', gap: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}
      >
        <div style={{ fontWeight: 700, fontSize: 16 }}>Отдать детали из утиля в ремонтный фонд</div>
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
          Деталь сначала выходит из локации «утиль» и только потом ложится в ремонтный фонд — след
          движения виден в истории склада.
          {props.engineLabel ? <> Двигатель: <b>{props.engineLabel}</b>.</> : null}
        </div>

        {loadError ? <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)' }} data-scrap-return-load-error>{loadError}</div> : null}

        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Читаю детали утиля…</div>
        ) : positions.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }} data-scrap-return-empty>
            В акте дефектовки нет деталей, ушедших в утиль — отдавать нечего.
          </div>
        ) : (
          <div style={{ border: '1px solid #e5e7eb', maxHeight: 260, overflow: 'auto' }}>
            <table className="list-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Деталь</th>
                  <th style={{ textAlign: 'left' }}>В утиле</th>
                  <th style={{ textAlign: 'left' }}>Отдать, шт.</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => {
                  const avail = utilQty(p.partId);
                  return (
                    <tr key={p.partId}>
                      <td style={{ textAlign: 'left' }}>{p.partLabel}</td>
                      <td style={{ textAlign: 'left' }}>{avail == null ? '—' : avail}</td>
                      <td style={{ textAlign: 'left' }}>
                        <Input
                          type="number"
                          value={qtys[p.partId] ?? String(p.qty)}
                          disabled={busy || !props.canPost}
                          onChange={(e) => setQtys((prev) => ({ ...prev, [p.partId]: e.target.value }))}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {outcome ? (
          <div style={{ display: 'grid', gap: 8 }} data-scrap-return-result>
            <div style={{ fontWeight: 600, color: outcome.stockChanged ? 'var(--success, #15803d)' : 'var(--danger, #b91c1c)' }}>
              {outcome.headline}
            </div>
            {outcome.kind === 'refused' ? (
              <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)' }}>
                Состояние склада не изменилось. Причина: {outcome.serverError}
              </div>
            ) : null}
            {outcome.kind === 'unchanged' ? (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Состояние склада не изменилось: повтор той же заявки ничего не двигает.
              </div>
            ) : null}
            <div style={{ border: '1px solid #e5e7eb', maxHeight: 240, overflow: 'auto' }}>
              <table className="list-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Деталь</th>
                    <th style={{ textAlign: 'left' }}>Запрошено</th>
                    <th style={{ textAlign: 'left' }}>Перемещено</th>
                    <th style={{ textAlign: 'left' }}>Итог</th>
                    <th style={{ textAlign: 'left' }}>Причина</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.partId} data-scrap-return-row={r.partId}>
                      <td style={{ textAlign: 'left' }}>{r.partLabel}</td>
                      <td style={{ textAlign: 'left' }}>{r.requestedQty}</td>
                      <td style={{ textAlign: 'left' }}>{r.movedQty}</td>
                      <td style={{ textAlign: 'left' }}>
                        {r.state === 'moved' ? 'перемещено' : r.state === 'partial' ? 'частично' : 'не перемещено'}
                      </td>
                      <td style={{ textAlign: 'left', color: r.state === 'moved' ? undefined : 'var(--danger, #b91c1c)' }}>{r.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {outcome.warnings.map((w) => (
              <div key={w} style={{ fontSize: 12, color: '#b45309' }}>
                {w}
              </div>
            ))}
            {outcome.documentId ? (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                След движения в истории склада — документ перемещения <b>{outcome.documentId}</b>.
              </div>
            ) : null}
          </div>
        ) : null}

        {sendError ? <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)' }} data-scrap-return-error>{sendError}</div> : null}

        {confirming && !outcome ? (
          <div style={{ fontSize: 13, background: 'rgba(99,102,241,0.08)', padding: 10, borderRadius: 8 }} data-scrap-return-confirm>
            Подтвердите: <b>{requested.length}</b> поз., <b>{requestedQty}</b> шт. уйдут из утиля в ремонтный фонд.
            Отменить можно сейчас — после отправки действие уже в истории склада.
          </div>
        ) : null}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button variant="outline" data-scrap-return-cancel disabled={busy} onClick={() => props.onClose()}>
            {outcome ? 'Закрыть' : 'Отмена'}
          </Button>
          {!outcome ? (
            <Button
              variant="primary"
              data-scrap-return-send
              disabled={busy || loading || !props.canPost || requested.length === 0}
              onClick={() => {
                if (confirming) {
                  void send();
                  return;
                }
                setSendError('');
                setConfirming(true);
              }}
            >
              {busy ? 'Отправляю…' : confirming ? 'Подтверждаю' : 'Отдать в ремонтный фонд'}
            </Button>
          ) : null}
        </div>
        {!props.canPost ? (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            Нет права вести складские документы — действие недоступно.
          </div>
        ) : null}
      </div>
    </div>
  );
}
