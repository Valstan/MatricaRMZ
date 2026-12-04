import React, { useMemo } from 'react';

import {
  productionProgramHalfTimeline,
  type ProductionProgramPlanFacts,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { MultiSeriesLineChart } from './MultiSeriesLineChart.js';

/**
 * График «план и выполнение» по половинам месяца.
 *
 * Задание владельца 04.12.2026: «кнопка построения графика… график по половинка
 * месяца: сколько было заложено в план объектов, и сколько объектов было
 * исполнено… две линии». За год и за полгода.
 *
 * График — **свой SVG без зависимостей** (`MultiSeriesLineChart`): новую
 * библиотеку графиков в монорепо не вводим.
 *
 * Что на линиях:
 * - «Заложено (двигателей)» — план по документам периода;
 * - «Выполнено в периоде» — по факту отгрузки внутри окна программы (объект,
 *   выполненный позже, в этом периоде не засчитывается).
 *
 * Линий ровно две — «план» и «выполнение» (задание владельца). Детали на график
 * не идут: даты выполнения у них нет, «выполнение» по ним не считается, а
 * единица счёта была бы разной. Детали видны отдельным числом в широкой таблице.
 */

export type ProductionProgramPlanFactChartProps = {
  facts: ProductionProgramPlanFacts;
  year: number;
  /** Область графика: год или полгода. */
  scope: 'year' | 'half';
  onScopeChange: (scope: 'year' | 'half') => void;
  /** Текущее время (мс) — из него берётся «нынешняя» половина года. */
  now?: number;
};

export function ProductionProgramPlanFactChart(props: ProductionProgramPlanFactChartProps): React.JSX.Element {
  const now = typeof props.now === 'number' ? props.now : Date.now();
  const today = new Date(now);
  const currentMonth = today.getMonth() + 1;

  const points = useMemo(() => {
    const fromMonth = props.scope === 'half' ? (currentMonth <= 6 ? 1 : 7) : 1;
    const toMonth = props.scope === 'half' ? (currentMonth <= 6 ? 6 : 12) : 12;
    return productionProgramHalfTimeline({
      facts: props.facts,
      year: props.year,
      fromMonth,
      toMonth,
    });
  }, [props.facts, props.year, props.scope, currentMonth]);

  const series = useMemo(
    () => [
      {
        key: 'planned-engines',
        name: 'Заложено (двигателей)',
        color: '#2563eb',
        points: points.map((p) => p.plannedEngines),
        visible: true,
      },
      {
        key: 'done',
        name: 'Выполнено в периоде',
        color: '#16a34a',
        points: points.map((p) => p.done),
        visible: true,
      },
    ],
    [points],
  );

  const totalPlanned = points.reduce((sum, p) => sum + p.plannedEngines, 0);
  const totalDone = points.reduce((sum, p) => sum + p.done, 0);

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button
          variant={props.scope === 'year' ? 'primary' : 'ghost'}
          size="sm"
          data-pp-chart-scope="year"
          onClick={() => props.onScopeChange('year')}
        >
          Год
        </Button>
        <Button
          variant={props.scope === 'half' ? 'primary' : 'ghost'}
          size="sm"
          data-pp-chart-scope="half"
          onClick={() => props.onScopeChange('half')}
        >
          Полгода
        </Button>
        <span className="ui-muted" style={{ fontSize: 12 }}>
          {props.year} год · половины месяца · заложено {totalPlanned} двиг., выполнено в периоде {totalDone}
        </span>
      </div>
      <MultiSeriesLineChart
        axis={points.map((p) => p.label)}
        series={series}
        height={320}
        // Подпись оси — короткая («01.11» / «16.11»): на 24 половинах года длинные
        // подписи наезжают друг на друга. В подсказке остаётся полный диапазон.
        formatTick={(label) => label.slice(0, 5)}
      />
      <div className="ui-muted" style={{ fontSize: 11 }}>
        Ось — половины месяца: «01.11» — первая половина (1–15), «16.11» — вторая (16–последний
        день); полный диапазон — в подсказке точки. «Выполнено в периоде» — объект отгружен внутри
        окна программы. Объект, выполненный позже, в этом периоде не засчитывается: итог не
        превышает реальность. Детали в «выполнено» не идут — у них нет даты выполнения.
      </div>
    </div>
  );
}
