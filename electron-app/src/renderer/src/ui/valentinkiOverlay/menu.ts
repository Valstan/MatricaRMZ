/**
 * Меню виджета «Календарь РМЗ» (правый щелчок).
 *
 * Решение владельца 26.12.2026: в меню — список модулей «Валентинок» с галочками,
 * чтобы каждый можно было отключить отдельно. Пункт «Календарь…» открывает окно
 * производственного календаря (как двойной щелчок по часам).
 *
 * Чистая модель без DOM: сцена строит по ней разметку, а тест проверяет подписи и
 * состояние галочек. Иначе подпись или ключ легко разъехались бы с настройками.
 */

import type { ValentinkiOverlayMenuToggleKey } from '@matricarmz/shared';

export type { ValentinkiOverlayMenuToggleKey };

export type ValentinkiOverlayMenuItem =
  | { type: 'action'; action: 'openCalendar'; label: string }
  | { type: 'separator' }
  | {
      type: 'toggle';
      key: ValentinkiOverlayMenuToggleKey;
      label: string;
      checked: boolean;
    };

export type ValentinkiOverlayMenuState = {
  clock: boolean;
  neonEnabled: boolean;
  fireworksEnabled: boolean;
};

export function valentinkiOverlayMenuModel(state: ValentinkiOverlayMenuState): ValentinkiOverlayMenuItem[] {
  return [
    { type: 'action', action: 'openCalendar', label: 'Календарь…' },
    { type: 'separator' },
    {
      type: 'toggle',
      key: 'calendarWidget',
      label: 'Календарь РМЗ',
      checked: state.clock,
    },
    {
      type: 'toggle',
      key: 'neonEdges',
      label: 'Неоновые огни по краям',
      checked: state.neonEnabled,
    },
    {
      type: 'toggle',
      key: 'fireworks',
      label: 'Фейерверки (салют по экрану)',
      checked: state.fireworksEnabled,
    },
  ];
}
