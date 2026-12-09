// Окно умного переноса данных двигателей (голосовое владельца 09.12.2026).
//
// Что видит оператор: что программа нашла в файлах, что она уже перенесла и
// что осталось решить ему. Каждый вопрос показывает ИСТОК (файл, путь, лист,
// строка, столбец, значение) и ЦЕЛЬ (поле карточки и его текущее значение) —
// как просил владелец: «показать источник и цель, предложить варианты и
// спросить, можно ли так сделать». Запись в карточку происходит ТОЛЬКО после
// подтверждения здесь.
//
// Диск здесь не читается: всё приходит из главного процесса (там, где идёт
// перенос), renderer только показывает и спрашивает.

import React, { useCallback, useEffect, useState } from 'react';

import {
  ENGINE_DATA_IMPORT_TARGETS,
  type EngineDataImportQuestion,
  type EngineDataImportReport,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { SectionCard } from './SectionCard.js';
import { formatMoscowDateTime } from '../utils/dateUtils.js';

/** Один вопрос оператору: источник, цель и кнопки решения. */
function QuestionCard(props: {
  question: EngineDataImportQuestion;
  busy: boolean;
  onAnswer: (question: EngineDataImportQuestion, decision: 'write' | 'skip', fieldCode: string) => void;
}) {
  const { question, busy, onAnswer } = props;
  const [fieldCode, setFieldCode] = useState(question.fieldCode ?? '');

  useEffect(() => {
    setFieldCode(question.fieldCode ?? '');
  }, [question.fieldCode, question.id]);

  return (
    <div
      data-data-import-question=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 0',
        borderTop: '1px solid var(--input-border)',
      }}
    >
      {/* ИСТОК: откуда взялись данные. */}
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        Источник: <strong style={{ color: 'var(--text, inherit)' }}>{question.sourceName}</strong>
        {question.sourcePath ? ` · ${question.sourcePath}` : ''}
        {question.sheetName ? ` · лист «${question.sheetName}»` : ''} · строка {question.rowNumber}
        {question.columnHeader ? ` · столбец «${question.columnHeader}»` : ''}
      </div>
      <div style={{ fontSize: 13 }}>
        Значение из файла: <strong>{question.newValue}</strong>
      </div>

      {/* ЦЕЛЬ: в какое поле карточки программа собирается его записать. */}
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        Цель: {question.fieldLabel ? `поле «${question.fieldLabel}»` : 'поле не определено'} · в карточке сейчас:{' '}
        {question.currentValue ?? 'пусто'}
      </div>
      <div style={{ fontSize: 12 }}>Сомнение: {question.doubtText}</div>
      {question.aiAdvice ? (
        <div style={{ fontSize: 12 }}>
          Нейросеть: {question.aiAdvice.reason}
          {question.aiAdvice.fieldCode ? ` (поле «${question.aiAdvice.fieldCode}»)` : ''}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Нейросеть совет не дала — решаете вы.
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          value={fieldCode}
          onChange={(e) => setFieldCode(e.target.value)}
          disabled={busy}
          style={{ minWidth: 220 }}
          aria-label="Поле карточки для записи"
        >
          <option value="">— выберите поле карточки —</option>
          {ENGINE_DATA_IMPORT_TARGETS.map((target) => (
            <option key={target.code} value={target.code}>
              {target.label}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          disabled={busy || !fieldCode}
          onClick={() => onAnswer(question, 'write', fieldCode)}
        >
          Записать в карточку
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => onAnswer(question, 'skip', fieldCode)}>
          Не записывать
        </Button>
      </div>
    </div>
  );
}

/**
 * Панель умного переноса.
 *
 * Сама ничего не переносит: перенос живёт в главном процессе (по расписанию и
 * по кнопке), здесь — его итог и решение оператора по спорным случаям.
 */
export function EngineDataImportPanel() {
  const [report, setReport] = useState<EngineDataImportReport | null>(null);
  const [questions, setQuestions] = useState<EngineDataImportQuestion[]>([]);
  const [running, setRunning] = useState(false);
  const [lastStartedAt, setLastStartedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const res = await window.matrica.fileSearch.dataImport.report().catch((e) => ({
      ok: false as const,
      error: String(e),
    }));
    if (res.ok) {
      setReport(res.report);
      setQuestions(res.questions ?? []);
    }
    const st = await window.matrica.fileSearch.dataImport.status().catch(() => null);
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
    setNotice('');
    try {
      const res = await window.matrica.fileSearch.dataImport.run().catch((e) => ({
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

  async function answer(question: EngineDataImportQuestion, decision: 'write' | 'skip', fieldCode: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await window.matrica.fileSearch.dataImport
        .answer({ questionId: question.id, decision, fieldCode })
        .catch((e) => ({ ok: false as const, error: String(e) }));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNotice(res.message);
    } finally {
      setBusy(false);
      void load();
    }
  }

  return (
    <SectionCard title="Умный перенос данных двигателей">
      <div style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>
        Программа сама читает добавленные книги с данными по двигателям, сверяет их с карточками и
        переносит недостающее. Однозначное она переносит сама; спорное сначала спрашивает нейросеть, а
        если сомнение осталось — у вас: ниже показан источник и поле карточки. Содержимое файлов не
        кэшируется: каждый проход читает их заново.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button variant="outline" onClick={() => void runNow()} disabled={busy || running}>
          Перенести сейчас
        </Button>
        <span style={{ color: 'var(--muted)', fontSize: 12 }}>
          {running
            ? 'Идёт перенос…'
            : lastStartedAt > 0
              ? `Последний проход: ${formatMoscowDateTime(lastStartedAt)}`
              : 'Проходов ещё не было'}
        </span>
      </div>
      {error ? (
        <div style={{ color: 'var(--danger, #b00)', fontSize: 12, marginBottom: 8 }}>{error}</div>
      ) : null}
      {notice ? (
        <div style={{ color: 'var(--success, #070)', fontSize: 12, marginBottom: 8 }}>{notice}</div>
      ) : null}

      {questions.length > 0 ? (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
            Ждут вашего решения: {questions.length}
          </div>
          {questions.map((question) => (
            <QuestionCard key={question.id} question={question} busy={busy} onAnswer={answer} />
          ))}
        </div>
      ) : null}

      {report ? (
        <div data-data-import-report="">
          <div style={{ fontSize: 13, marginBottom: 6 }}>
            Источников прочитано: {report.sourcesScanned} · строк разобрано: {report.rowsParsed} ·
            двигателей сопоставлено: {report.enginesMatched} · расхождений: {report.gapsFound} · перенесено:{' '}
            {report.applied}
            {report.aiConsulted > 0 ? ` · спросили нейросеть: ${report.aiConsulted}` : ''}
          </div>
          {report.notes.length > 0 ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
              {report.notes.join('; ')}
            </div>
          ) : null}
          {report.appliedList.length > 0 ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Перенесено</div>
              {report.appliedList.map((item, i) => (
                <div
                  key={`applied-${i}`}
                  data-data-import-applied=""
                  style={{ fontSize: 12, padding: '4px 0', borderTop: '1px solid var(--input-border)' }}
                >
                  {item.engineNumber} · «{item.fieldLabel}» = {item.value} · из «{item.sourceName}», строка{' '}
                  {item.rowNumber} ·{' '}
                  {item.decidedBy === 'rule' ? 'решено правилом' : item.decidedBy === 'ai' ? 'решено нейросетью' : 'подтверждено вами'}
                </div>
              ))}
            </div>
          ) : null}
          {report.skipped.length > 0 ? (
            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Пропущено — с какой причиной</div>
              {report.skipped.map((item, i) => (
                <div
                  key={`skipped-${i}`}
                  data-data-import-skipped=""
                  style={{ fontSize: 12, padding: '4px 0', borderTop: '1px solid var(--input-border)' }}
                >
                  {item.engineNumber} · «{item.columnHeader}» = {item.newValue} · из «{item.sourceName}», строка{' '}
                  {item.rowNumber} · {item.detail}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Отчёта пока нет — перенос ещё не проходил.
        </div>
      )}
    </SectionCard>
  );
}
