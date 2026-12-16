import { useEffect, useState } from 'react';

import {
  fileTransferTotals,
  isFileTransferActive,
  type FileTransferProgress,
} from '@matricarmz/shared';

import { useFileTransfers } from '../hooks/useFileTransfers';
import { expandFileTransferWindow, useFileTransferWindowMode } from '../hooks/fileTransferWindowStore';

/**
 * Узкая полоса прогресса внизу окна программы — СВЁРНУТОЕ окно прогресса.
 *
 * ЗАЧЕМ (владелец 15.12.2026): «по щелчку окно прогресса сворачивалось вниз окна
 * программы, и там показывало узкую полосу прогресса с общим прогрессом закачки всех
 * файлов и количеством цифрой сколько файлов сейчас одновременно закачиваются, и
 * кнопка чтобы обратно в нормальное окно развернуть».
 *
 * ПОЧЕМУ ПОЛОСА НЕ МЕШАЕТ. Она не накладка: это последний элемент колонки оболочки
 * (`.v3-shell`), поэтому она занимает СВОЮ высоту, а содержимое вкладки просто
 * становится на неё меньше. Ничего не перекрывается, клики по содержимому проходят
 * насквозь, фокус полоса не забирает (нет автофокуса, единственная кнопка — по
 * нажатию оператора).
 *
 * ЧЕСТНОСТЬ. Общий процент есть только когда объём известен у ВСЕХ передач; иначе —
 * «крутилка», а не выдуманные нули. Счётчик одновременных загрузок всегда точен.
 */
const FINISHED_KEEP_MS = 4000;

function isVisible(t: FileTransferProgress, now: number): boolean {
  if (isFileTransferActive(t)) return true;
  return now - t.updatedAt < FINISHED_KEEP_MS;
}

export function FileTransferProgressBar(props: { onExpand?: () => void }) {
  const { transfers } = useFileTransfers();
  const [now, setNow] = useState(() => Date.now());
  const mode = useFileTransferWindowMode();

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Развёрнутое окно — значит, полоса не нужна: одно и то же дважды не показываем.
  if (mode !== 'collapsed') return null;

  const visible = transfers.filter((t) => isVisible(t, now));
  if (visible.length === 0) return null;

  const totals = fileTransferTotals(visible);
  const label = totals.active > 0 ? 'Загрузка файлов' : 'Передача файлов завершена';

  return (
    <div className="v3-file-progress-bar" data-file-progress-bar="true" role="status" aria-live="polite">
      <span className="v3-file-progress-bar-label">{label}</span>
      <div className="v3-file-progress-bar-track">
        {totals.percent != null ? (
          <div
            className="v3-file-progress-bar-fill"
            data-file-progress-percent={String(totals.percent)}
            style={{ width: `${Math.max(2, totals.percent)}%` }}
          />
        ) : (
          <div className="v3-file-progress-bar-indeterminate" />
        )}
      </div>
      <span className="v3-file-progress-bar-pct">
        {totals.percent != null ? `${totals.percent}%` : '—'}
      </span>
      {/* Счётчик одновременных загрузок — цифрой (владелец 15.12.2026). */}
      <span
        className="v3-file-progress-bar-count"
        data-file-progress-active-count={String(totals.active)}
        title="Сколько файлов качается прямо сейчас"
      >
        качаются: <b>{totals.active}</b>
      </span>
      <button
        type="button"
        className="v3-file-progress-bar-expand"
        data-file-progress-expand="true"
        title="Развернуть окно прогресса"
        aria-label="Развернуть окно прогресса"
        onClick={() => {
          expandFileTransferWindow();
          props.onExpand?.();
        }}
      >
        ⌃ Развернуть
      </button>
      <style>{`
        @keyframes mx-file-progress-bar-indeterminate {
          0% { margin-left: -35%; }
          100% { margin-left: 100%; }
        }
      `}</style>
    </div>
  );
}
