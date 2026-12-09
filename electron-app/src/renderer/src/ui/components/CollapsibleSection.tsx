import React, { useState } from 'react';

/**
 * Сворачиваемая секция для длинных списков в карточках: по умолчанию свёрнута,
 * пользователь разворачивает сам (этап 4 плана tabs-window-shell-2026-07).
 * Контент при сворачивании размонтируется — для тяжёлых списков это и есть цель
 * (не грузить/не рендерить, пока не попросили). Если нужен keep-alive — держите
 * состояние выше по дереву.
 */
/**
 * Тон заголовка секции — необязательный.
 *
 * Зачем он: каталог производственных программ показывает уровни
 * (год → месяц → половина → цех) разными цветами (владелец 09.12.2026), и
 * аккордеон — общий компонент кита: без тона он красился бы в каждой карточке
 * отдельно, а цвета разъехались бы. Тон приходит из домена
 * (`productionProgramHierarchyLevelTone`) и одинаков во всех местах.
 *
 * Без тона секция выглядит как прежде — это правило по умолчанию, а не
 * отдельная ветка поведения.
 */
export type CollapsibleSectionTone = {
  /** Фон заголовка. */
  background: string;
  /** Рамка заголовка. */
  border: string;
  /** Цвет текста заголовка. */
  text: string;
};

export function CollapsibleSection(props: {
  title: React.ReactNode;
  /** Бейдж количества в заголовке (обычно длина списка). */
  count?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
  /** Тон заголовка (фон/рамка/текст). Не задан — обычный нейтральный вид. */
  tone?: CollapsibleSectionTone;
  /**
   * Уровень узла — метка на кнопке заголовка (`data-pp-level`).
   *
   * Нужна для проверки на живом клиенте: подсветка уровня видна глазом, но
   * «какой фон у узла года» проверяется по МАРКЕРУ, а не по картинке.
   */
  dataLevel?: string;
}) {
  const [open, setOpen] = useState(props.defaultOpen === true);
  const tone = props.tone;
  return (
    <div
      style={{
        border: '1px solid var(--border, #e5e7eb)',
        borderRadius: 10,
        overflow: 'hidden',
        ...(tone ? { borderColor: tone.border } : {}),
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-pp-level={props.dataLevel}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          padding: '6px 10px',
          background: tone ? tone.background : 'var(--surface-2, #f8fafc)',
          border: 'none',
          cursor: 'pointer',
          font: 'inherit',
          fontWeight: 700,
          textAlign: 'left',
          ...(tone ? { color: tone.text } : {}),
        }}
      >
        <span style={{ fontSize: 11, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.12s' }}>▶</span>
        <span style={{ flex: '1 1 auto', minWidth: 0 }}>{props.title}</span>
        {typeof props.count === 'number' && (
          <span
            style={{
              flex: '0 0 auto',
              padding: '1px 8px',
              borderRadius: 999,
              fontSize: 12,
              background: tone ? tone.border : 'var(--card-panel-bg, #eff6ff)',
              color: tone ? tone.text : 'var(--muted, #64748b)',
            }}
          >
            {props.count}
          </span>
        )}
      </button>
      {open && <div style={{ padding: '6px 8px' }}>{props.children}</div>}
    </div>
  );
}
