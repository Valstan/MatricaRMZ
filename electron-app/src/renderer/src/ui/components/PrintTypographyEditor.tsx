import React from 'react';

import {
  PRINT_FONT_WEIGHT_TITLES,
  PRINT_FONT_WEIGHTS,
  PRINT_MARGIN_MM_MAX,
  PRINT_MARGIN_MM_MIN,
  PRINT_ORIENTATION_CHOICES,
  PRINT_ORIENTATION_TITLES,
  PRINT_TYPOGRAPHY_ROLE_HINTS,
  PRINT_TYPOGRAPHY_ROLE_TITLES,
  PRINT_TYPOGRAPHY_ROLES,
  type PrintFontWeight,
  type PrintOrientationChoice,
  type PrintTypography,
  type PrintTypographyRole,
} from '@matricarmz/shared';

import { Input } from './Input.js';

/** Кегли, которые оператор выбирает руками. */
const FONT_SIZE_OPTIONS: readonly number[] = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24];

/**
 * Редактор типографики печати: кегль и начертание ПО РОЛЯМ, ориентация и поля.
 *
 * Один редактор на всю программу (промт КАРМАНА #271): его правят и в общих настройках
 * печати, и в редакторе печатной формы — структура блоков у каждой формы своя, а
 * типографика общая.
 */
export function PrintTypographyEditor(props: {
  value: PrintTypography;
  onChange: (next: PrintTypography) => void;
  disabled?: boolean;
}) {
  const { value, onChange, disabled } = props;

  const setRole = (role: PrintTypographyRole, patch: Partial<{ fontSizePt: number | null; fontWeight: PrintFontWeight }>) => {
    onChange({
      ...value,
      roles: {
        ...value.roles,
        [role]: { ...value.roles[role], ...patch },
      },
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Лист</span>
          <select
            value={value.orientation}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, orientation: e.target.value as PrintOrientationChoice })}
            style={{ padding: '4px 8px' }}
          >
            {PRINT_ORIENTATION_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {PRINT_ORIENTATION_TITLES[choice]}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Поля, мм</span>
          <Input
            value={String(value.marginMm)}
            disabled={disabled}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (!Number.isFinite(parsed)) return;
              onChange({
                ...value,
                marginMm: Math.min(PRINT_MARGIN_MM_MAX, Math.max(PRINT_MARGIN_MM_MIN, Math.round(parsed))),
              });
            }}
            style={{ width: 90 }}
          />
        </label>
      </div>

      {PRINT_TYPOGRAPHY_ROLES.map((role) => {
        const style = value.roles[role];
        return (
          <div
            key={role}
            style={{
              display: 'flex',
              gap: 10,
              alignItems: 'center',
              flexWrap: 'wrap',
              border: '1px solid var(--border, #e5e7eb)',
              borderRadius: 6,
              padding: 6,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 190 }}>
              <span style={{ fontSize: 13 }}>{PRINT_TYPOGRAPHY_ROLE_TITLES[role]}</span>
              <span style={{ fontSize: 11, color: 'var(--subtle)' }}>{PRINT_TYPOGRAPHY_ROLE_HINTS[role]}</span>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 11, color: 'var(--subtle)' }}>Кегль</span>
              <select
                value={style.fontSizePt == null ? 'auto' : String(style.fontSizePt)}
                disabled={disabled}
                onChange={(e) =>
                  setRole(role, { fontSizePt: e.target.value === 'auto' ? null : Number(e.target.value) })
                }
                style={{ padding: '2px 6px' }}
              >
                <option value="auto">По ширине</option>
                {FONT_SIZE_OPTIONS.map((pt) => (
                  <option key={pt} value={String(pt)}>
                    {pt} pt
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 11, color: 'var(--subtle)' }}>Начертание</span>
              <select
                value={style.fontWeight}
                disabled={disabled}
                onChange={(e) => setRole(role, { fontWeight: e.target.value as PrintFontWeight })}
                style={{ padding: '2px 6px' }}
              >
                {PRINT_FONT_WEIGHTS.map((weight) => (
                  <option key={weight} value={weight}>
                    {PRINT_FONT_WEIGHT_TITLES[weight]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        );
      })}
    </div>
  );
}
