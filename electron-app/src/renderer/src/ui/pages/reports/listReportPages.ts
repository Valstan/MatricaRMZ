import type React from 'react';

import type { EngineListItem } from '@matricarmz/shared';

import { EnginesReportPage } from './EnginesReportPage.js';
import { WorkSheetsReportPage } from './WorkSheetsReportPage.js';

/**
 * Рамка «отчёт как список» (владелец 15.09.2026: «отчёты должны стать такими же списками,
 * как список двигателей — вверху панель фильтров, внизу список»).
 *
 * Пресет с `presentation: 'list'` в реестре `REPORT_PRESET_DEFINITIONS` регистрируется
 * здесь компонентом-списком; `ReportPresetPage` делегирует ему экран целиком. Так отчёт
 * бесплатно получает плитку каталога, избранное, историю, ярлык на Верстак, восстановление
 * вкладки и deep-link — всё, что уже умеет вкладка `report_preset`. Рецепт переноса
 * остальных отчётов — `docs/plans/reports-as-lists-2026-09.md`.
 *
 * «Сейчас на заводе» (`engines_now_at_plant`) УБРАН из системы (промт КАРМАНА #493,
 * 01.12.2026): владелец оставил этот срез в списке двигателей, где оператор сам настраивает
 * фильтры и режим и сохраняет их шаблонами. Отчётная копия и пункт меню — убраны, чтобы не
 * плодить копии одного и того же. Старые id (`engine_factory_stages`, `engines_at_plant`)
 * остались алиасами на живой пресет `engines` — см. `REPORT_PRESET_ALIASES`.
 */
export type ListReportPageProps = {
  /** Каталог двигателей приложения — списки строятся из уже загруженных данных. */
  engines: EngineListItem[];
  canExport: boolean;
  onOpenEngine: (id: string) => void;
  onBack: () => void;
  /**
   * Подпись кнопки возврата. Отчёт-список открывают и из меню, и кнопкой из соседнего
   * списка (P9 19.10.2026: «Сейчас на заводе» ↔ «Этапы ремонта»), поэтому кнопка называет
   * место возврата, а не глухое «Назад». Не задана — страница берёт свою подпись.
   */
  backLabel?: string;
};

export const LIST_REPORT_PAGES: Partial<Record<string, React.ComponentType<ListReportPageProps>>> = {
  engines: EnginesReportPage,
  work_sheets: WorkSheetsReportPage,
};
