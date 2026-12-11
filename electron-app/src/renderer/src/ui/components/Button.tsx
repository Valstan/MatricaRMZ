import React from 'react';

type ButtonTone = 'success' | 'info' | 'warn' | 'danger' | 'neutral';

export const Button = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'outline' | 'ai'; tone?: ButtonTone; size?: 'sm' | 'md' | 'lg' }
>(function Button(props, ref) {
  const variant = props.variant === 'outline' ? 'ghost' : (props.variant ?? 'primary');
  const disabled = props.disabled === true;
  const tone = props.tone;
  const size = props.size ?? 'md';
  const sizeStyle: React.CSSProperties =
    size === 'sm'
      ? { padding: 'var(--ui-button-sm-padding, 4px 8px)', minHeight: 'var(--ui-button-sm-height, 26px)', fontSize: 'var(--ui-button-sm-font-size, 12px)' }
      : size === 'lg'
        ? { padding: 'var(--ui-button-lg-padding, 8px 12px)', minHeight: 'var(--ui-button-lg-height, 34px)', fontSize: 'var(--ui-button-lg-font-size, 14px)' }
        : { padding: 'var(--ui-button-md-padding, 5px 9px)', minHeight: 'var(--ui-button-md-height, 28px)', fontSize: 'var(--ui-button-md-font-size, 13px)' };
  const toneStyle: React.CSSProperties | null = tone
    ? {
        background: `var(--tone-${tone}-bg)`,
        border: `1px solid var(--tone-${tone}-border)`,
        color: `var(--tone-${tone}-text)`,
        boxShadow: disabled ? 'none' : 'var(--button-primary-shadow)',
      }
    : null;
  // Вариант «ai» — кнопка «ИИваныча»: сплошной розовый без окантовки (заказ
  // владельца 10.12.2026). Цвет берётся из токенов темы, а не из акцента
  // гаммы: кнопка должна выделяться при любой палитре.
  const style: React.CSSProperties =
    variant === 'ai'
      ? {
          ...sizeStyle,
          border: 'none',
          borderRadius: 'var(--ui-radius-sm)',
          background: 'var(--ai-button-bg)',
          color: 'var(--ai-button-text)',
          cursor: disabled ? 'not-allowed' : 'pointer',
          fontWeight: 700,
          lineHeight: 1.2,
          boxShadow: disabled ? 'none' : 'var(--ai-button-shadow)',
          opacity: disabled ? 0.55 : 1,
        }
      : variant === 'primary'
        ? {
            ...sizeStyle,
            border: '1px solid var(--button-primary-border)',
            borderRadius: 'var(--ui-radius-sm)',
            background: 'var(--button-primary-bg)',
            color: 'var(--button-primary-text)',
            cursor: disabled ? 'not-allowed' : 'pointer',
            fontWeight: 700,
            lineHeight: 1.2,
            boxShadow: disabled ? 'none' : 'var(--button-primary-shadow)',
            opacity: disabled ? 0.55 : 1,
          }
        : {
            ...sizeStyle,
            border: '1px solid var(--button-ghost-border)',
            borderRadius: 'var(--ui-radius-sm)',
            background: 'var(--button-ghost-bg)',
            color: 'var(--button-ghost-text)',
            cursor: disabled ? 'not-allowed' : 'pointer',
            fontWeight: 650,
            lineHeight: 1.2,
            boxShadow: disabled ? 'none' : 'var(--button-ghost-shadow)',
            opacity: disabled ? 0.55 : 1,
          };

  const className = ['ui-button', props.className].filter(Boolean).join(' ');

  return <button {...props} ref={ref} className={className} style={{ ...style, ...(toneStyle ?? {}), ...(props.style ?? {}) }} />;
});


