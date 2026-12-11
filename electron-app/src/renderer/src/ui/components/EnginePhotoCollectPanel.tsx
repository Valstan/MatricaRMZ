// Отчёт автосбора фотографий двигателей (промт КАРМАНА #279).
//
// Экран показывает ровно то, о чём просил промт: сколько папок и фотографий
// собрано, что пропущено и с какой причиной, что спросили у нейросети и какое
// решение принято. Сбор идёт тихо и в фоне — этот экран только показывает его
// итог и даёт кнопку «Собрать сейчас».
//
// Диск здесь не читается: отчёт приходит из главного процесса (там, где идёт
// сбор), renderer только показывает числа и тексты.

import React, { useCallback, useEffect, useState } from 'react';

import {
  enginePhotoSkipReasonText,
  type EnginePhotoCollectReport,
  type EnginePhotoCollectSkip,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { SectionCard } from './SectionCard.js';
import { formatMoscowDateTime } from '../utils/dateUtils.js';

/** Строка пропущенной находки: папка, причина и подробности. */
function SkipRow(props: { item: EnginePhotoCollectSkip }) {
  const { item } = props;
  return (
    <div
      data-photo-collect-skip=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        padding: '6px 0',
        borderTop: '1px solid var(--input-border)',
      }}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 600 }}>{item.folderName}</span>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{enginePhotoSkipReasonText(item.reason)}</span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--muted)', wordBreak: 'break-word' }}>{item.detail}</div>
      {item.candidates.length > 0 ? (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Кандидаты: {item.candidates.map((c) => c.engineNumber).join(', ')}
        </div>
      ) : null}
      {item.advice ? (
        <div style={{ fontSize: 12 }}>
          Спросили нейросеть: {item.advice.reason}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Панель отчёта автосбора.
 *
 * Сама ничего не собирает по таймеру и не пишет в карточки: сбор живёт в
 * главном процессе (по расписанию и по кнопке), здесь — только его итог.
 *
 * `embedded` — вписать без своей карточки (в блок «Автоматические дела» модуля
 * «Поиск по файлам», владелец 10.12.2026): карточка в карточке смотрится кашей.
 */
export function EnginePhotoCollectPanel(props: { embedded?: boolean }) {
  const [report, setReport] = useState<EnginePhotoCollectReport | null>(null);
  const [running, setRunning] = useState(false);
  const [lastStartedAt, setLastStartedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const res = await window.matrica.fileSearch.photoCollect.report().catch((e) => ({
      ok: false as const,
      error: String(e),
    }));
    if (res.ok) setReport(res.report);
    const st = await window.matrica.fileSearch.photoCollect.status().catch(() => null);
    if (st?.ok) {
      setRunning(st.running);
      setLastStartedAt(st.lastStartedAt);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runNow() {
    setBusy(true);
    setError('');
    try {
      const res = await window.matrica.fileSearch.photoCollect.run().catch((e) => ({
        ok: false as const,
        error: String(e),
      }));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setReport(res.report);
    } finally {
      setBusy(false);
      void load();
    }
  }

  const body = (
    <>
      <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
        Программа сама обходит добавленные папки, берёт фотографии из папок, в имени которых есть номер
        двигателя, и кладёт их в «Фото и документы» карточки. Спорное она не угадывает: спрашивает нейросеть,
        а если совета нет — решаете вы. Сбор идёт тихо и по расписанию; на исходных папках ничего не меняется.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button variant="outline" onClick={() => void runNow()} disabled={busy || running}>
          Собрать сейчас
        </Button>
        <span style={{ color: 'var(--muted)', fontSize: 12 }}>
          {running
            ? 'Идёт сбор…'
            : lastStartedAt > 0
              ? `Последний проход: ${formatMoscowDateTime(lastStartedAt)}`
              : 'Проходов ещё не было'}
        </span>
      </div>
      {error ? (
        <div style={{ color: 'var(--danger, #b00)', fontSize: 12, marginBottom: 8 }}>{error}</div>
      ) : null}
      {report ? (
        <div data-photo-collect-report="">
          <div style={{ fontSize: 13, marginBottom: 6 }}>
            Собрано фото: {report.photosAdded} · затронуто карточек: {report.enginesTouched} · папок
            просмотрено: {report.sourcesScanned} · пропущено находок: {report.skipped.length}
            {report.aiConsulted > 0 ? ` · спросили нейросеть: ${report.aiConsulted}` : ''}
          </div>
          {report.notes.length > 0 ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
              {report.notes.join('; ')}
            </div>
          ) : null}
          {report.advised.length > 0 ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Решено по совету нейросети</div>
              {report.advised.map((item, i) => (
                <div
                  key={`advised-${i}`}
                  data-photo-collect-advised=""
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    padding: '6px 0',
                    borderTop: '1px solid var(--input-border)',
                  }}
                >
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>{item.folderName}</span>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {enginePhotoSkipReasonText(item.reason)}
                    </span>
                  </div>
                  <div style={{ fontSize: 12 }}>Спросили нейросеть: {item.advice?.reason ?? '—'}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Решение: {item.advice?.disposition ?? '—'}
                    {item.targetEngineId ? ` · фото в карточке: ${item.photosAdded}` : ''}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {report.skipped.length > 0 ? (
            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Пропущено — с какой причиной</div>
              {report.skipped.map((item, i) => (
                <SkipRow key={`skip-${i}`} item={item} />
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>Отчёта пока нет — сбор ещё не проходил.</div>
      )}
    </>
  );

  if (props.embedded === true) {
    return (
      <div data-photo-collect-panel="true">
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Автодобор фото двигателей</div>
        {body}
      </div>
    );
  }

  return <SectionCard title="Автодобор фото двигателей">{body}</SectionCard>;
}
