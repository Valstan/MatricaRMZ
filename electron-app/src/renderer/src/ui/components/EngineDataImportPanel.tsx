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
  engineDataImportKindChoices,
  engineDataImportProgressFromReport,
  formatEngineDataImportLastEngine,
  formatEngineDataImportStats,
  type ContractKind,
  type EngineDataImportProgress,
  type EngineDataImportQuestion,
  type EngineDataImportReport,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { SectionCard } from './SectionCard.js';
import { formatMoscowDateTime } from '../utils/dateUtils.js';

/**
 * Вопрос о ЗАВЕДЕНИИ карточки: двигателя в программе нет.
 *
 * Отдельный вид вопроса: показываем источник (файл, лист, строка), номер
 * двигателя и перечень полей, которые поедут в новую карточку, и предлагаем
 * выбрать вид — без вида карточку завести нельзя (гейт владельца).
 */
function CreateCardQuestion(props: {
  question: EngineDataImportQuestion;
  busy: boolean;
  onAnswer: (
    question: EngineDataImportQuestion,
    decision: 'write' | 'skip',
    fieldCode: string,
    kind?: ContractKind,
  ) => void;
}) {
  const { question, busy, onAnswer } = props;
  const [kind, setKind] = useState<ContractKind | ''>('');

  useEffect(() => {
    setKind('');
  }, [question.id]);

  return (
    <div
      data-data-import-create=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 0',
        borderTop: '1px solid var(--input-border)',
      }}
    >
      <div style={{ fontSize: 13 }}>
        Двигателя <strong>{question.engineNumber}</strong> в программе нет — карточка будет заведена.
      </div>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        Источник: <strong style={{ color: 'var(--text, inherit)' }}>{question.sourceName}</strong>
        {question.sourcePath ? ` · ${question.sourcePath}` : ''}
        {question.sheetName ? ` · лист «${question.sheetName}»` : ''} · строка {question.rowNumber}
      </div>
      {question.plannedFields.length > 0 ? (
        <div style={{ fontSize: 12 }}>
          Запишутся в карточку:{' '}
          {question.plannedFields.map((field) => `${field.label} = ${field.value}`).join('; ')}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Однозначных полей в строке нет — карточка будет заведена пустой.
        </div>
      )}
      <div style={{ fontSize: 12 }}>Сомнение: {question.doubtText}</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {engineDataImportKindChoices().map((choice) => (
          <Button
            key={choice.id}
            variant={kind === choice.id ? 'primary' : 'outline'}
            disabled={busy}
            onClick={() => setKind(choice.id)}
          >
            {choice.label}
          </Button>
        ))}
        <Button
          variant="outline"
          disabled={busy || !kind}
          onClick={() => onAnswer(question, 'write', '', kind || undefined)}
        >
          Завести карточку
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => onAnswer(question, 'skip', '')}>
          Не заводить
        </Button>
      </div>
    </div>
  );
}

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
          Нейросеть: {question.aiAdvice.whatItIs ? `${question.aiAdvice.whatItIs}. ` : ''}
          {question.aiAdvice.reason}
          {question.aiAdvice.fieldCode ? ` (поле «${question.aiAdvice.fieldCode}»)` : ''}
          {question.aiAdvice.shouldEnter === false ? ' · вносить не нужно' : ''}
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
export function EngineDataImportPanel(props: { embedded?: boolean }) {
  const [report, setReport] = useState<EngineDataImportReport | null>(null);
  const [questions, setQuestions] = useState<EngineDataImportQuestion[]>([]);
  const [running, setRunning] = useState(false);
  const [lastStartedAt, setLastStartedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /**
   * Снимок хода переноса — что модуль реально сделал.
   *
   * Живой: обновляется по событию из главного процесса, пока идёт проход
   * (в т.ч. фоновый, по расписанию). Из него же берутся обе строки
   * индикации, поэтому они не могут разойтись с тем, что модуль сделал.
   */
  const [progress, setProgress] = useState<EngineDataImportProgress | null>(null);

  /**
   * Что показываем в индикации.
   *
   * Живой снимок — пока идёт проход (или он шёл в фоне). Если снимка нет
   * (например, программу перезапустили, а проходов в этой сессии ещё не было),
   * берём последний сохранённый отчёт: числа те же — из отчёта, — поэтому
   * оператор видит итог последнего прохода, а не пустоту.
   */
  const shownProgress: EngineDataImportProgress | null =
    progress ?? (report ? engineDataImportProgressFromReport(report, false) : null);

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
    // Текущее состояние хода — в т.ч. если проход шёл в фоне и оператор
    // открыл панель уже после его начала: подписка ниже даст только будущее,
    // а этот запрос — и то, что уже сделано.
    const pr = await window.matrica.fileSearch.dataImport.progress().catch(() => null);
    if (pr?.ok) setProgress(pr.progress ?? null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Живое обновление индикации: главный процесс шлёт снимок по ходу прохода.
  useEffect(() => {
    const off = window.matrica.fileSearch.dataImport.onProgress((next) => {
      if (next) setProgress(next);
    });
    return off;
  }, []);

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

  async function answer(
    question: EngineDataImportQuestion,
    decision: 'write' | 'skip',
    fieldCode: string,
    kind?: ContractKind,
  ) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await window.matrica.fileSearch.dataImport
        .answer({ questionId: question.id, decision, fieldCode, kind })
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

  const body = (
    <>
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

      {/*
        ИНДИКАЦИЯ: две строки о том, что модуль РЕАЛЬНО сделал.
        Первая — количественная сводка (файлы, строки, найдено, создано,
        добавлено полей). Вторая — последний обработанный двигатель и что в
        него добавили, чтобы оператор мог сходить и посмотреть карточку
        глазами. Обе строятся из снимка хода, который приходит из отчёта
        модуля, — значит числа здесь не выдуманы.
      */}
      {shownProgress ? (
        <div data-data-import-progress="" style={{ marginBottom: 10 }}>
          <div data-data-import-stats="" style={{ fontSize: 13, marginBottom: 2 }}>
            {formatEngineDataImportStats(shownProgress)}
          </div>
          {formatEngineDataImportLastEngine(shownProgress) ? (
            <div data-data-import-last-engine="" style={{ fontSize: 12, color: 'var(--muted)' }}>
              {formatEngineDataImportLastEngine(shownProgress)}
            </div>
          ) : null}
        </div>
      ) : null}

      {questions.length > 0 ? (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
            Ждут вашего решения: {questions.length}
          </div>
          {questions.map((question) =>
            question.createCard ? (
              <CreateCardQuestion key={question.id} question={question} busy={busy} onAnswer={answer} />
            ) : (
              <QuestionCard key={question.id} question={question} busy={busy} onAnswer={answer} />
            ),
          )}
        </div>
      ) : null}

      {report ? (
        <div data-data-import-report="">
          {/*
            Счётчиков здесь больше нет: они вынесены в строку индикации выше
            (одна строка вместо двух одинаковых) — иначе оператор читает одно
            и то же дважды.
          */}
          {report.notes.length > 0 ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
              {report.notes.join('; ')}
            </div>
          ) : null}
          {report.createdList.length > 0 ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Заведены карточки</div>
              {report.createdList.map((item, i) => (
                <div
                  key={`created-${i}`}
                  data-data-import-created=""
                  style={{ fontSize: 12, padding: '4px 0', borderTop: '1px solid var(--input-border)' }}
                >
                  {item.engineNumber} · вид {item.kind === 'military' ? 'ГОЗ' : 'гражданский'} ·{' '}
                  {item.fields.length > 0
                    ? item.fields.map((field) => `${field.label} = ${field.value}`).join('; ')
                    : 'без полей'}{' '}
                  · из «{item.sourceName}», строка {item.rowNumber} ·{' '}
                  {item.decidedBy === 'rule' ? 'вид из файла' : 'вид выбрал оператор'}
                </div>
              ))}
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
    </>
  );

  // `embedded` — вписать без своей карточки: в модуле «Поиск по файлам» оба
  // автоматических дела живут в общем блоке «Автоматические дела», и карточка
  // в карточке смотрелась бы кашей (владелец 10.12.2026).
  if (props.embedded === true) {
    return (
      <div data-engine-data-import-panel="true">
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Умный перенос данных двигателей</div>
        {body}
      </div>
    );
  }

  return <SectionCard title="Умный перенос данных двигателей">{body}</SectionCard>;
}
