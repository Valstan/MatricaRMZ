import React, { useEffect } from 'react';

import { PopupLayer, usePointPopup } from './PopupLayer.js';

export type ListContextMenuItem = {
  id: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
};

/**
 * Контекстное меню строки списка (правая кнопка мыши; на тач-планшете — долгое
 * нажатие).
 *
 * Место считает ОБЩИЙ механизм клиента (`PopupLayer` → `usePointPopup`): меню
 * привязано к точке щелчка, меряется в своей раскладке и целиком помещается в
 * окно — при нехватке места справа сдвигается влево, при нехватке места снизу
 * переворачивается вверх, а при нехватке высоты прокручивается внутри.
 */
export function ListContextMenu(props: {
  x: number;
  y: number;
  items: ListContextMenuItem[];
  onClose: () => void;
}) {
  const popup = usePointPopup(true, { x: props.x, y: props.y });

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && popup.node?.contains(target)) return;
      props.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('mousedown', onDocDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [props, popup.node]);

  // Портал в body: меню строки списка живёт внутри вкладки, липких шапок и
  // прокручиваемых обёрток — там свой `z-index` его не поднимает (см. PopupLayer).
  return (
    <PopupLayer>
      <div
        ref={popup.ref}
        data-list-context-menu="true"
        style={{
          ...popup.style,
          minWidth: 240,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          boxShadow: 'var(--chat-menu-shadow)',
          padding: 6,
          // Потолок высоты приходит от механизма (по высоте окна) — лишнее прокручивается
          // внутри меню, а не обрезается краем экрана.
          overflowY: 'auto',
        }}
      >
        {props.items.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              item.onClick();
              props.onClose();
            }}
            style={{
              width: '100%',
              textAlign: 'left',
              border: '1px solid transparent',
              background: 'transparent',
              color: item.danger ? 'var(--danger)' : 'var(--text)',
              padding: '8px 10px',
              cursor: item.disabled ? 'default' : 'pointer',
              opacity: item.disabled ? 0.55 : 1,
              fontSize: 13,
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </PopupLayer>
  );
}
