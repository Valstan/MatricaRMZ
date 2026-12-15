import React from 'react';

import {
  formatProductionProgramPeriod,
  productionProgramHierarchyPaletteTarget,
  productionProgramPaletteTone,
  type ProductionProgramHierarchy,
  type ProductionProgramPlanFact,
} from '@matricarmz/shared';

/**
 * Развёрнутый список программ «по периодам» — широкая таблица.
 *
 * Задание владельца 04.12.2026: «в развёрнутом списке, где мы проваливаемся в
 * месяцы, половинки месяцев и так далее, у каждой строки должно быть видно
 * количество двигателей и деталей» и «сколько заложено, сколько выполнено в срок».
 *
 * Строки — уровни иерархии (год → месяц → половина → цех → программа) с отступом;
 * первый столбец липкий, чтобы при прокрутке вбок было видно, **что** за строка.
 *
 * Числа — те же, что в каталоге (правила в домене
 * `productionProgramHierarchy`): «заложено» по документам, «выполнено в периоде»
 * по факту отгрузки, «по сроку строки» — существующее правило отдельно.
 */

export type ProductionProgramPlanFactTableProps = {
  hierarchy: ProductionProgramHierarchy;
  /** Клик по строке-программе — открыть программу. */
  onSelectProgram?: (programId: string) => void;
};

const HEAD_STYLE: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 2,
  background: 'var(--surface-2, #f8fafc)',
  textAlign: 'left',
  fontSize: 12,
  fontWeight: 700,
  padding: '6px 8px',
  borderBottom: '1px solid var(--border)',
  whiteSpace: 'nowrap',
};

const CELL_STYLE: React.CSSProperties = {
  fontSize: 12,
  padding: '4px 8px',
  borderBottom: '1px solid var(--border, #e5e7eb)',
  whiteSpace: 'nowrap',
};

/**
 * Числа строки.
 *
 * На залитой строке (уровень каталога) цвет текста — **тон плашки**: иначе тёмно-зелёный
 * «выполнено» или серый «повторов» на тёмной заливке стал бы нечитаемым. Без заливки
 * (строка программы) цвета прежние — привычные.
 */
function factCells(stats: ProductionProgramPlanFact, text?: string): React.JSX.Element {
  return (
    <>
      <td style={{ ...CELL_STYLE, textAlign: 'right', ...(text ? { color: text } : {}) }} title="Строк плана: двигатели и детали">
        {stats.planned}
        {stats.plannedParts > 0 ? (
          <span style={{ opacity: 0.8 }}> ({stats.plannedEngines} дв. + {stats.plannedParts} дет.)</span>
        ) : (
          <span style={{ opacity: 0.8 }}> ({stats.plannedEngines} дв.)</span>
        )}
      </td>
      <td
        style={{
          ...CELL_STYLE,
          textAlign: 'right',
          color: text ? text : stats.done > 0 ? '#166534' : 'var(--muted)',
        }}
      >
        {stats.done}
      </td>
      <td
        style={{
          ...CELL_STYLE,
          textAlign: 'right',
          color: text ? text : stats.repeats > 0 ? 'var(--muted)' : 'inherit',
        }}
      >
        {stats.repeats > 0 ? stats.repeats : '—'}
      </td>
      <td style={{ ...CELL_STYLE, textAlign: 'right', ...(text ? { color: text } : {}) }}>
        {stats.onTimeByRow}
        {stats.overdueByRow > 0 ? (
          <span style={{ color: text ? text : 'var(--danger)', fontWeight: text ? 700 : undefined }}>
            {' '}
            / просрочено {stats.overdueByRow}
          </span>
        ) : null}
      </td>
    </>
  );
}

export function ProductionProgramPlanFactTable(props: ProductionProgramPlanFactTableProps): React.JSX.Element {
  const items = props.hierarchy.items;

  return (
    <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 260px)' }}>
      <table className="list-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ ...HEAD_STYLE, position: 'sticky', left: 0, zIndex: 3, minWidth: 220 }}>Период</th>
            <th style={HEAD_STYLE}>Цех</th>
            <th style={{ ...HEAD_STYLE, textAlign: 'right' }}>Заложено</th>
            <th style={{ ...HEAD_STYLE, textAlign: 'right' }}>Выполнено в периоде</th>
            <th style={{ ...HEAD_STYLE, textAlign: 'right' }}>Повторов</th>
            <th style={{ ...HEAD_STYLE, textAlign: 'right' }}>По сроку строки</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            if (item.kind === 'group') {
              // Заливка строки — тот же тон, что и на плашке дерева каталога
              // (владелец 09.12.2026): правило одно в домене, две отрисовки.
              // Маркер `data-pp-period-row` в коде уже был — не хватало только
              // стилей по нему.
              const tone = productionProgramPaletteTone(productionProgramHierarchyPaletteTarget(item));
              return (
                <tr key={item.key} data-pp-period-row={item.level} style={{ background: tone.background }}>
                  <td
                    style={{
                      ...CELL_STYLE,
                      position: 'sticky',
                      left: 0,
                      background: tone.background,
                      color: tone.text,
                      borderLeft: `3px solid ${tone.border}`,
                      fontWeight: 700,
                      paddingLeft: 8 + item.depth * 14,
                    }}
                  >
                    {item.label}
                    <span style={{ fontWeight: 400, marginLeft: 6, fontSize: 11, color: tone.text, opacity: 0.75 }}>
                      {item.programCount} прогр.
                    </span>
                  </td>
                  <td style={CELL_STYLE}>{item.level === 'shop' ? item.shop ?? '' : ''}</td>
                  {factCells(item.stats, tone.text)}
                </tr>
              );
            }
            const period = formatProductionProgramPeriod({
              start: item.program.periodStart,
              end: item.program.periodEnd,
            });
            return (
              <tr
                key={item.key}
                data-pp-period-row="program"
                onClick={props.onSelectProgram ? () => props.onSelectProgram?.(item.program.id) : undefined}
                style={{ cursor: props.onSelectProgram ? 'pointer' : 'default' }}
              >
                <td
                  style={{
                    ...CELL_STYLE,
                    position: 'sticky',
                    left: 0,
                    background: 'var(--surface)',
                    paddingLeft: 8 + item.depth * 14,
                  }}
                  title={`${item.program.shop} · ${period}`}
                >
                  {period}
                </td>
                <td style={CELL_STYLE}>{item.program.shop}</td>
                {factCells(item.stats)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
