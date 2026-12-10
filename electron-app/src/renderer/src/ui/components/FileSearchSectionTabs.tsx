import React from 'react';

/**
 * Плашки разделов модуля «Поиск по файлам» — рядом на всю ширину.
 *
 * ЗАЧЕМ (владелец 10.12.2026): разделы модуля шли друг за другом вертикальным
 * стеком, и до нужного приходилось прокручивать. Плашки переносятся по строкам
 * (`flex-wrap`), сколько помещается — столько и в ряд: ничего не обрезается, и у
 * самой полосы нет своей вертикальной прокрутки.
 *
 * Плашка — переключатель: щёлкнул — раздел открыт и подсвечен. Активная плашка
 * залита, чтобы оператор видел, где он сейчас.
 */

export type FileSearchSectionId = 'files' | 'folders' | 'query' | 'results';

export type FileSearchSectionSpec = {
  id: FileSearchSectionId;
  label: string;
  hint: string;
};

export function FileSearchSectionTabs(props: {
  sections: readonly FileSearchSectionSpec[];
  active: FileSearchSectionId;
  onSelect: (id: FileSearchSectionId) => void;
}) {
  return (
    <div
      data-file-search-sections="true"
      role="tablist"
      aria-label="Разделы модуля «Поиск по файлам»"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        width: '100%',
        minWidth: 0,
      }}
    >
      {props.sections.map((section) => {
        const active = section.id === props.active;
        return (
          <button
            key={section.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-file-search-section={section.id}
            data-active={active ? '1' : undefined}
            onClick={() => props.onSelect(section.id)}
            title={section.hint}
            style={{
              flex: '1 1 150px',
              minWidth: 0,
              maxWidth: '100%',
              padding: '8px 12px',
              borderRadius: 10,
              border: `1px solid ${active ? 'var(--button-primary-bg, #2563eb)' : 'var(--input-border, #cbd5e1)'}`,
              background: active ? 'var(--button-primary-bg, #2563eb)' : 'var(--surface-2, #f3f4f6)',
              color: active ? '#fff' : 'var(--text, inherit)',
              fontSize: 13,
              fontWeight: active ? 700 : 600,
              textAlign: 'center',
              cursor: 'pointer',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {section.label}
          </button>
        );
      })}
    </div>
  );
}
