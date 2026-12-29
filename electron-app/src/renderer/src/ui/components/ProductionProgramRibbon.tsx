import React, { useMemo } from 'react';

import {
  productionProgramHalfOf,
  productionProgramMonthName,
  type ProductionProgramDto,
} from '@matricarmz/shared';

/**
 * Левая лента производственных программ: три вертикальные линии.
 *
 * Слева направо: год + месяц (ячейка на весь месяц), половина месяца (1/2,
 * ячейка на всю половину) и цех (ячейка на программу). Текст вертикальный,
 * прижат к левому краю, лента прокручивается вверх-вниз. Новые программы —
 * сверху, старые — снизу (решение владельца 29.12.2026).
 */
export type ProductionProgramRibbonProps = {
  /** Программы в календарном порядке: новые сверху. */
  programs: readonly ProductionProgramDto[];
  selectedId: string | null;
  onSelectProgram: (programId: string) => void;
  /** Цвета статуса программы (рамка/фон активной ячейки). */
  toneOf: (program: ProductionProgramDto) => { border: string; bg: string; text: string };
  /** Подпись статуса — для подсказки. */
  statusLabelOf: (program: ProductionProgramDto) => string;
  /** Доп. подсказка (период, число позиций) — для title. */
  hintOf?: (program: ProductionProgramDto) => string;
};

type RibbonRow = {
  program: ProductionProgramDto;
  year: number;
  month: number;
  half: 1 | 2;
  shop: string;
};

function monthLabel(year: number, month: number): string {
  const name = productionProgramMonthName(month);
  return `${year}, ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

const VERTICAL: React.CSSProperties = {
  writingMode: 'vertical-rl',
  transform: 'rotate(180deg)',
  whiteSpace: 'nowrap',
  fontSize: 12,
  lineHeight: 1.1,
  letterSpacing: 0,
};

export function ProductionProgramRibbon(props: ProductionProgramRibbonProps): React.JSX.Element {
  const rows = useMemo<RibbonRow[]>(
    () =>
      props.programs.map((program) => {
        const d = new Date(Number(program.periodStart));
        return {
          program,
          year: d.getFullYear(),
          month: d.getMonth() + 1,
          half: productionProgramHalfOf(Number(program.periodStart)),
          shop: String(program.shop ?? '').trim() || 'Цех не указан',
        };
      }),
    [props.programs],
  );

  if (rows.length === 0) {
    return (
      <div className="ui-muted" style={{ fontSize: 11, textAlign: 'center', padding: '4px 0' }}>
        Планов нет
      </div>
    );
  }

  // Группы: месяц → половина → строки (цех/программа).
  const months: Array<{
    key: string;
    year: number;
    month: number;
    halves: Array<{ key: string; half: 1 | 2; rows: RibbonRow[] }>;
  }> = [];
  for (const row of rows) {
    const monthKey = `${row.year}-${row.month}`;
    let month = months[months.length - 1];
    if (!month || month.key !== monthKey) {
      month = { key: monthKey, year: row.year, month: row.month, halves: [] };
      months.push(month);
    }
    const halfKey = `${monthKey}-${row.half}`;
    let half = month.halves[month.halves.length - 1];
    if (!half || half.key !== halfKey) {
      half = { key: halfKey, half: row.half, rows: [] };
      month.halves.push(half);
    }
    half.rows.push(row);
  }

  // Явные позиции в сетке: три колонки и строки по одной на программу.
  const cells: React.ReactNode[] = [];
  let gridRow = 1;
  for (const month of months) {
    const monthRows = month.halves.reduce((sum, half) => sum + half.rows.length, 0);
    cells.push(
      <div
        key={`m:${month.key}`}
        data-pp-ribbon-month={month.key}
        title={`${monthLabel(month.year, month.month)}`}
        style={{
          gridColumn: 1,
          gridRow: `${gridRow} / span ${monthRows}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderLeft: '2px solid var(--border)',
          borderTop: '1px solid var(--border)',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface-2, #f8fafc)',
          borderRadius: '4px 0 0 4px',
          padding: '4px 2px',
          minWidth: 24,
          color: 'var(--text)',
          fontWeight: 600,
        }}
      >
        <span style={VERTICAL}>{monthLabel(month.year, month.month)}</span>
      </div>,
    );
    for (const half of month.halves) {
      cells.push(
        <div
          key={`h:${half.key}`}
          data-pp-ribbon-half={half.half}
          title={`${half.half === 1 ? 'Первая' : 'Вторая'} половина месяца`}
          style={{
            gridColumn: 2,
            gridRow: `${gridRow} / span ${half.rows.length}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderTop: '1px solid var(--border)',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface)',
            padding: '4px 2px',
            minWidth: 18,
            fontWeight: 700,
            color: 'var(--text)',
          }}
        >
          <span style={VERTICAL}>{String(half.half)}</span>
        </div>,
      );
      for (const row of half.rows) {
        const program = row.program;
        const active = program.id === props.selectedId;
        const tone = props.toneOf(program);
        const title = [
          program.title,
          props.statusLabelOf(program),
          row.shop,
          props.hintOf?.(program) ?? '',
        ]
          .filter(Boolean)
          .join(' · ');
        cells.push(
          <button
            key={`p:${program.id}`}
            type="button"
            onClick={() => props.onSelectProgram(program.id)}
            data-pp-tile="strip"
            data-pp-ribbon-shop={row.shop}
            title={title}
            style={{
              gridColumn: 3,
              gridRow: gridRow,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 96,
              padding: '6px 3px',
              minWidth: 28,
              border: `1px solid ${active ? tone.border : 'var(--border)'}`,
              background: active ? tone.bg : 'transparent',
              color: active ? tone.text : 'inherit',
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            <span style={VERTICAL}>{row.shop}</span>
          </button>,
        );
        gridRow += 1;
      }
    }
  }

  return (
    <div
      data-pp-ribbon="true"
      style={{
        display: 'grid',
        gridTemplateColumns: 'auto auto auto',
        columnGap: 2,
        rowGap: 2,
        alignItems: 'stretch',
        justifyItems: 'stretch',
        alignContent: 'start',
        width: 'max-content',
        minWidth: 0,
      }}
    >
      {cells}
    </div>
  );
}
