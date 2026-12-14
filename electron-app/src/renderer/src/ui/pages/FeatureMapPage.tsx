import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FEATURE_MAP_KIND_LABELS,
  FEATURE_MAP_KIND_ORDER,
  featureMapRelatedNodes,
  searchFeatureMapNodes,
  type FeatureMapNodeKind,
  type FeatureMapViewNode,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { AiSectionButton } from '../ai/AiSectionButton.js';

/**
 * ЭКРАН «КАРТА ФУНКЦИЙ» (заказ владельца 10.12.2026).
 *
 * ЗАЧЕМ. Владелец открывает карту и видит: как в программе называются разделы,
 * модули, списки, управляющие кнопки и сущности, как они названы в исходниках, где
 * лежат и как связаны. Поиск ищет и по прежним названиям (псевдонимам), поэтому
 * раздел находится по любому из прежних слов. Показываемое название можно поправить
 * прямо здесь — правка живёт отдельно от канона и не ломает сверку с кодом.
 *
 * ДАННЫЕ приходят из `docs/feature-map/modules.json` (их собирает отдельная нитка).
 * Экран ничего не знает про содержимое карты: файла нет — пустое состояние с
 * понятным текстом, а не падение.
 */

type KindCounts = Record<FeatureMapNodeKind, number>;

const KIND_ICONS: Record<FeatureMapNodeKind, string> = {
  screen: '🖥️',
  module: '🧩',
  list: '📋',
  action: '🔘',
  entity: '🗃️',
};

function groupByKind(nodes: readonly FeatureMapViewNode[]): { kind: FeatureMapNodeKind; items: FeatureMapViewNode[] }[] {
  return FEATURE_MAP_KIND_ORDER.map((kind) => ({
    kind,
    items: nodes.filter((n) => n.kind === kind),
  })).filter((group) => group.items.length > 0);
}

function countByKind(nodes: readonly FeatureMapViewNode[]): KindCounts {
  const counts: KindCounts = { screen: 0, module: 0, list: 0, action: 0, entity: 0 };
  for (const node of nodes) counts[node.kind] += 1;
  return counts;
}

