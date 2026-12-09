import React, { useMemo } from 'react';

import {
  formatProductionProgramPeriod,
  productionProgramHierarchyPaletteTarget,
  productionProgramPaletteTone,
  productionProgramHalfPeriod,
  type ProductionProgramHierarchy,
  type ProductionProgramHierarchyItem,
  type ProductionProgramHierarchyPeriod,
  type ProductionProgramPlanFact,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { CollapsibleSection } from './CollapsibleSection.js';

/**
 * Каталог производственных программ: **год → месяц → половина месяца → цех → программа**.
 *
 * Задание владельца 04.12.2026: программы лежат по полмесяца и по цехам, и в них
 * надо проваливаться («матрёшка»). Плоский список программ для этого не годится:
 * искать «программу цеха 2 за ноябрь» приходилось перебором.
 *
 * Правила узлов (что в узле и какие числа) — в домене
 * (`shared/src/domain/productionProgramHierarchy.ts`); здесь только отрисовка.
 * Аккордеон — общий компонент кита (`CollapsibleSection`), карточка программы —
 * та же, что в плоском списке (страница отдаёт её функцией), чтобы числа на
 * программе не расходились в двух местах.
 */

export type ProductionProgramNavigatorProps = {
  hierarchy: ProductionProgramHierarchy;
  /** Открытая программа — её карточка подсвечивается. */
  selectedId: string | null;
  canEdit: boolean;
  /** Открыть программу. */
  onSelectProgram: (programId: string) => void;
  /**
   * Создать программу в узле: даты — из половины месяца узла, цех — из узла
   * (в узле «цех» — этот цех, в узле «половина» — цех по умолчанию).
   */
  onCreateInPeriod: (args: {
    periodStart: number;
    periodEnd: number;
    shop?: string | null;
    label: string;
  }) => void;
  /** Карточка программы — рисует страница (у неё свои подписи и счётчики). */
  renderProgramCard: (programId: string) => React.ReactNode;
};

type GroupItem = Extract<ProductionProgramHierarchyItem, { kind: 'group' }>;
type ProgramItem = Extract<ProductionProgramHierarchyItem, { kind: 'program' }>;

type TreeNode = {
  group: GroupItem;
  children: TreeNode[];
  programs: ProgramItem[];
};

/**
 * Дерево из плоского списка узлов: вложенность задаёт `depth`.
 *
 * Плоский список — общий формат кита группировки (`listGrouping`), в дерево его
 * собирает этот компонент: правило группировки остаётся в домене.
 */
function buildTree(items: readonly ProductionProgramHierarchyItem[]): TreeNode[] {
  const root: TreeNode[] = [];
  const stack: TreeNode[] = [];
  for (const item of items) {
    if (item.kind === 'group') {
      while (stack.length > item.depth) stack.pop();
      const node: TreeNode = { group: item, children: [], programs: [] };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(node);
      else root.push(node);
      stack.push(node);
      continue;
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.programs.push(item);
  }
  return root;
}

/** Числа узла одной строкой: заложено · выполнено в периоде · повторы · детали. */
function statsLine(stats: ProductionProgramPlanFact): string {
  const parts = [`заложено ${stats.planned}`, `выполнено ${stats.done}`];
  if (stats.plannedParts > 0) parts.push(`деталей ${stats.plannedParts}`);
  if (stats.repeats > 0) parts.push(`повторов ${stats.repeats}`);
  return parts.join(' · ');
}

export function ProductionProgramNavigator(props: ProductionProgramNavigatorProps): React.JSX.Element {
  const tree = useMemo(() => buildTree(props.hierarchy.items), [props.hierarchy.items]);
  const openKeys = useMemo(() => new Set(props.hierarchy.openKeys), [props.hierarchy.openKeys]);
  const currentHalfKey = props.hierarchy.openKeys[2] ?? '';

  const renderNode = (node: TreeNode, depth: number): React.JSX.Element => {
    const { group } = node;
    const isCurrent = group.key === currentHalfKey;
    const period = group.period;
    const canCreate = props.canEdit && depth >= 2 && !!period;
    // Заливка плашки целиком (владелец 09.12.2026): тон считает **домен**
    // (`productionProgramPaletteTone`) — тот же, что и в широкой таблице «по
    // периодам», поэтому две отрисовки совпадают. Градация зависит от узла:
    // свой оттенок у года, сезонный у месяца, две ступени у половины и номер
    // по порядку у цеха.
    const tone = productionProgramPaletteTone(productionProgramHierarchyPaletteTarget(group));
    return (
      <div style={{ marginLeft: depth === 0 ? 0 : 10, marginBottom: 6 }}>
        <CollapsibleSection
          key={group.key}
          title={
            <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span>{group.label}</span>
              {isCurrent ? (
                <span style={{ fontSize: 11, color: 'var(--muted)', border: '1px solid var(--border)', borderRadius: 999, padding: '0 6px' }}>
                  сейчас
                </span>
              ) : null}
              <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 400 }}>{statsLine(group.stats)}</span>
            </span>
          }
          count={group.programCount}
          defaultOpen={openKeys.has(group.key)}
          tone={tone}
          dataLevel={group.level}
        >
          <div style={{ display: 'grid', gap: 6 }}>
            {canCreate ? (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <Button
                  variant="ghost"
                  size="sm"
                  data-pp-action="create-in-period"
                  title={`Создать программу за ${group.label}`}
                  onClick={() => {
                    if (!period) return;
                    props.onCreateInPeriod({
                      periodStart: periodStartOf(period),
                      periodEnd: periodEndOf(period),
                      shop: group.level === 'shop' ? group.shop ?? null : null,
                      label: group.label,
                    });
                  }}
                >
                  + Создать ПП
                </Button>
                <span className="ui-muted" style={{ fontSize: 11 }}>
                  {periodRangeLabel(period)}
                </span>
              </div>
            ) : null}
            {node.programs.map((p) => (
              <div key={p.key}>{props.renderProgramCard(p.program.id)}</div>
            ))}
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        </CollapsibleSection>
      </div>
    );
  };

  if (tree.length === 0) {
    return (
      <div className="ui-muted" style={{ fontSize: 12 }}>
        Программ пока нет
      </div>
    );
  }

  return <div style={{ display: 'grid', gap: 6 }}>{tree.map((node) => renderNode(node, 0))}</div>;
}

/**
 * Даты половины месяца узла — из домена (`productionProgramHalfPeriod`), время
 * суток — полдень (как у программ, созданных кнопкой «Новый план»).
 */
function periodStartOf(period: ProductionProgramHierarchyPeriod): number {
  const p = productionProgramHalfPeriod(period.year, period.month, period.half);
  const d = new Date(p.start);
  d.setHours(12, 0, 0, 0);
  return d.getTime();
}

function periodEndOf(period: ProductionProgramHierarchyPeriod): number {
  const p = productionProgramHalfPeriod(period.year, period.month, period.half);
  const d = new Date(p.end);
  d.setHours(12, 0, 0, 0);
  return d.getTime();
}

function periodRangeLabel(period: ProductionProgramHierarchyPeriod): string {
  return formatProductionProgramPeriod({
    start: periodStartOf(period),
    end: periodEndOf(period),
  });
}
