import React, { useCallback, useEffect, useState } from 'react';

/**
 * Админ-консоль супер-админа: клиенты парка, диагностика, статистика журнала.
 *
 * ОТКУДА. Экраны старого веб-админа (`web-admin/src/ui/ClientAdminPage.tsx`,
 * `DiagnosticsPage.tsx`, `StatisticsPage.tsx`), удалённого 09.12.2026 коммитом
 * `4ab66f88`. Теперь они живут в ОБЩЕМ рендерере — значит, ездят и в десктопе,
 * и в вебе (оболочка №3), и в планшете: копии интерфейса не появилось.
 *
 * Дверь — одна и та же, серверная (`/admin/clients`, `/diagnostics/*`,
 * `/admin/audit/statistics-status`). Границу держит сервер: все эти двери под
 * `clients.manage`/`audit.view`, а после 15.12.2026 — только супер-админ
 * (`backend-api/src/auth/permissions.ts`). Экран — витрина, а не замок.
 */

type Section = 'clients' | 'diagnostics' | 'statistics';

type PanelState = {
  loading: boolean;
  text: string;
};

const EMPTY: PanelState = { loading: false, text: '' };

function formatWhen(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ru-RU');
}

/** Текст результата: причина — по-человечески, payload — как есть. */
function describe(result: unknown): string {
  if (result == null) return '—';
  if (typeof result !== 'object') return String(result);
  const obj = result as Record<string, unknown>;
  if (obj.ok === false) return `Ошибка: ${String(obj.error ?? 'причина не названа')}`;
  const rest = { ...obj };
  delete rest.ok;
  if (Object.keys(rest).length === 0) return 'Готово.';
  return JSON.stringify(rest, null, 2);
}

export function SuperadminConsolePage() {
  const [section, setSection] = useState<Section>('clients');
  const [clients, setClients] = useState<PanelState>(EMPTY);
  const [diagnostics, setDiagnostics] = useState<PanelState>(EMPTY);
  const [statistics, setStatistics] = useState<PanelState>(EMPTY);

  const loadClients = useCallback(async () => {
    setClients({ loading: true, text: '' });
    try {
      const r = await window.matrica.admin.clients.list();
      if (!r.ok) {
        setClients({ loading: false, text: `Ошибка: ${r.error ?? 'причина не названа'}` });
        return;
      }
      const rows = r.rows ?? [];
      if (rows.length === 0) {
        setClients({ loading: false, text: 'Клиентов пока нет.' });
        return;
      }
      const head = 'клиент · последний раз · версия · кто · обновления · логи';
      const body = rows
        .map((row) =>
          [
            String(row.clientId ?? '—'),
            formatWhen(row.lastSeenAt),
            String(row.lastVersion ?? '—'),
            String(row.lastUsername ?? '—'),
            row.updatesEnabled ? 'вкл' : 'выкл',
            row.loggingEnabled ? String(row.loggingMode ?? 'вкл') : 'выкл',
          ].join(' · '),
        )
        .join('\n');
      setClients({ loading: false, text: `${head}\n\n${body}` });
    } catch (e) {
      setClients({ loading: false, text: `Ошибка: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, []);

  const loadDiagnostics = useCallback(async () => {
    setDiagnostics({ loading: true, text: '' });
    try {
      const [consistency, health] = await Promise.all([
        window.matrica.admin.diagnostics.consistency(),
        window.matrica.admin.diagnostics.pipelineHealth(),
      ]);
      setDiagnostics({
        loading: false,
        text: `Согласованность:\n${describe(consistency)}\n\nЗдоровье пайплайна:\n${describe(health)}`,
      });
    } catch (e) {
      setDiagnostics({ loading: false, text: `Ошибка: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, []);

  const loadStatistics = useCallback(async () => {
    setStatistics({ loading: true, text: '' });
    try {
      const r = await window.matrica.admin.statisticsStatus();
      if (!r.ok) {
        setStatistics({ loading: false, text: `Ошибка: ${r.error ?? 'причина не названа'}` });
        return;
      }
      setStatistics({ loading: false, text: describe(r.status ?? r) });
    } catch (e) {
      setStatistics({ loading: false, text: `Ошибка: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, []);

  useEffect(() => {
    if (section === 'clients') void loadClients();
    if (section === 'diagnostics') void loadDiagnostics();
    if (section === 'statistics') void loadStatistics();
  }, [section, loadClients, loadDiagnostics, loadStatistics]);

  const panel = section === 'clients' ? clients : section === 'diagnostics' ? diagnostics : statistics;
  const reload = () => {
    if (section === 'clients') void loadClients();
    if (section === 'diagnostics') void loadDiagnostics();
    if (section === 'statistics') void loadStatistics();
  };

  return (
    <div className="page" data-page="superadmin-console">
      <div className="page-header">
        <h2>Администрирование</h2>
        <div className="tabs-row">
          <button type="button" onClick={() => setSection('clients')} disabled={section === 'clients'}>
            Клиенты
          </button>
          <button type="button" onClick={() => setSection('diagnostics')} disabled={section === 'diagnostics'}>
            Диагностика
          </button>
          <button type="button" onClick={() => setSection('statistics')} disabled={section === 'statistics'}>
            Статистика
          </button>
          <button type="button" onClick={reload}>
            Обновить
          </button>
        </div>
      </div>
      <pre className="superadmin-console-output">{panel.loading ? 'Загрузка…' : panel.text || '—'}</pre>
    </div>
  );
}

export default SuperadminConsolePage;
