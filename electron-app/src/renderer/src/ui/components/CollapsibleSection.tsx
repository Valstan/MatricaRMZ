import React, { useState } from 'react';

/**
 * Сворачиваемая секция для длинных списков в карточках: по умолчанию свёрнута,
 * пользователь разворачивает сам (этап 4 плана tabs-window-shell-2026-07).
 * Контент при сворачивании размонтируется — для тяжёлых списков это и есть цель
 * (не грузить/не рендерить, пока не попросили). Если нужен keep-alive — держите
 * состояние выше по дереву.
 */
/**
 * Тон плашки — необязательный.
 *
 * Зачем он: каталог производственных программ показывает уровни
 * (год → месяц → половина → цех) разными цветами (владелец 09.12.2026), и
 * аккордеон — общий компонент кита: без тона он красился бы в каждой карточке
 * отдельно, а цвета разъехались бы. Тон приходит из домена
 * (`productionProgramPaletteTone`) и одинаков во всех местах.
 *
 * Без тона секция выглядит как прежде — это правило по умолчанию, а не
 * отдельная ветка поведения.
 */
export type CollapsibleSectionTone = {
  /** Фон плашки. */
  background: string;
  /** Рамка плашки. */
  border: string;
  /** Цвет текста на плашке. */
  text: string;
  /**
   * Подложка счётчика на плашке (полупрозрачная).
   *
   * Тон приносит домен (`productionProgramPaletteTone`) — компонент не решает, какого
   * цвета подложка: на бледной заливке текст тёмный, и тёмная подложка даёт
   * читаемый счётчик, а на тёмной — светлая.
   */
  badge?: string;
};

export function CollapsibleSection(props: {
  title: React.ReactNode;
  /** Бейдж количества в заголовке (обычно длина списка). */
  count?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
  /** Тон плашки (заливка/рамка/текст). Не задан — обычный нейтральный вид. */
  tone?: CollapsibleSectionTone;
  /**
   * Уровень узла — метка на кнопке заголовка (`data-pp-level`) и на самой плашке
   * (`data-pp-tile`).
   *
   * Нужна для проверки на живом клиенте: заливка видна глазом, но «какой фон у
   * плашки года» проверяется по МАРКЕРУ, а не по картинке.
   */
  dataLevel?: string;
}) {
  const [open, setOpen] = useState(props.defaultOpen === true);
  const tone = props.tone;
  return (
    <div
      // Заливка — на всей плашке, а не только на заголовке (заказ владельца
      // 09.12.2026: «обводка плохо видна, нужна заливка всей плашки»). Заголовок
      // внутри прозрачный — иначе плашка выглядела бы полосатой.
      data-pp-tile={props.dataLevel}
      style={{
        border: '1px solid var(--border, #e5e7eb)',
        borderRadius: 10,
        overflow: 'hidden',
        ...(tone ? { borderColor: tone.border, background: tone.background, color: tone.text } : {}),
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
          background: 'transparent',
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
              // На залитой плашке бейдж — полупрозрачная подложка того же текста:
              // и на тёмной градации, и на светлой он остаётся читаемым.
              background: tone ? (tone.badge ?? 'rgba(255, 255, 255, 0.22)') : 'var(--card-panel-bg, #eff6ff)',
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
