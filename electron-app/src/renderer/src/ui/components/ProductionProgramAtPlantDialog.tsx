import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  parseContractSections,
  productionProgramAddByNumbersAlreadyInProgram,
  productionProgramAddByNumbersRows,
  productionProgramAtPlantEngines,
  type EngineListItem,
  type ProductionProgramAddByNumbersContractInfo,
  type ProductionProgramAddByNumbersReportRow,
  type ProductionProgramAddByNumbersResult,
  type ProductionProgramLineDto,
} from '@matricarmz/shared';

import { Button } from './Button.js';

/**
 * Модалка «Двигатели на заводе» — выбор по договору или поставщику
 * (заказ владельца 10.12.2026).
 *
 * ЗАДАЧА. Оператору нужно массово взять в план двигатели одного контрагента:
 * выбрать в поле поиска контракт (или поставщика) и отметить нужные двигатели
 * из тех, что СЕЙЧАС на заводе, — и добавить их одним действием.
 *
 * ЧТО ЗДЕСЬ ЭКРАН, А ЧТО ДОМЕН.
 *  · признак «на заводе» — домен (`productionProgramAtPlantEngines`, то же
 *    правило, что у фильтра программы: приход есть, отгрузки нет);
 *  · сборка строк и проверка дублей — домен (`productionProgramAddByNumbersRows`,
 *    тот же путь, что у «Добавить списком»): правило добавления в план одно и то
 *    же для всех способов, иначе двойной добавится тут, а там — нет;
 *  · здесь — только экран: галочки, счётчики и кнопки.
 *
 * ЗАПИСЬ ИДЁТ ЧЕРЕЗ СТРАНИЦУ ПРОГРАММЫ (одна дверь — `applyRows`): модалка только
 * считает и отдаёт строки, а страница мержит их с серверными строками плана,
 * чтобы не снести строку, добавленную другим оператором.
 */
