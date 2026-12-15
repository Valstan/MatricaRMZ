// Асинхронный AI-чат: очередь вопросов (≤5/час). Ответ пишет сервер прямым вызовом
// нейросети (D-024) — обычно за десятки секунд. После вопроса панель выдерживает
// паузу, затем сама подтягивает ответ спокойным последовательным синком.
// Вопрос можно редактировать/удалять, пока ИИваныч за него не взялся.
// Файлы — через существующий files-контур (Яндекс.Диск).
import React, { useCallback, useEffect, useMemo, useRef, useState, forwardRef, useImperativeHandle } from 'react';

import type { AiAgentContext, AiAgentEvent, AiChatLocalStatus, AiChatRequestItem, AiChatTemplate, FileRef } from '@matricarmz/shared';
import { AI_CHAT_MAX_QUESTIONS_PER_HOUR, AI_CHAT_STATUS_LABELS, aiChatEngineUnavailableLine, aiChatLocalStatusLine, formatAiChatAnswerSourceLabel, isAiChatInFlight } from '@matricarmz/shared';

import { Button } from './Button.js';
import { IvanychFigure } from './IvanychFigure.js';
import { theme } from '../theme.js';
import { formatMoscowTime } from '../utils/dateUtils.js';
import { renderMarkdown } from '../utils/markdownLite.js';
import { extractAiReportLinks, stripAiReportMarkers } from '../utils/aiReportMarkers.js';
import { useTabVisible } from '../shell/TabVisibilityContext.js';
import { ivanychWaitingText, startIvanychAnswerPolling } from './ivanychWaiting.js';

const REFRESH_IDLE_MS = 60_000;

// Чипы-подсказки: оператор забывает уточнить формат/период — тумблеры дописывают
// требования к вопросу при отправке (см. план ai-chat-ux-drafts-telemetry-2026-07, задача D).
// Группы single-select: формат ответа, объём, период. «Таблицей» — независимый тумблер.
type HintChip = { key: string; label: string; hint: string; group: 'format' | 'detail' | 'period' | 'shape' };
const HINT_CHIPS: HintChip[] = [
  { key: 'xlsx', label: '📊 Excel', hint: 'ответ приложи файлом Excel (.xlsx)', group: 'format' },
  { key: 'text', label: '📃 Текстом', hint: 'ответ дай текстом прямо в чат, без файлов', group: 'format' },
  { key: 'brief', label: 'Кратко', hint: 'ответь кратко, только итоговые цифры и факты', group: 'detail' },
  { key: 'full', label: 'Подробно', hint: 'ответь подробно, с пояснениями и методикой расчёта', group: 'detail' },
  { key: 'table', label: 'Таблицей', hint: 'оформи данные таблицей', group: 'shape' },
  { key: 'today', label: 'За сегодня', hint: 'данные за сегодня', group: 'period' },
  { key: 'week', label: 'За неделю', hint: 'данные за последние 7 дней', group: 'period' },
  { key: 'month', label: 'За месяц', hint: 'данные за последний месяц', group: 'period' },
];

/** Ключ группировки «одинаковых» вопросов для списка частых запросов. */
function normalizeQuestionKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseFileRef(json: string | null): FileRef | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && v.id ? (v as FileRef) : null;
  } catch {
    return null;
  }
}

function parseFileRefs(json: string | null): FileRef[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && x.id) as FileRef[]) : [];
  } catch {
    return [];
  }
}