export function FeatureMapPage(props: { userId?: string }) {
  // Логин пользователя — область правок названий. Правки живут в настройках КЛИЕНТА
  // (локально), поэтому область — по логину, как у избранных разделов.
  const userId = props.userId ?? '';
  const [nodes, setNodes] = useState<FeatureMapViewNode[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await window.matrica.featureMap.list({ userId });
      if (!res.ok) {
        setError(res.error);
        setNodes([]);
        setSource(null);
        setEmptyReason(null);
        return;
      }
      setNodes(res.nodes);
      setSource(res.source);
      setEmptyReason(res.emptyReason);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filtered = useMemo(() => searchFeatureMapNodes(nodes, query), [nodes, query]);
  const groups = useMemo(() => groupByKind(filtered), [filtered]);
  const counts = useMemo(() => countByKind(nodes), [nodes]);

  const selected = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? filtered[0] ?? null,
    [nodes, selectedId, filtered],
  );
  const related = useMemo(
    () => (selected ? featureMapRelatedNodes(selected, nodes) : { outgoing: [], incoming: [] }),
    [selected, nodes],
  );

  function select(node: FeatureMapViewNode) {
    setSelectedId(node.id);
    setEditing(false);
    setDraftTitle('');
  }

  async function saveTitle() {
    if (!selected) return;
    setSaving(true);
    try {
      const res = await window.matrica.featureMap.setTitle({
        userId,
        id: selected.id,
        title: draftTitle,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNodes(res.nodes);
      setError(null);
      setEditing(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function restoreCanonical() {
    if (!selected) return;
    setSaving(true);
    try {
      const res = await window.matrica.featureMap.setTitle({
        userId,
        id: selected.id,
        title: '',
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNodes(res.nodes);
      setError(null);
      setEditing(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const panelStyle: React.CSSProperties = {
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    padding: 12,
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--ui-radius-sm)',
  };

  return (
    <div
      data-feature-map-root
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 8, padding: 8, boxSizing: 'border-box' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: '6px 8px',
          border: '1px solid var(--border)',
          borderRadius: 'var(--ui-radius-sm)',
          background: 'var(--surface-2)',
        }}
      >
        <strong style={{ fontSize: 'var(--ui-section-size)' }}>🗺️ Карта функций</strong>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск по названию или прежнему названию…"
          aria-label="Поиск по карте функций"
          data-feature-search
          style={{
            flex: '1 1 260px',
            minWidth: 200,
            padding: 'var(--ui-input-padding, 4px 6px)',
            height: 'var(--ui-input-height, 28px)',
            fontSize: 'var(--ui-input-font-size, 13px)',
            borderRadius: 'var(--ui-radius-sm)',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--text)',
          }}
        />
        <span style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>
          {query ? `Найдено: ${filtered.length} из ${nodes.length}` : `Узлов: ${nodes.length}`}
        </span>
        <Button size="sm" variant="ghost" onClick={() => void reload()} disabled={loading}>
          Обновить
        </Button>
        <AiSectionButton section="feature_map" label="Спросить" title="Спросить нейросеть про карту функций" />
      </div>

      {error ? (
        <div style={{ padding: '6px 10px', borderRadius: 'var(--ui-radius-sm)', border: '1px solid var(--danger)', color: 'var(--danger)' }}>
          Ошибка: {error}
        </div>
      ) : null}

      {!loading && !error && nodes.length === 0 ? (
        <div
          style={{
            flex: '1 1 auto',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            textAlign: 'center',
            padding: 24,
            color: 'var(--muted)',
          }}
        >
          <div style={{ fontSize: 'var(--ui-title-size)', color: 'var(--text)' }}>🗺️ Карта функций ещё не собрана</div>
          <div style={{ maxWidth: 640 }}>{emptyReason ?? 'Данных карты пока нет.'}</div>
          <div style={{ fontSize: 'var(--ui-muted-size)' }}>
            Карта появится в программе, как только данные будут выгружены. Пока карты нет, раздел открыт и ждёт.
          </div>
        </div>
      ) : loading && nodes.length === 0 ? (
        <div style={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
          Читаю карту функций…
        </div>
      ) : (
        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 8 }}>
          <div style={{ flex: '0 0 340px', minWidth: 260, display: 'flex', flexDirection: 'column', minHeight: 0, gap: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {FEATURE_MAP_KIND_ORDER.map((kind) => (
                <span
                  key={kind}
                  title={FEATURE_MAP_KIND_LABELS[kind]}
                  style={{
                    fontSize: 'var(--ui-muted-size)',
                    color: 'var(--muted)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--ui-radius-sm)',
                    padding: '1px 6px',
                  }}
                >
                  {KIND_ICONS[kind]} {FEATURE_MAP_KIND_LABELS[kind]}: {counts[kind]}
                </span>
              ))}
            </div>
            <div style={panelStyle}>
              {groups.length === 0 ? (
                <div style={{ color: 'var(--muted)' }}>Ничего не найдено. Попробуйте другое слово.</div>
              ) : (
                groups.map((group) => (
                  <div key={group.kind} style={{ marginBottom: 10 }}>
                    <div
                      style={{
                        fontSize: 'var(--ui-muted-size)',
                        fontWeight: 700,
                        color: 'var(--muted)',
                        textTransform: 'uppercase',
                        letterSpacing: 0.4,
                        marginBottom: 4,
                      }}
                    >
                      {KIND_ICONS[group.kind]} {FEATURE_MAP_KIND_LABELS[group.kind]} ({group.items.length})
                    </div>
                    {group.items.map((node) => {
                      const active = selected?.id === node.id;
                      return (
                        <button
                          key={node.id}
                          type="button"
                          data-feature-node={node.id}
                          onClick={() => select(node)}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            border: `1px solid ${active ? 'var(--border-strong)' : 'transparent'}`,
                            background: active ? 'var(--surface-2)' : 'transparent',
                            color: 'var(--text)',
                            borderRadius: 'var(--ui-radius-sm)',
                            padding: '4px 6px',
                            cursor: 'pointer',
                            fontSize: 'var(--ui-list-font-size, 14px)',
                          }}
                        >
                          <span style={{ fontWeight: node.renamed ? 700 : 500 }}>
                            {node.displayTitle}
                            {node.renamed ? (
                              <span style={{ marginLeft: 6, fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>
                                (изменено владельцем)
                              </span>
                            ) : null}
                          </span>
                          <span style={{ display: 'block', fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>
                            {node.id}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>

          <div style={{ flex: '1 1 auto', minWidth: 320, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={panelStyle} data-feature-detail={selected?.id ?? ''}>
              {!selected ? (
                <div style={{ color: 'var(--muted)' }}>Выберите узел в списке слева.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 'var(--ui-title-size)', fontWeight: 700, color: 'var(--text)' }}>
                      {selected.displayTitle}
                    </div>
                    <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>
                      {KIND_ICONS[selected.kind]} {FEATURE_MAP_KIND_LABELS[selected.kind]}
                    </div>
                    {selected.renamed ? (
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 8,
                          marginTop: 6,
                          padding: '3px 8px',
                          borderRadius: 'var(--ui-radius-sm)',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-2)',
                          fontSize: 'var(--ui-muted-size)',
                        }}
                      >
                        <span>Название изменено владельцем. Каноническое: «{selected.canonicalTitle}»</span>
                        {selected.renameable ? (
                          <Button size="sm" variant="ghost" onClick={() => void restoreCanonical()} disabled={saving}>
                            Вернуть каноническое
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <Field label="Название в коде" value={selected.id} mono />
                  {selected.code?.route ? <Field label="Маршрут" value={selected.code.route} mono /> : null}
                  {selected.code?.component ? <Field label="Компонент" value={selected.code.component} mono /> : null}
                  {selected.code?.path ? <Field label="Путь в исходниках" value={selected.code.path} mono /> : null}
                  {selected.summary ? <Field label="Назначение" value={selected.summary} /> : null}

                  {selected.aliases.length ? (
                    <div>
                      <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)', marginBottom: 4 }}>
                        Прежние и другие названия
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {selected.aliases.map((alias) => (
                          <button
                            key={alias}
                            type="button"
                            onClick={() => setQuery(alias)}
                            title="Искать по этому названию"
                            style={{
                              border: '1px solid var(--border)',
                              background: 'var(--surface-2)',
                              color: 'var(--text)',
                              borderRadius: 'var(--ui-radius-sm)',
                              padding: '2px 8px',
                              cursor: 'pointer',
                              fontSize: 'var(--ui-muted-size)',
                            }}
                          >
                            {alias}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {related.outgoing.length || related.incoming.length ? (
                    <div>
                      <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)', marginBottom: 4 }}>Связи</div>
                      {related.outgoing.length ? (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>Ссылается на:</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {related.outgoing.map((node) => (
                              <LinkChip key={node.id} node={node} onSelect={select} />
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {related.incoming.length ? (
                        <div>
                          <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>На него ссылаются:</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {related.incoming.map((node) => (
                              <LinkChip key={node.id} node={node} onSelect={select} />
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div>
                    <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)', marginBottom: 4 }}>
                      Показываемое название
                    </div>
                    {editing ? (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <input
                          autoFocus
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void saveTitle();
                            if (e.key === 'Escape') setEditing(false);
                          }}
                          aria-label="Новое название узла"
                          data-feature-rename-input
                          style={{
                            flex: '1 1 220px',
                            minWidth: 180,
                            padding: 'var(--ui-input-padding, 4px 6px)',
                            height: 'var(--ui-input-height, 28px)',
                            fontSize: 'var(--ui-input-font-size, 13px)',
                            borderRadius: 'var(--ui-radius-sm)',
                            border: '1px solid var(--border)',
                            background: 'var(--surface)',
                            color: 'var(--text)',
                          }}
                        />
                        <Button size="sm" onClick={() => void saveTitle()} disabled={saving}>
                          Сохранить
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
                          Отмена
                        </Button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Button
                          size="sm"
                          onClick={() => {
                            setDraftTitle(selected.displayTitle);
                            setEditing(true);
                          }}
                          disabled={!selected.renameable}
                          title={selected.renameable ? undefined : 'Этот узел нельзя переименовать'}
                        >
                          Переименовать
                        </Button>
                        {!selected.renameable ? (
                          <span style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>
                            Этот узел нельзя переименовать.
                          </span>
                        ) : null}
                      </div>
                    )}
                    <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)', marginTop: 6 }}>
                      Правка хранится у вас на этой машине и не меняет канонические данные карты — сверка с кодом остаётся.
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {source ? (
        <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>Источник данных: {source}</div>
      ) : null}
    </div>
  );
}

function Field(props: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 'var(--ui-muted-size)', color: 'var(--muted)' }}>{props.label}</div>
      <div
        style={{
          fontFamily: props.mono ? 'ui-monospace, SFMono-Regular, Consolas, monospace' : 'system-ui',
          fontSize: props.mono ? 'var(--ui-muted-size)' : 'var(--ui-body-size)',
          color: 'var(--text)',
          wordBreak: 'break-word',
        }}
      >
        {props.value}
      </div>
    </div>
  );
}

function LinkChip(props: { node: FeatureMapViewNode; onSelect: (node: FeatureMapViewNode) => void }) {
  return (
    <button
      type="button"
      onClick={() => props.onSelect(props.node)}
      title={props.node.id}
      style={{
        border: '1px solid var(--border)',
        background: 'var(--surface-2)',
        color: 'var(--text)',
        borderRadius: 'var(--ui-radius-sm)',
        padding: '2px 8px',
        cursor: 'pointer',
        fontSize: 'var(--ui-muted-size)',
      }}
    >
      {KIND_ICONS[props.node.kind]} {props.node.displayTitle}
    </button>
  );
}