export function ProductionProgramAtPlantDialog(props: {
  open: boolean;
  /** Заголовок окна: договор или поставщик. */
  title: string;
  /** Договоры выборки: у договора — один, у поставщика — все его договоры. */
  contractIds: string[];
  /** Каталог двигателей — источник карточек. */
  engines: EngineListItem[];
  /**
   * Подпись группы (организация и номер договора) по карточке — ОДИН источник
   * правды со страницей программы (см. «Добавить списком»).
   */
  contractLabelOf?: (engine: EngineListItem) => string;
  /** Трёхзначный код договора по его id — тем же правилом, что и печать. */
  contractCodeOf?: (contractId: string) => string;
  /** Наименование поставщика (контрагента) по id договора. */
  supplierNameOf?: (contractId: string) => string;
  programId: string;
  programTitle: string;
  onClose: () => void;
  onDone: (result: ProductionProgramAddByNumbersResult) => void;
}) {
  const [engines, setEngines] = useState<EngineListItem[]>(props.engines);
  const [contractInfos, setContractInfos] = useState<Map<string, ProductionProgramAddByNumbersContractInfo>>(
    new Map(),
  );
  const [serverRows, setServerRows] = useState<ProductionProgramLineDto[]>([]);
  /** Отметки оператора: null — «как предлагаем» (в плане ещё не стоящие). */
  const [checkedOverride, setCheckedOverride] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  /** Резолвер подписи группы от страницы (см. пропс) — вне useMemo. */
  const contractLabelOf = props.contractLabelOf;

  /** Вид и номер договора — по одному запросу на договор (кэш на одну загрузку). */
  const contractInfoOf = useCallback(async (contractId: string, cache: Map<string, ProductionProgramAddByNumbersContractInfo>) => {
    if (cache.has(contractId)) return cache.get(contractId)!;
    let kind: ProductionProgramAddByNumbersContractInfo['kind'] = null;
    let number = '';
    try {
      const res = await window.matrica.contracts.contract.get(contractId);
      if (res.ok && res.row) {
        const parsed = parseContractSections({ contract_sections: res.row.sections_json });
        const k = parsed?.primary?.kind;
        kind = k === 'military' || k === 'civil' ? k : null;
        number = String(res.row.number ?? '').trim();
      }
    } catch {
      kind = null;
    }
    const info = { kind, number };
    cache.set(contractId, info);
    return info;
  }, []);

  // Загрузка: карточки двигателей почаще (реплика отстаёт), договоры и строки плана.
  useEffect(() => {
    if (!props.open) return;
    let alive = true;
    setError('');
    setStatus('');
    setCheckedOverride({});
    void (async () => {
      let list = props.engines;
      try {
        const fresh = await window.matrica.engines.list();
        if (alive && fresh.length > 0) {
          const byId = new Map(fresh.map((e) => [String(e.id), e]));
          list = props.engines.map((e) => byId.get(String(e.id)) ?? e);
        }
      } catch {
        // Реплика не прочиталась — берём те карточки, что пришли со страницы.
      }
      if (!alive) return;
      setEngines(list);

      const cache = new Map<string, ProductionProgramAddByNumbersContractInfo>();
      const infos = new Map<string, ProductionProgramAddByNumbersContractInfo>();
      for (const contractId of props.contractIds) {
        if (!contractId || infos.has(contractId)) continue;
        infos.set(contractId, await contractInfoOf(contractId, cache));
      }
      if (!alive) return;
      setContractInfos(infos);

      // Строки плана — с СЕРВЕРА: реплика отстаёт на минуту, а набор заменяется целиком.
      try {
        const program = await window.matrica.productionProgram.get(props.programId);
        if (alive && program.ok) setServerRows(program.lines ?? []);
      } catch {
        if (alive) setServerRows([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [props.open, props.engines, props.programId, props.contractIds, contractInfoOf]);

  /** Двигатели на заводе по выбранным договорам — правило в домене. */
  const atPlant = useMemo(
    () => productionProgramAtPlantEngines({ engines, contractIds: props.contractIds }),
    [engines, props.contractIds],
  );

  /** Отчёт по каждому двигателю: подпись группы и вид договора — из карточек. */
  const report = useMemo<ProductionProgramAddByNumbersReportRow[]>(
    () =>
      atPlant.map((row) => {
        const number = row.engineNumber || String(row.engine.id);
        const info = contractInfos.get(row.contractId);
        return {
          number,
          engine: row.engine,
          kind: 'normal' as const,
          reason: '',
          hint: '',
          groupLabel: contractLabelOf?.(row.engine) ?? '',
          contractKind: info?.kind ?? null,
          repeated: false,
        };
      }),
    [atPlant, contractInfos, contractLabelOf],
  );

  /** Уже в плане — такие по умолчанию не отмечены: добавлять их нельзя. */
  const alreadyInProgram = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const row of report) map.set(row.number, productionProgramAddByNumbersAlreadyInProgram(row, serverRows));
    return map;
  }, [report, serverRows]);

  const isChecked = (row: ProductionProgramAddByNumbersReportRow): boolean => {
    const override = checkedOverride[row.number];
    if (typeof override === 'boolean') return override;
    return !alreadyInProgram.get(row.number);
  };

  const checkedRows = report.filter((row) => isChecked(row));
  const inProgramCount = report.filter((row) => alreadyInProgram.get(row.number)).length;

  const submit = async () => {
    if (checkedRows.length === 0) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      // Сборка строк и проверка дублей — в домене: тот же путь, что у «Добавить списком».
      const { rows, skipped } = productionProgramAddByNumbersRows({
        report: checkedRows,
        serverRows,
        makeId: () => crypto.randomUUID(),
      });
      if (rows.length === 0) {
        setError('Ни один из отмеченных двигателей добавить нельзя — смотрите причины в списке.');
        return;
      }
      props.onDone({ rows, added: rows.length, skipped, serverRows });
      props.onClose();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  if (!props.open) return null;

  return (
    <div
      role="dialog"
      aria-label="Двигатели на заводе — добавить в производственную программу"
      data-production-program-at-plant=""
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={() => {
        if (!busy) props.onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface)',
          borderRadius: 10,
          padding: 16,
          width: 'min(920px, 96vw)',
          maxHeight: '90vh',
          overflow: 'auto',
          display: 'grid',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 16 }}>
          Двигатели на заводе — {props.title}
        </div>

        <div className="ui-muted" style={{ fontSize: 12 }}>
          В списке — двигатели, которые сейчас на заводе: приход есть, отгрузки ещё нет. Отметьте
          нужные и добавьте в производственную программу одним действием.
        </div>

        <div style={{ display: 'grid', gap: 4 }}>
          <span className="ui-muted" style={{ fontSize: 12 }}>
            Найдено на заводе: {report.length} · отмечено: {checkedRows.length}
            {inProgramCount > 0 ? ` · уже в плане: ${inProgramCount}` : ''}
          </span>
          {report.length === 0 ? (
            <div style={{ padding: 12, color: 'var(--muted)' }}>
              По этому выбору двигателей на заводе нет.
            </div>
          ) : (
            <div
              data-pp-at-plant-list=""
              style={{
                display: 'grid',
                gap: 2,
                maxHeight: 320,
                overflow: 'auto',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: 6,
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '28px 130px 150px 110px minmax(160px, 1fr) minmax(150px, 1.2fr)',
                  gap: 8,
                  fontSize: 11,
                  fontWeight: 700,
                  color: 'var(--muted)',
                  padding: '2px 4px',
                }}
              >
                <span />
                <span>№ двигателя</span>
                <span>Марка двигателя</span>
                <span>Код договора</span>
                <span>Этап</span>
                <span>Поставщик</span>
              </div>
              {report.map((row) => {
                const already = alreadyInProgram.get(row.number) === true;
                const contractId = String(row.engine?.contractId ?? '');
                return (
                  <div
                    key={row.number}
                    data-pp-at-plant-row={row.number}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '28px 130px 150px 110px minmax(160px, 1fr) minmax(150px, 1.2fr)',
                      gap: 8,
                      alignItems: 'center',
                      fontSize: 13,
                      padding: '3px 4px',
                      borderRadius: 6,
                      background: already ? 'rgba(148,163,184,0.10)' : 'transparent',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked(row)}
                      disabled={busy}
                      onChange={(e) =>
                        setCheckedOverride((prev) => ({ ...prev, [row.number]: e.target.checked }))
                      }
                      aria-label={`Добавить двигатель ${row.number}`}
                      style={{ cursor: 'pointer' }}
                    />
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {[String(row.engine?.engineBrand ?? '').trim(), String(row.engine?.engineNumber ?? '').trim()]
                        .filter(Boolean)
                        .join(' ') || 'без номера'}
                    </span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {String(row.engine?.engineBrand ?? '') || '—'}
                    </span>
                    <span>{props.contractCodeOf?.(contractId) || '—'}</span>
                    <span style={{ color: 'var(--subtle)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {atPlant.find((r) => r.engineNumber === row.number)?.stageLabel || '—'}
                    </span>
                    <span
                      style={{
                        color: 'var(--subtle)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {props.supplierNameOf?.(contractId) || '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            variant="ghost"
            onClick={() => setCheckedOverride({})}
            disabled={busy || report.length === 0}
            data-pp-at-plant-select-all=""
          >
            Отметить все
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              const next: Record<string, boolean> = {};
              for (const row of report) next[row.number] = false;
              setCheckedOverride(next);
            }}
            disabled={busy || report.length === 0}
            data-pp-at-plant-clear=""
          >
            Снять отметки
          </Button>
        </div>

        {error ? <div style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div> : null}
        {status ? <div style={{ color: 'var(--subtle)', fontSize: 12 }}>{status}</div> : null}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={() => props.onClose()} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={() => void submit()} disabled={busy || checkedRows.length === 0} data-pp-at-plant-submit="">
            {busy ? 'Добавляем…' : `Добавить в производственную программу (${checkedRows.length})`}
          </Button>
        </div>
      </div>
    </div>
  );
}