function FileChip(props: { file: FileRef }) {
  return (
    <button
      onClick={() => void window.matrica.files.open({ fileId: props.file.id })}
      title={`Открыть «${props.file.name}» (${Math.round(props.file.size / 1024)} КБ)`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '2px 8px',
        borderRadius: 999,
        border: `1px solid ${theme.colors.border}`,
        background: 'transparent',
        color: theme.colors.text,
        fontSize: 12,
        cursor: 'pointer',
        maxWidth: 260,
      }}
    >
      📎
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{props.file.name}</span>
    </button>
  );
}

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} с`;
  return `${Math.floor(sec / 60)} мин ${String(sec % 60).padStart(2, '0')} с`;
}

/** Плашка «ИИваныч думает»: показывает, что вопрос дошёл и над ним работают. */
function ThinkingBanner(props: { status: 'pending' | 'processing'; sinceMs: number; completedPolls: number }) {
  const text = ivanychWaitingText(props.status, props.completedPolls);
  return (
    <div style={{ padding: '8px 10px', background: theme.colors.chatOtherBg, display: 'flex', alignItems: 'center', gap: 8 }}>
      <IvanychFigure size={26} />
      <span style={{ fontSize: 12, color: theme.colors.text }}>{text}</span>
      <span aria-hidden style={{ display: 'inline-flex', gap: 3, alignItems: 'center', color: theme.colors.muted }}>
        <i className="ivanych-thinking-dot" />
        <i className="ivanych-thinking-dot" />
        <i className="ivanych-thinking-dot" />
      </span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: theme.colors.muted }}>{formatElapsed(props.sinceMs)}</span>
    </div>
  );
}

export type AiAgentChatHandle = {
  refresh: () => void;
};

export const AiAgentChat = forwardRef<AiAgentChatHandle, {
  visible: boolean;
  context: AiAgentContext;
  lastEvent: AiAgentEvent | null;
  recentEvents?: AiAgentEvent[];
  /** Открыть готовый отчёт по маркеру [report:<id>] из ответа (этап 7, 19.08б). */
  /**
   * `opts` несёт настройки из маркера: отчёт открывается уже с отбором, который ИИваныч
   * подобрал по вопросу (период, марка, договор, заказчик).
   */
  onOpenReport?: (
    presetId: string,
    opts?: { filters?: Record<string, unknown> | null; disabled?: string[]; label?: string },
  ) => void;
  /**
   * Текст, подложенный кнопкой раздела (промт КАРМАНА #176, разрез 3).
   *
   * Оператор дописывает к нему номера (или прикладывает файл) и отправляет. Контекст
   * раздела едет именно в тексте вопроса — единственном поле, которое доезжает и до
   * сервера, и до локального агента.
   */
  prefillText?: string | null;
  /**
   * Раздел, из которого оператор открыл панель (кнопка раздела).
   *
   * Едет отдельным полем вместе с вопросом: по нему локальный агент получает описание
   * действий ИМЕННО ЭТОГО модуля и выполняет общее действие под его правами.
   */
  prefillSection?: string | null;
  /** Подложенный текст взят — окно его убирает, чтобы он не вернулся при перерисовке. */
  onPrefillConsumed?: () => void;
}>((props, ref) => {
  // props.visible — «панель отрисована», useTabVisible — «её вкладка сейчас активна».
  const tabVisible = useTabVisible();
  const active = props.visible && tabVisible;
  const [items, setItems] = useState<AiChatRequestItem[]>([]);
  const [text, setText] = useState('');
  const [attach, setAttach] = useState<{ path: string; name: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [verdictDrafts, setVerdictDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [engineReady, setEngineReady] = useState<boolean | null>(null);
  // Кто считает вопрос: этот компьютер (локальный модуль MiniMax) или сервер.
  const [localStatus, setLocalStatus] = useState<AiChatLocalStatus | null>(null);
  // Строку статуса собирает ДОМ: у панели своих слов нет (иначе правило «что видит
  // оператор» размножается по трём местам, а служебные слова доезжают до экрана).
  const localLine = useMemo(
    () =>
      localStatus
        ? aiChatLocalStatusLine(localStatus)
        : aiChatLocalStatusLine({ state: 'off', cause: null, configured: false }),
    [localStatus],
  );
  // Красная строка «ИИваныч сейчас недоступен» — только когда не ответит НИКТО:
  // серверный движок не готов И локальное звено не настроено. Правило — в домене.
  const unavailableLine = useMemo(
    () => aiChatEngineUnavailableLine({ engineReady, local: localStatus }),
    [engineReady, localStatus],
  );
  const [me, setMe] = useState<{ id: string; role: string } | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const [activeHints, setActiveHints] = useState<string[]>([]);
  const [templates, setTemplates] = useState<AiChatTemplate[]>([]);
  const [savedTemplateFor, setSavedTemplateFor] = useState<string | null>(null);
  const [completedAnswerPolls, setCompletedAnswerPolls] = useState(0);
  // Раздел, из которого пришёл вопрос: модель получает действия этого модуля.
  const [section, setSection] = useState<string | null>(null);
  // Пошаговый журнал действий агента: оператор видит, что именно сделано и что отменено.
  const [steps, setSteps] = useState<Array<{ tool: string; titleRu: string; status: string; summary: string }>>([]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    const res = await window.matrica.aiChat.list();
    if (res.ok) setItems(res.items);
    const meta = await window.matrica.aiChat.meta();
    if (meta.ok) setEngineReady(meta.ready);
    const local = await window.matrica.aiChat.localStatus();
    if (local.ok) setLocalStatus(local.status);
  }, []);

  // Ответ приезжает в реплику только синком, а авто-синк ходит раз в 5 минут —
  // пока вопрос в работе, подтягиваем сами.
  const pullAnswers = useCallback(async () => {
    await window.matrica.sync.run().catch(() => undefined);
    await refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadTemplates = useCallback(async () => {
    try {
      const r = await window.matrica.auth.uiProfileGet();
      if (r.ok) setTemplates(r.profile?.aiChatTemplates ?? []);
    } catch {
      // best-effort — шаблоны не блокируют чат
    }
  }, []);

  // Шаблоны живут в синкающемся UserUiProfile. Сервер (v3.5.0) мержит PATCH
  // per-key: шлём ТОЛЬКО свою секцию со своим штампом — гонка fetch-modify-set
  // с параллельным пушем workspace-снапшота из App больше невозможна.
  const persistTemplates = useCallback(async (next: AiChatTemplate[]) => {
    setTemplates(next);
    try {
      const now = Date.now();
      const saved = await window.matrica.auth.uiProfileSet({
        profile: { updatedAt: now, keyUpdatedAt: { aiChatTemplates: now }, aiChatTemplates: next },
      });
      if (saved.ok) setTemplates(saved.profile.aiChatTemplates ?? next);
    } catch {
      // best-effort
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    void loadTemplates();
    void window.matrica.auth.status().then((s: any) => {
      const u = s?.user;
      if (u?.id) setMe({ id: String(u.id), role: String(u.role ?? '') });
    });
  }, [active, refresh, loadTemplates]);

  const hasInFlight = useMemo(
    () => (me ? items.some((i) => i.userId === me.id && isAiChatInFlight(i.status)) : false),
    [items, me],
  );
  const inFlightKey = useMemo(
    () => (me ? items.filter((i) => i.userId === me.id && isAiChatInFlight(i.status)).map((i) => i.id).sort().join('|') : ''),
    [items, me],
  );

  useEffect(() => {
    if (!active) return;
    if (!hasInFlight) {
      const idleTimer = window.setInterval(() => {
        setNow(Date.now());
        void refresh();
      }, REFRESH_IDLE_MS);
      return () => window.clearInterval(idleTimer);
    }

    setCompletedAnswerPolls(0);
    return startIvanychAnswerPolling(pullAnswers, () => {
      setNow(Date.now());
      setCompletedAnswerPolls((value) => value + 1);
    });
  }, [active, hasInFlight, inFlightKey, pullAnswers, refresh]);

  // Секундомер оживляет плашку только локально; сетевых запросов и токенов ИИ не расходует.
  useEffect(() => {
    if (!active || !hasInFlight) return;
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(clock);
  }, [active, hasInFlight]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [items.length]);

  // Текст от кнопки раздела ложится в поле ввода: оператор дописывает номера и
  // отправляет. Взяли — окно его убирает (иначе он вернулся бы при перерисовке).
  const { prefillText, prefillSection, onPrefillConsumed } = props;
  useEffect(() => {
    const prefill = String(prefillText ?? '').trim();
    if (!prefill) return;
    setText(prefill);
    setSection(prefillSection ?? null);
    onPrefillConsumed?.();
  }, [prefillText, prefillSection, onPrefillConsumed]);

  // Шаги агента: приходят из main по каждому выполненному (или отменённом) действию.
  useEffect(() => {
    const off = window.matrica.agentActions.onStep((step: any) => {
      if (!step) return;
      setSteps((prev) => [
        ...prev.slice(-19),
        {
          tool: String(step.tool ?? ''),
          titleRu: String(step.titleRu ?? step.tool ?? ''),
          status: String(step.status ?? 'done'),
          summary: String(step.summary ?? ''),
        },
      ]);
    });
    return off;
  }, []);

  useImperativeHandle(ref, () => ({ refresh: () => void refresh() }), [refresh]);

  const isSuperadmin = (me?.role ?? '').toLowerCase() === 'superadmin';
  const myItems = useMemo(() => (me ? items.filter((i) => i.userId === me.id) : items), [items, me]);
  const foreignEscalated = useMemo(
    () => (isSuperadmin && me ? items.filter((i) => i.userId !== me.id && i.status === 'escalated') : []),
    [items, me, isSuperadmin],
  );
  const usedThisHour = useMemo(
    () => myItems.filter((i) => i.createdAt > now - 60 * 60 * 1000).length,
    [myItems, now],
  );
  const leftThisHour = Math.max(0, AI_CHAT_MAX_QUESTIONS_PER_HOUR - usedThisHour);

  // Частые запросы: только доведённые до ответа (answered) свои вопросы,
  // сгруппированные по нормализованному тексту — топ по повторам, затем по свежести.
  const frequentQuestions = useMemo(() => {
    const byKey = new Map<string, { text: string; count: number; lastAt: number }>();
    for (const i of myItems) {
      if (i.status !== 'answered') continue;
      const key = normalizeQuestionKey(i.questionText);
      if (!key) continue;
      const prev = byKey.get(key);
      if (prev) {
        prev.count += 1;
        if (i.createdAt > prev.lastAt) {
          prev.lastAt = i.createdAt;
          prev.text = i.questionText;
        }
      } else {
        byKey.set(key, { text: i.questionText, count: 1, lastAt: i.createdAt });
      }
    }
    const templateKeys = new Set(templates.map((t) => normalizeQuestionKey(t.text)));
    return [...byKey.values()]
      .filter((v) => !templateKeys.has(normalizeQuestionKey(v.text)))
      .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
      .slice(0, 7);
  }, [myItems, templates]);

  function toggleHint(chip: HintChip) {
    setActiveHints((prev) => {
      if (prev.includes(chip.key)) return prev.filter((k) => k !== chip.key);
      // группы single-select: новый чип вытесняет одногруппника
      const sameGroup = HINT_CHIPS.filter((c) => c.group === chip.group && c.group !== 'shape').map((c) => c.key);
      return [...prev.filter((k) => !sameGroup.includes(k)), chip.key];
    });
  }

  function composeQuestion(): string {
    const q = text.trim();
    if (!q) return q;
    const hints = HINT_CHIPS.filter((c) => activeHints.includes(c.key)).map((c) => c.hint);
    return hints.length ? `${q}\n\nТребования к ответу: ${hints.join('; ')}.` : q;
  }

  async function send() {
    const q = composeQuestion();
    if (!q || busy) return;
    await sendQuestion(q);
  }

  async function sendQuestion(q: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await window.matrica.aiChat.create({
        questionText: q,
        ...(attach ? { filePath: attach.path } : {}),
        ...(section ? { section } : {}),
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setText('');
      setAttach(null);
      setActiveHints([]);
      setSteps([]);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function saveAsTemplate(item: AiChatRequestItem) {
    const exists = templates.some((t) => normalizeQuestionKey(t.text) === normalizeQuestionKey(item.questionText));
    if (!exists) {
      const entry: AiChatTemplate = {
        id: item.id,
        title: item.questionText.trim().slice(0, 60),
        text: item.questionText.trim(),
        createdAt: Date.now(),
      };
      await persistTemplates([entry, ...templates].slice(0, 30));
    }
    setSavedTemplateFor(item.id);
  }

  async function removeTemplate(id: string) {
    await persistTemplates(templates.filter((t) => t.id !== id));
  }

  async function pickFile() {
    const r = await window.matrica.files.pick();
    if (r.ok && r.paths[0]) {
      const p = String(r.paths[0]);
      setAttach({ path: p, name: p.split(/[\\/]/).pop() ?? p });
    }
  }

  async function saveEdit() {
    if (!editingId) return;
    const q = editText.trim();
    if (!q) return;
    const res = await window.matrica.aiChat.update({ id: editingId, questionText: q });
    if (!res.ok) setError(res.error);
    setEditingId(null);
    await refresh();
  }

  async function removeQuestion(id: string) {
    if (!window.confirm('Удалить вопрос?')) return;
    const res = await window.matrica.aiChat.delete({ id });
    if (!res.ok) setError(res.error);
    await refresh();
  }

  async function saveVerdict(id: string) {
    const v = (verdictDrafts[id] ?? '').trim();
    if (!v) return;
    const res = await window.matrica.aiChat.setVerdict({ id, verdictText: v });
    if (!res.ok) setError(res.error);
    await refresh();
  }

  if (!props.visible) return null;

  // Обычная вкладка v3 (решение владельца 2026-08-11): чат заполняет свою панель
  // in-flow, без position:fixed. Колонка ограничена по ширине ради читаемости на
  // широких мониторах; скроллится только лента сообщений, композер прижат к низу.
  const containerStyle: React.CSSProperties = {
    height: '100%',
    width: '100%',
    maxWidth: 1000,
    margin: '0 auto',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    background: theme.colors.surface,
  };

  function renderCard(item: AiChatRequestItem, foreign: boolean) {
    const questionFile = parseFileRef(item.questionFileJson);
    const answerFiles = parseFileRefs(item.answerFilesJson);
    const editable = !foreign && item.status === 'pending';
    const isEditing = editingId === item.id;
    const answerSourceLabel = formatAiChatAnswerSourceLabel(item);
    return (
      <div
        key={item.id}
        style={{
          marginBottom: 12,
          border: `1px solid ${theme.colors.border}`,
          borderRadius: 10,
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '8px 10px', background: theme.colors.chatMineBg }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: theme.colors.muted }}>
              {foreign ? `Вопрос от ${item.username} · ` : ''}
              {formatMoscowTime(item.createdAt)}
            </span>
            <span style={{ fontSize: 11, fontWeight: 600 }}>{AI_CHAT_STATUS_LABELS[item.status]}</span>
            {editable && !isEditing && (
              /* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                 `marginLeft: 'auto'` уводил правку и удаление вопроса к правому краю. */
              <span style={{ display: 'flex', gap: 6 }}>
                <button
                  onClick={() => {
                    setEditingId(item.id);
                    setEditText(item.questionText);
                  }}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 12, color: theme.colors.muted }}
                  title="Редактировать вопрос (пока не обработан)"
                >
                  ✎
                </button>
                <button
                  onClick={() => void removeQuestion(item.id)}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 12, color: theme.colors.muted }}
                  title="Удалить вопрос"
                >
                  🗑
                </button>
              </span>
            )}
          </div>
          {isEditing ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                rows={3}
                style={{
                  width: '100%',
                  padding: '6px 8px',
                  border: '1px solid var(--input-border)',
                  background: 'var(--input-bg)',
                  color: theme.colors.text,
                  fontSize: 13,
                  resize: 'vertical',
                }}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <Button onClick={() => void saveEdit()} disabled={!editText.trim()}>
                  Сохранить
                </Button>
                <Button variant="ghost" onClick={() => setEditingId(null)}>
                  Отмена
                </Button>
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{item.questionText}</div>
          )}
          {questionFile && (
            <div style={{ marginTop: 6 }}>
              <FileChip file={questionFile} />
            </div>
          )}
        </div>

        {!foreign && isAiChatInFlight(item.status) && (
          <ThinkingBanner
            status={item.status as 'pending' | 'processing'}
            sinceMs={now - item.createdAt}
            completedPolls={completedAnswerPolls}
          />
        )}

        {item.status === 'answered' && item.answerText != null && (
          <div style={{ padding: '8px 10px', background: theme.colors.chatOtherBg }}>
            <div style={{ fontSize: 11, color: theme.colors.muted, marginBottom: 4 }}>
              🔧 ИИваныч ответил · {item.answeredAt ? formatMoscowTime(item.answeredAt) : ''}
              {answerSourceLabel ? ` · ${answerSourceLabel}` : ''}
            </div>
            <div
              style={{ fontSize: 13, lineHeight: 1.45 }}
              // renderMarkdown escapeHtml-ит вход перед разметкой (markdownLite) — XSS-safe; тот же паттерн, что и прежний AI-чат
              dangerouslySetInnerHTML={{ __html: renderMarkdown(stripAiReportMarkers(item.answerText)) }} // nosemgrep: typescript.react.security.audit.react-dangerouslysetinnerhtml.react-dangerouslysetinnerhtml
            />
            {/* Маркеры [report:<id>] из ответа — кнопки открытия готовых отчётов */}
            {props.onOpenReport && extractAiReportLinks(item.answerText).length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {extractAiReportLinks(item.answerText).map((l) => (
                  <button
                    key={l.presetId}
                    type="button"
                    data-ai-report-link={l.presetId}
                    onClick={() =>
                      props.onOpenReport?.(l.presetId, {
                        filters: l.filters ?? null,
                        ...(l.disabled ? { disabled: l.disabled } : {}),
                        ...(l.summary ? { label: l.summary } : {}),
                      })
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 10px',
                      borderRadius: 999,
                      border: `1px solid ${theme.colors.chatOtherBorder}`,
                      background: theme.colors.surface,
                      color: theme.colors.text,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                    title={l.summary ? `Открыть отчёт «${l.title}» с настройками: ${l.summary}` : `Открыть отчёт «${l.title}»`}
                  >
                    📊 Открыть отчёт «{l.title}»
                    {l.summary ? <span style={{ opacity: 0.75 }}> · {l.summary}</span> : null}
                  </button>
                ))}
              </div>
            )}
            {answerFiles.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {answerFiles.map((f) => (
                  <FileChip key={f.id} file={f} />
                ))}
              </div>
            )}
            {!foreign && (
              <div style={{ marginTop: 6 }}>
                <button
                  onClick={() => void saveAsTemplate(item)}
                  disabled={savedTemplateFor === item.id}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    cursor: savedTemplateFor === item.id ? 'default' : 'pointer',
                    fontSize: 11,
                    color: theme.colors.muted,
                    padding: 0,
                  }}
                  title="Сохранить вопрос как шаблон — потом выбрать из списка вместо повторного набора"
                >
                  {savedTemplateFor === item.id ? '✓ В шаблонах' : '⭐ Сохранить как шаблон'}
                </button>
              </div>
            )}
          </div>
        )}

        {item.status === 'escalated' && (
          <div style={{ padding: '8px 10px', background: theme.colors.chatOtherBg }}>
            <div style={{ fontSize: 12, color: theme.colors.muted }}>
              Вопрос передан на рассмотрение администратору.
              {item.escalationNote ? ` Причина: ${item.escalationNote}` : ''}
            </div>
            {item.verdictText && (
              <div style={{ fontSize: 12, marginTop: 4 }}>Решение принято — ИИваныч сейчас ответит.</div>
            )}
            {isSuperadmin && !item.verdictText && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea
                  value={verdictDrafts[item.id] ?? ''}
                  onChange={(e) => setVerdictDrafts((d) => ({ ...d, [item.id]: e.target.value }))}
                  placeholder="Вердикт для ИИваныча: как отвечать на такие вопросы…"
                  rows={2}
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    border: '1px solid var(--input-border)',
                    background: 'var(--input-bg)',
                    color: theme.colors.text,
                    fontSize: 12,
                    resize: 'vertical',
                  }}
                />
                <div>
                  <Button onClick={() => void saveVerdict(item.id)} disabled={!(verdictDrafts[item.id] ?? '').trim()}>
                    Отправить вердикт
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {item.status === 'rejected' && (
          <div style={{ padding: '8px 10px', background: theme.colors.chatOtherBg }}>
            <div style={{ fontSize: 12, color: theme.colors.muted }}>
              ИИваныч не может ответить на этот вопрос.
              {item.answerText ? ` ${item.answerText}` : ''}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-ai-agent-ignore="true" data-input-assist="off" style={containerStyle}>
      <div
        style={{
          padding: 10,
          borderBottom: `1px solid ${theme.colors.border}`,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <div style={{ fontWeight: 900, flex: 1 }}>ИИваныч</div>
        <Button variant="ghost" onClick={() => void refresh()} title="Обновить">
          ⟳
        </Button>
        <IvanychFigure size={40} />
      </div>

      <div
        style={{
          padding: '6px 10px',
          borderBottom: `1px solid ${theme.colors.border}`,
          fontSize: 12,
          color: theme.colors.muted,
          display: 'flex',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        {unavailableLine ? (
          <span data-ivanych-status-line="engine-unavailable" title={unavailableLine.title}>
            {unavailableLine.label}: <b>{unavailableLine.text}</b>
          </span>
        ) : (
          <span data-ivanych-status-line="local" title={localLine.title}>
            {localLine.label}: <b>{localLine.text}</b>
          </span>
        )}
      </div>

      <div ref={scrollRef} style={{ padding: 10, overflowY: 'auto', flex: '1 1 auto' }}>
        {myItems.length === 0 && foreignEscalated.length === 0 && (
          <div style={{ color: theme.colors.muted, fontSize: 13 }}>
            Задайте вопрос по данным программы — остатки, двигатели, контракты, отчёты. ИИваныч проанализирует базу данных
            и ответит сразу: обычно это занимает от нескольких секунд до пары минут — всё это время видно, что он думает.
          </div>
        )}
        {foreignEscalated.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>⚠️ Эскалации (требуют вердикта)</div>
            {foreignEscalated.map((i) => renderCard(i, true))}
          </div>
        )}
        {myItems.map((i) => renderCard(i, false))}
      </div>

      <div style={{ padding: 10, borderTop: `1px solid ${theme.colors.border}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {steps.length > 0 && (
          <div
            data-ai-steps="true"
            style={{
              border: `1px solid ${theme.colors.border}`,
              borderRadius: 8,
              padding: '6px 8px',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 11, color: theme.colors.muted }}>Шаги ИИваныча</div>
            {steps.map((step, index) => (
              <div key={`${step.tool}-${index}`} style={{ display: 'flex', gap: 6 }}>
                <span aria-hidden>{step.status === 'done' ? '✅' : step.status === 'declined' ? '🚫' : '⚠️'}</span>
                <span>
                  <b>{step.titleRu}</b>
                  {step.summary ? ` — ${step.summary}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
        {error && (
          <div style={{ fontSize: 12, color: theme.colors.danger ?? '#dc2626' }}>
            {error.includes('rate_limit') ? 'Лимит: не больше 5 вопросов в час.' : error}
          </div>
        )}
        {(templates.length > 0 || frequentQuestions.length > 0) && (
          <select
            value=""
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              const [kind, idx] = v.split(':');
              if (kind === 't') {
                const t = templates[Number(idx)];
                if (t) setText(t.text);
              } else if (kind === 'f') {
                const f = frequentQuestions[Number(idx)];
                if (f) setText(f.text);
              } else if (kind === 'del') {
                const t = templates[Number(idx)];
                if (t && window.confirm(`Удалить шаблон «${t.title}»?`)) void removeTemplate(t.id);
              }
            }}
            disabled={leftThisHour === 0}
            style={{
              width: '100%',
              padding: '5px 8px',
              border: '1px solid var(--input-border)',
              background: 'var(--input-bg)',
              color: theme.colors.muted,
              fontSize: 12,
              borderRadius: 6,
            }}
            title="Готовые запросы: ваши шаблоны и часто повторяемые вопросы, на которые ИИваныч уже отвечал"
          >
            <option value="">Шаблоны и частые запросы…</option>
            {templates.length > 0 && (
              <optgroup label="Мои шаблоны">
                {templates.map((t, i) => (
                  <option key={t.id} value={`t:${i}`}>
                    ⭐ {t.title}
                  </option>
                ))}
              </optgroup>
            )}
            {frequentQuestions.length > 0 && (
              <optgroup label="Частые запросы (с ответом)">
                {frequentQuestions.map((f, i) => (
                  <option key={`f${i}`} value={`f:${i}`}>
                    {f.count > 1 ? `×${f.count} ` : ''}
                    {f.text.slice(0, 70)}
                  </option>
                ))}
              </optgroup>
            )}
            {templates.length > 0 && (
              <optgroup label="Удалить шаблон">
                {templates.map((t, i) => (
                  <option key={`d${t.id}`} value={`del:${i}`}>
                    🗑 {t.title}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {HINT_CHIPS.map((c) => {
            const active = activeHints.includes(c.key);
            return (
              <button
                key={c.key}
                onClick={() => toggleHint(c)}
                disabled={leftThisHour === 0}
                style={{
                  padding: '2px 8px',
                  borderRadius: 999,
                  border: `1px solid ${active ? 'var(--border-strong)' : theme.colors.border}`,
                  background: active ? 'rgba(37, 99, 235, 0.12)' : 'transparent',
                  color: active ? theme.colors.text : theme.colors.muted,
                  fontSize: 11,
                  cursor: 'pointer',
                }}
                title={`Добавит к вопросу: «${c.hint}»`}
              >
                {c.label}
              </button>
            );
          })}
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={leftThisHour === 0 ? 'Лимит вопросов на этот час исчерпан…' : 'Введите вопрос…'}
          rows={2}
          disabled={leftThisHour === 0}
          style={{
            width: '100%',
            padding: '7px 10px',
            border: '1px solid var(--input-border)',
            outline: 'none',
            background: 'var(--input-bg)',
            color: theme.colors.text,
            fontSize: 14,
            lineHeight: 1.2,
            minHeight: 32,
            boxShadow: 'var(--input-shadow)',
            resize: 'vertical',
          }}
          onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button onClick={() => void send()} disabled={!text.trim() || busy || leftThisHour === 0}>
            Отправить
          </Button>
          <Button variant="ghost" onClick={() => void pickFile()} disabled={busy} title="Прикрепить файл к вопросу">
            📎
          </Button>
          {attach && (
            <span style={{ fontSize: 12, color: theme.colors.muted, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {attach.name}
              <button
                onClick={() => setAttach(null)}
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: theme.colors.muted }}
                title="Убрать файл"
              >
                ✕
              </button>
            </span>
          )}
          <div style={{ flex: 1, fontSize: 11, color: theme.colors.muted, textAlign: 'right' }}>
            Осталось {leftThisHour} из {AI_CHAT_MAX_QUESTIONS_PER_HOUR} вопросов в этот час
          </div>
        </div>
      </div>
    </div>
  );
});
