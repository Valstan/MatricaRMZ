import { useEffect, useState } from 'react';

import {
  fileTransferPercent,
  fileTransferPhaseLabel,
  formatFileSize,
  isFileTransferActive,
  transfersForScope,
  type FileTransferProgress,
} from '@matricarmz/shared';

import { useFileTransfers } from '../hooks/useFileTransfers';

/**
 * Окно прогресса передачи файлов — В ПАНЕЛИ ВКЛАДКИ, из которой вызвана передача.
 *
 * ЗАЧЕМ ИНАЧЕ. Прежде полоса жила в углу окна приложения и была видна на любом
 * экране: оператор работал в «Списке двигателей», а ему поверх карточки сыпались
 * плашки загрузки, начатой в «Поиске по файлам» (владелец 10.12.2026). Теперь:
 * 1. полоса видна ТОЛЬКО в той вкладке, из которой пошла передача (`scope`);
 * 2. полоса стоит ПО ЦЕНТРУ видимой области этой вкладки — окно может быть не на
 *    весь экран, и оператор, который сам добавляет файлы, обязан заметить начало
 *    загрузки (иначе он решит, что ничего не происходит, и начнёт заново).
 *
 * Окно НЕ блокирует работу: подложка и карточка не перехватывают клики — оператор
 * может уйти в другие дела, пока файл летит.
 */
const FINISHED_KEEP_MS = 4000;

function isVisible(t: FileTransferProgress, now: number): boolean {
  if (isFileTransferActive(t)) return true;
  return now - t.updatedAt < FINISHED_KEEP_MS;
}

/** Заголовок окна — по тому, что сейчас летит. */
function dialogTitle(items: readonly FileTransferProgress[]): string {
  const uploads = items.filter((t) => t.direction === 'upload').length;
  const downloads = items.length - uploads;
  if (uploads > 0 && downloads > 0) return 'Передача файлов';
  if (downloads > 0) return 'Скачивание файлов';
  return 'Загрузка файлов';
}

export function FileTransferProgressPanel(props: { scope?: string | null }) {
  const { transfers } = useFileTransfers();
  const [now, setNow] = useState(() => Date.now());
  const scope = props.scope ?? null;

  useEffect(() => {
    // Раз в секунду пересчитываем «пора спрятать завершённое» — иначе готовая
    // передача висела бы на экране до перерисовки.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const visible = transfersForScope(transfers, scope).filter((t) => isVisible(t, now));
  if (visible.length === 0) return null;

  return (
    <div
      data-file-progress-panel="true"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 3600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        // Окно не мешает работать: клики проходят насквозь.
        pointerEvents: 'none',
      }}
    >
      <style>{`
        @keyframes mx-file-progress-indeterminate {
          0% { margin-left: -35%; }
          100% { margin-left: 100%; }
        }
      `}</style>
      {/* Затемнение — окно заметно, но работать можно: подложка не ловит клики. */}
      <div
        data-file-progress-backdrop="true"
        style={{ position: 'absolute', inset: 0, background: 'rgba(15, 23, 42, 0.25)' }}
      />
      <div
        data-file-progress-dialog="true"
        role="status"
        aria-live="polite"
        style={{
          position: 'relative',
          width: 'min(460px, calc(100% - 32px))',
          maxHeight: '80%',
          overflow: 'auto',
          background: '#111827',
          color: '#f9fafb',
          borderRadius: 14,
          padding: '14px 16px',
          boxShadow: '0 18px 48px rgba(15, 23, 42, 0.45)',
          fontSize: 13,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <strong style={{ fontSize: 14 }}>{dialogTitle(visible)}</strong>
          <span style={{ color: '#cbd5f5', fontSize: 12 }}>
            {visible.length === 1 ? 'файл' : `файлов: ${visible.length}`}
          </span>
        </div>
        {visible.map((t) => {
          const pct = fileTransferPercent(t);
          const active = isFileTransferActive(t);
          const failed = t.phase === 'error';
          return (
            <div
              key={t.id}
              data-file-progress-row="true"
              data-phase={t.phase}
              style={{
                borderRadius: 10,
                padding: '8px 10px',
                background: 'rgba(255,255,255,0.06)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span aria-hidden="true" style={{ fontSize: 15 }}>
                  {t.direction === 'upload' ? '↑' : '↓'}
                </span>
                <span
                  style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  title={t.fileName}
                >
                  {t.fileName}
                </span>
                <span style={{ color: failed ? '#fca5a5' : '#cbd5f5', whiteSpace: 'nowrap' }}>
                  {failed ? 'Ошибка' : pct != null ? `${pct}%` : fileTransferPhaseLabel(t)}
                </span>
              </div>
              <div
                style={{
                  marginTop: 6,
                  height: 6,
                  borderRadius: 3,
                  background: 'rgba(255,255,255,0.18)',
                  overflow: 'hidden',
                  position: 'relative',
                }}
              >
                {pct != null ? (
                  <div
                    style={{
                      width: `${Math.max(2, pct)}%`,
                      height: '100%',
                      background: failed ? '#ef4444' : active ? '#60a5fa' : '#34d399',
                      transition: 'width 120ms linear',
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: '35%',
                      height: '100%',
                      background: '#60a5fa',
                      animation: 'mx-file-progress-indeterminate 1.2s linear infinite',
                    }}
                  />
                )}
              </div>
              <div style={{ marginTop: 5, color: '#cbd5f5', fontSize: 12 }}>
                {failed
                  ? String(t.error ?? 'не удалось передать файл')
                  : `${fileTransferPhaseLabel(t)} · ${formatFileSize(t.bytesDone)}${
                      t.bytesTotal ? ` / ${formatFileSize(t.bytesTotal)}` : ''
                    }`}
              </div>
            </div>
          );
        })}
        <div style={{ color: '#94a3b8', fontSize: 11 }}>
          Прогресс виден в этой вкладке — в других вкладках программы его нет.
        </div>
      </div>
    </div>
  );
}
