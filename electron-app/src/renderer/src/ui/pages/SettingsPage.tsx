import React, { useEffect, useState } from 'react';
import type { ListBehaviorSettings, UiControlSettings, UiDisplayPrefs, UiPresetId, ValentinkiSettings, ValentinkiState } from '@matricarmz/shared';
import { DEFAULT_LIST_BEHAVIOR_SETTINGS, DEFAULT_UI_CONTROL_SETTINGS, UI_PRESET_IDS, UI_PRESET_LABELS, VALENTINKI_FIREWORK_INTERVALS, formatClientLabel, mergeUiControlSettings, sanitizeUiControlSettings, valentinkiStateText } from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { useConfirm } from '../components/ConfirmContext.js';
import { SearchSelect } from '../components/SearchSelect.js';
import { useTabletDevice, UI_MODE_LABELS, type UiMode } from '../hooks/useUiMode.js';
import { useOperatorMenuPreset } from '../hooks/useOperatorMenuPreset.js';
import { isAndroidPlatform } from '../platform.js';
import { readChromeAutoHidePref, writeChromeAutoHidePref } from '../shell/ChromeVisibilityContext.js';
import { useTabVisibleRef } from '../shell/TabVisibilityContext.js';
import { pollWhenVisible } from '../utils/pollWhenVisible.js';

type CriticalEventItem = {
  id: string;
  createdAt: number;
  source: 'client' | 'server';
  /** `info` — сведения, не тревога (вход с другой машины под тем же логином). */
  severity: 'info' | 'warn' | 'error' | 'fatal';
  category: string;
  eventCode: string;
  title: string;
  humanMessage: string;
  aiDetails: string;
  username: string | null;
  fullName: string | null;
  clientId: string | null;
};

/**
 * «Валентинки» — одна строка о состоянии праздничного оформления на машине оператора.
 *
 * Настройки украшений живут в самой программе «Валентинки» (файл в профиле пользователя),
 * поэтому клиент своего второго места настроек не заводит: он открывает окно с галочками.
 *
 * Текст состояния — **общий** (`valentinkiStateText` в `shared/src/domain/valentinkiState.ts`):
 * раньше он был написан здесь и в окне обслуживания, и формулировки разошлись — оператор
 * видел в двух окнах разные слова про один и тот же предмет.
 */

/**
 * Переключатели праздничного оформления в настройках аккаунта клиента.
 *
 * Заказ владельца 07.12.2026: «все настройки Валентинок должны быть в настройке аккаунта
 * клиента Матрицы РМЗ, чтобы он прямо в программе мог эти Валентинки настраивать».
 *
 * Список — ровно те возможности, которые реально есть у программы «Валентинки»:
 * виджет «Календарь РМЗ», неоновые нитки по краям экрана и фейерверки. Форму и размер
 * каждого взрыва программа выбирает сама (все типы и размеры случайны), поэтому галочки
 * «случайные» больше нет — остались только включение и пауза между салютами.
 */
const VALENTINKI_TOGGLES: Array<{
  key: 'calendarWidget' | 'neonEdges' | 'fireworks';
  label: string;
}> = [
  { key: 'calendarWidget', label: 'Виджет «Календарь РМЗ»' },
  { key: 'neonEdges', label: 'Неоновые нитки по краям экрана' },
  { key: 'fireworks', label: 'Фейерверки' },
];

export function SettingsPage(props: {
  uiPrefs: { theme: 'auto' | 'light' | 'dark' | 'warm'; decor?: 'strict' | 'fancy'; palette?: string; chatSide: 'left' | 'right'; enterAsTab: boolean; displayPrefs: UiDisplayPrefs };
  onUiPrefsChange: (prefs: {
    theme: 'auto' | 'light' | 'dark' | 'warm';
    chatSide: 'left' | 'right';
    enterAsTab: boolean;
    displayPrefs: UiDisplayPrefs;
  }) => void;
  onDecorChange?: (decor: 'strict' | 'fancy') => void;
  onPaletteChange?: (palette: string) => void;
  onTabletToggle?: () => void;
  /** Живой режим интерфейса: 'tablet' — под палец, 'compact' — под стилус, 'comp' — обычный. */
  uiMode?: UiMode;
  onUiModeChange?: (mode: UiMode) => void;
  /** Перечитать применённые настройки интерфейса (после смены масштаба программы). */
  onUiControlRefresh?: () => void;
  decor?: 'strict' | 'fancy';
  palette?: string;
  tabletActive?: boolean;
  onLogout: () => void;
}) {
  const { confirm: confirmModal } = useConfirm();
  // Правила поведения списков (D-248): одна настройка на всю программу, живёт в
  // глобальных дефолтах. Меняет её суперадмин — и правило меняется ВЕЗДЕ сразу.
  const [globalUiDefaults, setGlobalUiDefaults] = useState<UiControlSettings | null>(null);
  const [personalUiSettings, setPersonalUiSettings] = useState<UiControlSettings | null>(null);
  const [personalUiStatus, setPersonalUiStatus] = useState('');
  const [listBehavior, setListBehavior] = useState<ListBehaviorSettings>({ ...DEFAULT_LIST_BEHAVIOR_SETTINGS });
  const [listBehaviorStatus, setListBehaviorStatus] = useState('');
  const [uiScaleStatus, setUiScaleStatus] = useState('');
  const tabVisibleRef = useTabVisibleRef();
  const [loggingEnabled, setLoggingEnabled] = useState<boolean>(false);
  const [loggingMode, setLoggingMode] = useState<'prod' | 'dev'>('prod');
  const [status, setStatus] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [authUser, setAuthUser] = useState<{ id: string; username: string; role: string } | null>(null);
  // backups.view/run: без права секция скрыта и /backups/nightly не дёргается — иначе каждый
  // оператор, открывший «Настройки», генерит RBAC-deny в критсобытиях (шум deny-watch).
  const [backupPerms, setBackupPerms] = useState<{ view: boolean; run: boolean }>({ view: false, run: false });
  const [profileUser, setProfileUser] = useState<{ login: string; role: string } | null>(null);
  const [telegramLogin, setTelegramLogin] = useState<string>('');
  const [maxLogin, setMaxLogin] = useState<string>('');
  const [messengerStatus, setMessengerStatus] = useState<string>('');
  const [uiTheme, setUiTheme] = useState<'auto' | 'light' | 'dark' | 'warm'>(props.uiPrefs.theme);
  const [chatSide, setChatSide] = useState<'left' | 'right'>(props.uiPrefs.chatSide);
  const [enterAsTab, setEnterAsTab] = useState<boolean>(props.uiPrefs.enterAsTab === true);
  // Планшетный режим «данные на весь экран» — машинно-локальный флаг, как «Это планшет».
  const [chromeAutoHide, setChromeAutoHide] = useState<boolean>(readChromeAutoHidePref);
  // «Это планшет» — машинно-локальный флаг (localStorage), применяется сразу, не через «Сохранить».
  const { isTabletDevice, setIsTabletDevice } = useTabletDevice();
  // Операторский пресет меню — такая же машинно-локальная настройка (промт
  // КАРМАНА #142): разделы не режутся по платформе, пресет включает оператор.
  const { operatorMenuPreset, setOperatorMenuPreset } = useOperatorMenuPreset();
  const [pwCurrent, setPwCurrent] = useState<string>('');
  const [pwNew, setPwNew] = useState<string>('');
  const [pwRepeat, setPwRepeat] = useState<string>('');
  const [pwStatus, setPwStatus] = useState<string>('');
  const [backupLoading, setBackupLoading] = useState<boolean>(false);
  const [backupStatus, setBackupStatus] = useState<{ mode: 'live' | 'backup'; backupDate: string | null } | null>(null);
  const [backupList, setBackupList] = useState<Array<{ date: string; name: string; size: number | null; modified: string | null }>>([]);
  const [backupPick, setBackupPick] = useState<string | null>(null);
  const [e2eStatus, setE2eStatus] = useState<{ enabled: boolean; primaryPresent: boolean; previousCount: number; updatedAt: number } | null>(
    null,
  );
  const [e2eExport, setE2eExport] = useState<string>('');
  const [e2eLoading, setE2eLoading] = useState<boolean>(false);
  const [updateDownloadDir, setUpdateDownloadDir] = useState<string>('');
  const [updateDirLoading, setUpdateDirLoading] = useState<boolean>(false);
  const [updateResetLoading, setUpdateResetLoading] = useState<boolean>(false);
  const [localDbResetLoading, setLocalDbResetLoading] = useState<boolean>(false);
  const [fullSyncLoading, setFullSyncLoading] = useState<boolean>(false);
  const [apiBaseUrl, setApiBaseUrl] = useState<string>('');
  const [apiSaveStatus, setApiSaveStatus] = useState<string>('');
  const [clientVersion, setClientVersion] = useState<string>('');
  const [serverInfo, setServerInfo] = useState<
    | { ok: true; url: string; serverOk: boolean; version: string | null; buildDate: string | null }
    | { ok: false; url: string; error: string }
    | null
  >(null);
  const [serverStatus, setServerStatus] = useState<string>('');
  const [criticalEvents, setCriticalEvents] = useState<CriticalEventItem[]>([]);
  const [criticalLoading, setCriticalLoading] = useState<boolean>(false);
  const [criticalDeletingId, setCriticalDeletingId] = useState<string>('');
  const [criticalClearingAll, setCriticalClearingAll] = useState<boolean>(false);
  const [criticalStatus, setCriticalStatus] = useState<string>('');
  // «Валентинки» (переход на натив, 21.12.2026): оформление рисует нативный оверлей
  // клиента, а отдельная программа на машине — это тот случай, когда оператору надо
  // выбрать: заменить её нативной или оставить.
  const [valentinki, setValentinki] = useState<ValentinkiState | null>(null);
  const [valentinkiBusy, setValentinkiBusy] = useState(false);
  const [valentinkiStatus, setValentinkiStatus] = useState('');
  const [valentinkiError, setValentinkiError] = useState('');
  // Настройки оформления — из файла прежней программы (своего места настроек у клиента
  // нет). Читаем их отдельным каналом: показ должен отражать файл, а не кэш.
  const [valentinkiSettingsState, setValentinkiSettingsState] = useState<ValentinkiSettings | null>(null);
  /**
   * Запуск оформления вручную — только там, где он вообще возможен.
   *
   * Пока оператор не выбрал, что делать с прежней отдельной программой, натив включать
   * нельзя (два источника оформления на одной машине быть не должно) — кнопка запуска в
   * этом состоянии обещала бы отказ. Значит, в этом состоянии остаются только две кнопки
   * выбора.
   */
  const canStartOverlay = Boolean(
    valentinki && !(valentinki.legacyChoice === '' && valentinki.legacyInstalled),
  );

  function formatError(e: unknown): string {
    if (e == null) return 'unknown error';
    if (typeof e === 'string') return e;
    if (e instanceof Error) return e.message || String(e);
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }

  function formatCriticalTs(value: number): string {
    const ts = Number(value);
    if (!Number.isFinite(ts) || ts <= 0) return '—';
    return new Date(ts).toLocaleString('ru-RU');
  }

  async function copyText(text: string) {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCriticalStatus('Скопировано в буфер обмена.');
        setTimeout(() => setCriticalStatus(''), 2000);
        return;
      }
      setCriticalStatus('Буфер обмена недоступен в этом окружении.');
      setTimeout(() => setCriticalStatus(''), 3000);
    } catch (e) {
      setCriticalStatus(`Ошибка копирования: ${formatError(e)}`);
      setTimeout(() => setCriticalStatus(''), 3000);
    }
  }

  async function refreshCriticalEvents() {
    try {
      setCriticalLoading(true);
      const role = String(authUser?.role ?? profileUser?.role ?? '').trim().toLowerCase();
      if (role !== 'superadmin') {
        setCriticalEvents([]);
        setCriticalStatus('');
        return;
      }
      const r = await window.matrica.diagnostics.criticalEventsList({ days: 3, limit: 300 });
      if (r?.ok) {
        setCriticalEvents(Array.isArray(r.events) ? (r.events as CriticalEventItem[]) : []);
        setCriticalStatus('');
      } else {
        setCriticalStatus(`Ошибка загрузки критичных событий: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setCriticalStatus(`Ошибка загрузки критичных событий: ${formatError(e)}`);
    } finally {
      setCriticalLoading(false);
    }
  }

  async function handleDeleteCriticalEvent(eventId: string) {
    const id = String(eventId ?? '').trim();
    if (!id) return;
    const ev = criticalEvents.find((e) => String(e.id) === id);
    const ok = await confirmModal({
      detail: `Будет удалена из локальной истории запись о критическом событии${ev ? `: «${(ev.title || ev.eventCode || '').trim() || id}»` : ''}.`,
    });
    if (!ok) return;
    try {
      setCriticalDeletingId(id);
      const r = await window.matrica.diagnostics.criticalEventsDelete({ id });
      if (r?.ok) {
        setCriticalEvents((prev) => prev.filter((ev) => String(ev.id) !== id));
        setCriticalStatus(r.deleted === true ? 'Событие удалено из истории.' : 'Событие уже было удалено ранее.');
        setTimeout(() => setCriticalStatus(''), 3000);
      } else {
        setCriticalStatus(`Ошибка удаления события: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setCriticalStatus(`Ошибка удаления события: ${formatError(e)}`);
    } finally {
      setCriticalDeletingId('');
    }
  }

  async function handleClearAllCriticalEvents() {
    if (criticalEvents.length === 0) return;
    const ok = await confirmModal({
      detail: `Будут удалены все записи о критических событиях из локальной истории (${criticalEvents.length} шт.). Действие необратимо.`,
    });
    if (!ok) return;
    try {
      setCriticalClearingAll(true);
      const r = await window.matrica.diagnostics.criticalEventsClear();
      if (r?.ok) {
        setCriticalEvents([]);
        const deleted = Number(r.deleted ?? 0);
        setCriticalStatus(deleted > 0 ? `Удалено событий: ${deleted}.` : 'Список уже был пуст.');
        setTimeout(() => setCriticalStatus(''), 3000);
      } else {
        setCriticalStatus(`Ошибка очистки списка событий: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setCriticalStatus(`Ошибка очистки списка событий: ${formatError(e)}`);
    } finally {
      setCriticalClearingAll(false);
    }
  }

  async function refreshLoggingConfig() {
    try {
      const r = await window.matrica.logging.getConfig();
      if (r.ok) {
        setLoggingEnabled(r.enabled);
        setLoggingMode(r.mode);
      } else {
        setStatus(`Ошибка загрузки: ${formatError(r.error)}`);
      }
    } catch (e) {
      setStatus(`Ошибка: ${formatError(e)}`);
    }
  }

  async function loadSettings() {
    try {
      setLoading(true);
      await refreshLoggingConfig();
      const auth = await window.matrica.auth.status().catch(() => null);
      if (auth?.loggedIn) {
        setAuthUser(auth.user ?? null);
        const perms = (auth as any).permissions ?? {};
        setBackupPerms({ view: perms['backups.view'] === true, run: perms['backups.run'] === true });
        const p = await window.matrica.auth.profileGet().catch(() => null);
        if (p && (p as any).ok && (p as any).profile) {
          const profile = (p as any).profile;
          setProfileUser({
            login: String(profile.login ?? auth.user?.username ?? ''),
            role: String(profile.role ?? auth.user?.role ?? ''),
          });
          setTelegramLogin(String(profile.telegramLogin ?? '').trim());
          setMaxLogin(String(profile.maxLogin ?? '').trim());
        } else if (auth.user) {
          setProfileUser({ login: String(auth.user.username ?? ''), role: String(auth.user.role ?? '') });
          setTelegramLogin('');
          setMaxLogin('');
        }
      } else {
        setCriticalEvents([]);
      }
    } finally {
      setLoading(false);
    }
  }

  async function refreshBackups() {
    try {
      setBackupLoading(true);
      const st = await window.matrica.backups.status().catch(() => null);
      if (st && (st as any).ok === true) setBackupStatus({ mode: (st as any).mode, backupDate: (st as any).backupDate ?? null });

      const r = await window.matrica.backups.nightlyList();
      if (!r.ok) {
        setStatus(`Ошибка резервных копий: ${formatError(r.error)}`);
        return;
      }
      setBackupList(r.backups ?? []);
    } catch (e) {
      setStatus(`Ошибка резервных копий: ${formatError(e)}`);
    } finally {
      setBackupLoading(false);
    }
  }

  async function refreshE2eStatus() {
    try {
      setE2eLoading(true);
      const r = await window.matrica.e2eKeys.status();
      if (r.ok) {
        setE2eStatus({
          enabled: r.enabled,
          primaryPresent: r.primaryPresent,
          previousCount: r.previousCount,
          updatedAt: r.updatedAt,
        });
      } else {
        setE2eStatus(null);
      }
    } catch {
      setE2eStatus(null);
    } finally {
      setE2eLoading(false);
    }
  }

  async function handleResetUpdates() {
    if (!window.confirm('Сбросить кэш обновлений и начать загрузку заново?')) return;
    try {
      setUpdateResetLoading(true);
      const r = await window.matrica.update.reset();
      if (r?.ok) {
        setStatus('Кэш обновлений очищен. При следующей проверке начнется новая загрузка.');
        setTimeout(() => setStatus(''), 4000);
      } else {
        setStatus(`Ошибка сброса обновлений: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setStatus(`Ошибка сброса обновлений: ${formatError(e)}`);
    } finally {
      setUpdateResetLoading(false);
    }
  }

  async function refreshUpdateDownloadDir() {
    try {
      const r = await window.matrica.update.downloadDirGet();
      if (r?.ok) {
        setUpdateDownloadDir(String(r.path ?? '').trim());
      } else if (r?.error) {
        setStatus(`Ошибка чтения папки обновлений: ${formatError(r.error)}`);
      }
    } catch (e) {
      setStatus(`Ошибка чтения папки обновлений: ${formatError(e)}`);
    }
  }

  async function handlePickUpdateDownloadDir() {
    try {
      setUpdateDirLoading(true);
      const r = await window.matrica.update.downloadDirPick();
      if (r?.ok) {
        setUpdateDownloadDir(String(r.path ?? '').trim());
        setStatus('Папка для файла обновления сохранена.');
        setTimeout(() => setStatus(''), 3000);
        return;
      }
      if (String(r?.error ?? '') !== 'cancelled') {
        setStatus(`Ошибка выбора папки обновлений: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setStatus(`Ошибка выбора папки обновлений: ${formatError(e)}`);
    } finally {
      setUpdateDirLoading(false);
    }
  }

  async function handleResetLocalDb() {
    if (
      !window.confirm(
        'Сбросить локальную базу данных? Все локальные данные, настройки и авторизация будут удалены. Клиент перезапустится и попросит вход заново.',
      )
    )
      return;
    try {
      setLocalDbResetLoading(true);
      const r = await window.matrica.sync.resetLocalDb();
      if (r?.ok) {
        setStatus('Локальная база очищена. Клиент перезапускается...');
      } else {
        setStatus(`Ошибка сброса базы: ${formatError(r?.error ?? 'unknown error')}`);
      }
    } catch (e) {
      setStatus(`Ошибка сброса базы: ${formatError(e)}`);
    } finally {
      setLocalDbResetLoading(false);
    }
  }

  async function handleFullSync() {
    if (!window.confirm('Запустить полную синхронизацию без сброса базы? Это может занять много времени.')) return;
    try {
      setFullSyncLoading(true);
      setStatus('Полная синхронизация запущена...');
      const r = await window.matrica.sync.fullPull();
      if (r.ok) setStatus(`Полная синхронизация завершена: push=${r.pushed}, pull=${r.pulled}.`);
      else setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
    } catch (e) {
      setStatus(`Ошибка: ${formatError(e)}`);
    } finally {
      setFullSyncLoading(false);
      setTimeout(() => setStatus(''), 6000);
    }
  }

  async function refreshServerHealth(baseUrlOverride?: string) {
    setServerStatus('Проверяю сервер...');
    const base = (baseUrlOverride ?? apiBaseUrl ?? '').trim();
    const r = await window.matrica.server.health().catch((e) => ({ ok: false as const, url: base, error: String(e) }));
    setServerInfo(r);
    setServerStatus(r.ok ? '' : `Ошибка: ${r.error}`);
  }

  async function loadSyncConnectionSettings() {
    const cfg = await window.matrica.sync.configGet().catch(() => null);
    if (cfg?.ok && cfg.apiBaseUrl) setApiBaseUrl(cfg.apiBaseUrl);

    const v = await window.matrica.app.version().catch(() => null);
    if (v?.ok && v.version) setClientVersion(v.version);

    await refreshServerHealth(cfg?.ok && cfg.apiBaseUrl ? cfg.apiBaseUrl : undefined);
  }

  useEffect(() => {
    void loadSettings();
    void refreshE2eStatus();
    void refreshUpdateDownloadDir();
    void loadSyncConnectionSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only initial load of settings/profile/server state; the loaders are body-declared and re-running them on identity churn would refetch and overwrite in-progress user edits every render
  }, []);

  // Список бэкапов — только при праве backups.view (см. backupPerms выше).
  useEffect(() => {
    if (backupPerms.view) void refreshBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on backupPerms.view only; refreshBackups is a body-declared fetcher (closes over body-declared formatError) and listing it would refetch the backup list on every render
  }, [backupPerms.view]);

  useEffect(() => {
    // Свёрнутое окно и скрытая вкладка не опрашиваются: pollWhenVisible знает про первое,
    // латч видимости — про второе (подписка mount-only, флаг читается внутри колбэка).
    const stop = pollWhenVisible(() => {
      if (!tabVisibleRef.current) return;
      void refreshLoggingConfig();
    }, 30_000);
    return () => stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only 30s polling subscription; tabVisibleRef is a stable ref, and re-subscribing on refreshLoggingConfig identity churn would reset the poll every render
  }, []);

  useEffect(() => {
    const role = String(authUser?.role ?? profileUser?.role ?? '').trim().toLowerCase();
    if (role !== 'superadmin') return;
    void refreshCriticalEvents();
    const stop = pollWhenVisible(() => {
      if (!tabVisibleRef.current) return;
      void refreshCriticalEvents();
    }, 60_000);
    return () => stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- polling subscription intentionally keyed on the role only; tabVisibleRef is a stable ref, and listing refreshCriticalEvents would reset the poll every render
  }, [authUser?.role, profileUser?.role]);

  useEffect(() => {
    setUiTheme(props.uiPrefs.theme);
    setChatSide(props.uiPrefs.chatSide);
    setEnterAsTab(props.uiPrefs.enterAsTab === true);
  }, [props.uiPrefs]);

  // Состояние оформления и ход действия: оператор видит «проверяю… / убираю…», а не гадает,
  // не нажата ли кнопка.
  useEffect(() => {
    const off = window.matrica.clientOps.valentinki.onProgress((progress) => {
      setValentinkiStatus(progress.message);
      if (progress.phase === 'error') setValentinkiError(progress.message);
    });
    void (async () => {
      try {
        setValentinki(await window.matrica.clientOps.valentinki.status());
        setValentinkiSettingsState(await window.matrica.clientOps.valentinki.settings());
      } catch {
        setValentinki(null);
      }
    })();
    return off;
  }, []);

  /**
   * Поднять нативное оформление (оверлей).
   *
   * Отказ — с причиной: при выборе «оставить» оформление ведёт отдельная программа, а без
   * решения мы второй источник оформления поднимать не вправе.
   */
  async function startValentinki() {
    setValentinkiBusy(true);
    setValentinkiError('');
    setValentinkiStatus('Запускаю оформление…');
    try {
      const res = await window.matrica.clientOps.valentinki.launch();
      if (!res.ok) {
        setValentinkiError(res.error);
        setValentinkiStatus('');
        return;
      }
      setValentinki(res.state);
      setValentinkiStatus('Оформление запущено.');
    } catch (e) {
      const text = `Не удалось запустить оформление: ${formatError(e)}`;
      setValentinkiError(text);
      setValentinkiStatus('');
    } finally {
      setValentinkiBusy(false);
    }
  }

  /** Снять нативное оформление. */
  async function stopValentinki() {
    setValentinkiBusy(true);
    setValentinkiError('');
    try {
      await window.matrica.clientOps.valentinki.stop();
      setValentinki(await window.matrica.clientOps.valentinki.status());
      setValentinkiStatus('Оформление остановлено.');
    } catch (e) {
      setValentinkiError(`Не удалось остановить оформление: ${formatError(e)}`);
      setValentinkiStatus('');
    } finally {
      setValentinkiBusy(false);
    }
  }

  /**
   * Решение по отдельной программе «Валентинки»: **заменить нативной** или **оставить**.
   *
   * Одно решение на машину: пока его нет, нативное оформление не включается — двух
   * источников оформления на одной машине быть не должно.
   */
  async function chooseValentinkiLegacy(choice: 'replace' | 'keep') {
    setValentinkiBusy(true);
    setValentinkiError('');
    setValentinkiStatus(
      choice === 'replace' ? 'Убираю прежнюю программу оформления…' : 'Отключаю нативное оформление…',
    );
    try {
      const res = await window.matrica.clientOps.valentinki.legacyChoice(choice);
      if (!res.ok) {
        setValentinkiError(res.error);
        setValentinkiStatus('');
        return;
      }
      setValentinki(res.state);
      setValentinkiStatus(
        res.choice === 'replace'
          ? 'Прежняя программа убрана, оформление рисует «Матрица РМЗ».'
          : 'Отдельная программа оставлена, нативное оформление выключено.',
      );
      // Частичный снос — предупреждение оператору (программа убрана не полностью).
      if (res.warning) setValentinkiError(res.warning);
    } catch (e) {
      const text = `Не удалось выполнить выбор: ${formatError(e)}`;
      setValentinkiError(text);
      setValentinkiStatus('');
    } finally {
      setValentinkiBusy(false);
    }
  }

  /**
   * Переключить настройку оформления прямо здесь (заказ владельца 07.12.2026).
   *
   * Настройки пишутся в файл самой программы «Валентинки» — своего места настроек у клиента
   * нет (ADR-0004, п.4). Утилиты перечитывают файл раз в секунду: переключение действует
   * сразу, без перезапуска программы.
   */
  async function toggleValentinkiSetting(key: keyof ValentinkiSettings, value: boolean | number) {
    setValentinkiBusy(true);
    setValentinkiError('');
    setValentinkiStatus('Сохраняю настройку оформления…');
    try {
      const res = await window.matrica.clientOps.valentinki.setSettings({
        [key]: value,
      } as Partial<ValentinkiSettings>);
      if (!res.ok) {
        setValentinkiError(res.error);
        setValentinkiStatus('');
        return;
      }
      setValentinkiSettingsState(res.settings);
      setValentinkiStatus('Сохранено. Оформление применилось сразу.');
    } catch (e) {
      setValentinkiError(`Не удалось сохранить настройку: ${formatError(e)}`);
      setValentinkiStatus('');
    } finally {
      setValentinkiBusy(false);
    }
  }

  // Настройки интерфейса: глобальные дефолты и личные настройки оператора.
  // Личные читают все (владелец 29.12.2026), глобальные меняет только суперадмин.
  useEffect(() => {
    void window.matrica.settings.uiControlGet().then((r: any) => {
      if (!r?.ok || !r?.globalDefaults) return;
      const defaults = r.globalDefaults as UiControlSettings;
      setGlobalUiDefaults(defaults);
      setPersonalUiSettings((r.userSettings as UiControlSettings | null) ?? null);
      setListBehavior({ ...DEFAULT_LIST_BEHAVIOR_SETTINGS, ...(defaults.listBehavior ?? {}) });
    }).catch(() => {});
  }, [authUser?.role, profileUser?.role]);

  /**
   * Сохраняет правила поведения списков в ГЛОБАЛЬНЫЕ дефолты программы.
   * Личных отступлений нет (D-248): правило одно, и меняет его суперадмин.
   */
  async function handleSaveListBehavior(next: ListBehaviorSettings) {
    const current = globalUiDefaults;
    if (!current) {
      setListBehaviorStatus('Глобальные настройки не загружены — обновите страницу.');
      return;
    }
    setListBehavior(next);
    setListBehaviorStatus('Сохранение...');
    try {
      const res = await window.matrica.settings.uiControlSetGlobal({
        uiSettings: { ...current, listBehavior: next },
        bumpVersion: true,
      });
      if (!res?.ok) {
        setListBehaviorStatus(`Ошибка сохранения: ${formatError(res?.error ?? 'unknown error')}`);
        return;
      }
      setGlobalUiDefaults((res.globalDefaults as UiControlSettings) ?? current);
      setListBehaviorStatus('Правила сохранены — действуют во всех списках программы.');
      // Правило должно начать действовать СЕЙЧАС, а не после перезапуска клиента.
      // Раньше здесь стояло только обещание в тексте: настройки сохранялись, но
      // клиент их не перечитывал ⇒ «меняется в одном месте — действует везде»
      // было неправдой до следующего входа (обработчик масштаба так и делает).
      props.onUiControlRefresh?.();
    } catch (e) {
      setListBehaviorStatus(`Ошибка сохранения: ${formatError(e)}`);
    }
  }

  /**
   * Глобальный переключатель масштаба (владелец 24.11.2026, промт КАРМАНА #118):
   * один пресет уменьшает/увеличивает все элементы программы разом — шрифты, кнопки,
   * поля, строки. Сохраняется в глобальные дефолты программы (их меняет суперадмин),
   * а не в личные настройки: масштаб — свойство рабочего места, как и режим планшета.
   */
  async function handleSetUiScale(presetId: UiPresetId) {
    const current = globalUiDefaults;
    if (!current) {
      setUiScaleStatus('Глобальные настройки не загружены — обновите страницу.');
      return;
    }
    setUiScaleStatus('Сохранение...');
    try {
      const res = await window.matrica.settings.uiControlSetGlobal({
        uiSettings: { ...current, presets: { ...current.presets, defaultPresetId: presetId } },
        bumpVersion: true,
      });
      if (!res?.ok) {
        setUiScaleStatus(`Ошибка сохранения: ${formatError(res?.error ?? 'unknown error')}`);
        return;
      }
      setGlobalUiDefaults((res.globalDefaults as UiControlSettings) ?? current);
      setUiScaleStatus(`Масштаб интерфейса: ${UI_PRESET_LABELS[presetId]} — действует во всей программе.`);
      props.onUiControlRefresh?.();
    } catch (e) {
      setUiScaleStatus(`Ошибка сохранения: ${formatError(e)}`);
    }
  }

  /** Эффективные настройки оператора: глобальные + его личные. */
  const personalUiBase = globalUiDefaults
    ? personalUiSettings
      ? mergeUiControlSettings(globalUiDefaults, personalUiSettings)
      : sanitizeUiControlSettings(globalUiDefaults)
    : null;

  async function savePersonalUi(next: UiControlSettings, message: string) {
    setPersonalUiStatus('Сохранение...');
    try {
      const res = await window.matrica.settings.uiControlSetUser({ uiSettings: next });
      if (!res?.ok) {
        setPersonalUiStatus(`Ошибка сохранения: ${formatError(res?.error ?? 'unknown error')}`);
        return;
      }
      setPersonalUiSettings(res.userSettings ?? next);
      setPersonalUiStatus(message);
      props.onUiControlRefresh?.();
    } catch (e) {
      setPersonalUiStatus(`Ошибка сохранения: ${formatError(e)}`);
    }
  }

  /**
   * Меняем активный профиль (пресет) личных настроек. Верхние поля — производные
   * от профиля: `sanitizeUiControlSettings` собирает их из `presets.profiles`, поэтому
   * править надо именно профиль, иначе правка потеряется.
   */
  function applyPersonalUi(
    mutate: (tuning: UiControlSettings['presets']['profiles'][UiPresetId]) => UiControlSettings['presets']['profiles'][UiPresetId],
    message: string,
  ) {
    if (!personalUiBase) return;
    const activeId = personalUiBase.presets.defaultPresetId;
    const activeTuning = personalUiBase.presets.profiles[activeId];
    const next = sanitizeUiControlSettings({
      ...personalUiBase,
      presets: {
        ...personalUiBase.presets,
        editorPresetId: activeId,
        profiles: {
          ...personalUiBase.presets.profiles,
          [activeId]: mutate(activeTuning),
        },
      },
    });
    void savePersonalUi(next, message);
  }

  function applyPersonalPreset(presetId: UiPresetId) {
    if (!personalUiBase) return;
    const next = sanitizeUiControlSettings({
      ...personalUiBase,
      presets: { ...personalUiBase.presets, defaultPresetId: presetId, editorPresetId: presetId },
    });
    void savePersonalUi(next, `Личный масштаб интерфейса: ${UI_PRESET_LABELS[presetId]}`);
  }

  async function handleToggleLogging() {
    try {
      setStatus('Сохранение...');
      const newValue = !loggingEnabled;
      const r = await window.matrica.logging.setEnabled(newValue);
      if (r.ok) {
        setLoggingEnabled(newValue);
        setStatus(newValue ? 'Отправка логов включена' : 'Отправка логов отключена');
        setTimeout(() => setStatus(''), 2000);
      } else {
        setStatus(`Ошибка: ${formatError(r.error)}`);
      }
    } catch (e) {
      setStatus(`Ошибка: ${formatError(e)}`);
    }
  }

  async function handleSetLoggingMode(mode: 'dev' | 'prod') {
    try {
      setStatus('Сохранение...');
      const r = await window.matrica.logging.setMode(mode);
      if (r.ok) {
        setLoggingMode(r.mode);
        setStatus(mode === 'dev' ? 'Режим логирования: разработка' : 'Режим логирования: прод');
        setTimeout(() => setStatus(''), 2000);
      } else {
        setStatus(`Ошибка: ${formatError((r as any).error)}`);
      }
    } catch (e) {
      setStatus(`Ошибка: ${formatError(e)}`);
    }
  }

  async function handleChangePassword() {
    if (!authUser?.id) {
      setPwStatus('Требуется вход в систему.');
      return;
    }
    const cur = pwCurrent.trim();
    const next = pwNew.trim();
    const repeat = pwRepeat.trim();
    if (!cur || !next) {
      setPwStatus('Введите текущий и новый пароль.');
      return;
    }
    if (next !== repeat) {
      setPwStatus('Новый пароль и подтверждение не совпадают.');
      return;
    }
    setPwStatus('Смена пароля...');
    const r = await window.matrica.auth.changePassword({ currentPassword: cur, newPassword: next });
    if (r.ok) {
      setPwStatus('Пароль обновлён.');
      setPwCurrent('');
      setPwNew('');
      setPwRepeat('');
    } else {
      setPwStatus(`Ошибка: ${formatError(r.error)}`);
    }
  }

  async function handleSaveUiPrefs() {
    const r = await window.matrica.settings.uiSet({ theme: uiTheme, chatSide, enterAsTab });
    if (r && (r as any).ok) {
      props.onUiPrefsChange({
        theme: (r as any).theme,
        chatSide: (r as any).chatSide,
        enterAsTab: (r as any).enterAsTab === true,
        displayPrefs: props.uiPrefs.displayPrefs,
      });
      setStatus('Настройки интерфейса сохранены.');
      setTimeout(() => setStatus(''), 2000);
    } else {
      setStatus(`Ошибка: ${formatError((r as any)?.error ?? 'unknown error')}`);
    }
  }

  async function handleLogout() {
    setStatus('Выход из аккаунта...');
    await window.matrica.auth.logout({});
    setStatus('');
    props.onLogout();
  }

  async function handleSaveMessengers() {
    try {
      setMessengerStatus('Сохранение...');
      const r = await window.matrica.auth.profileUpdate({
        telegramLogin: telegramLogin.trim() || null,
        maxLogin: maxLogin.trim() || null,
      });
      if (r.ok) {
        setMessengerStatus('Мессенджеры обновлены.');
        const profile = (r as any).profile ?? null;
        if (profile) {
          setTelegramLogin(String(profile.telegramLogin ?? '').trim());
          setMaxLogin(String(profile.maxLogin ?? '').trim());
        }
        setTimeout(() => setMessengerStatus(''), 2000);
      } else {
        setMessengerStatus(`Ошибка: ${formatError((r as any).error)}`);
      }
    } catch (e) {
      setMessengerStatus(`Ошибка: ${formatError(e)}`);
    }
  }

  if (loading) {
    return <div style={{ padding: 20, color: 'var(--muted)' }}>Загрузка настроек...</div>;
  }

  const isSuperadmin = String(authUser?.role ?? profileUser?.role ?? '').trim().toLowerCase() === 'superadmin';

  const sectionBaseStyle: React.CSSProperties = {
    border: '1px solid var(--border)',
    borderRadius: 12,
    padding: 16,
  };

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ marginTop: 0, marginBottom: 14 }}>Настройки</h2>
      {/* ИИваныч в разделе (промт КАРМАНА #176, разрез 4): открывает тот же чат
          «ИИваныча» с вопросом, в котором едет контекст раздела «Настройки». */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <AiSectionButton section="settings" />
      </div>

      {status && (
        <div
          style={{
            marginBottom: 14,
            padding: 12,
            background: status.startsWith('Ошибка') ? 'rgba(248, 113, 113, 0.16)' : 'rgba(34, 197, 94, 0.16)',
            color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--success)',
            borderRadius: 10,
          }}
        >
          {status}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(480px, 1fr))', gap: 14, alignItems: 'start' }}>
        <div style={{ ...sectionBaseStyle, background: 'rgba(59, 130, 246, 0.08)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Профиль пользователя</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Основные данные пользователя и рабочие контакты.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 10, alignItems: 'center' }}>
            <div style={{ color: 'var(--muted)' }}>Логин</div>
            <div style={{ fontWeight: 700 }}>{profileUser?.login ?? authUser?.username ?? '—'}</div>
            <div style={{ color: 'var(--muted)' }}>Роль</div>
            <div style={{ fontWeight: 700 }}>{profileUser?.role ?? authUser?.role ?? '—'}</div>
            <div style={{ color: 'var(--muted)' }}>Telegram</div>
            <input
              value={telegramLogin}
              onChange={(e) => setTelegramLogin(e.target.value)}
              placeholder="@username"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
            <div style={{ color: 'var(--muted)' }}>MAX</div>
            <input
              value={maxLogin}
              onChange={(e) => setMaxLogin(e.target.value)}
              placeholder="логин"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => void handleSaveMessengers()}>
              Сохранить мессенджеры
            </Button>
            {messengerStatus && <span style={{ color: 'var(--muted)', fontSize: 12 }}>{messengerStatus}</span>}
          </div>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(16, 185, 129, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Интерфейс</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Часто используемые настройки внешнего вида и поведения.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 10, alignItems: 'center' }}>
            <div style={{ color: 'var(--muted)' }}>Цветовая схема</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant={uiTheme === 'auto' ? 'primary' : 'ghost'} onClick={() => setUiTheme('auto')}>
                Авто
              </Button>
              <Button variant={uiTheme === 'light' ? 'primary' : 'ghost'} onClick={() => setUiTheme('light')}>
                Светлая
              </Button>
              <Button variant={uiTheme === 'dark' ? 'primary' : 'ghost'} onClick={() => setUiTheme('dark')}>
                Тёмная
              </Button>
              <Button variant={uiTheme === 'warm' ? 'primary' : 'ghost'} onClick={() => setUiTheme('warm')}>
                Тёплая
              </Button>
            </div>
            <div style={{ color: 'var(--muted)' }}>Чат в интерфейсе</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant={chatSide === 'right' ? 'primary' : 'ghost'} onClick={() => setChatSide('right')}>
                Справа
              </Button>
              <Button variant={chatSide === 'left' ? 'primary' : 'ghost'} onClick={() => setChatSide('left')}>
                Слева
              </Button>
            </div>
            <div style={{ color: 'var(--muted)' }}>Enter как Tab</div>
            <div style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant={enterAsTab ? 'primary' : 'ghost'} onClick={() => setEnterAsTab(true)}>
                  Включено
                </Button>
                <Button variant={!enterAsTab ? 'primary' : 'ghost'} onClick={() => setEnterAsTab(false)}>
                  Выключено
                </Button>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                Enter — переход к следующему полю, Shift+Enter — к предыдущему.
              </div>
            </div>
            <div style={{ color: 'var(--muted)' }}>Оформление</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant={props.decor === 'strict' ? 'primary' : 'ghost'} onClick={() => props.onDecorChange?.('strict')}>
                Простое
              </Button>
              <Button variant={props.decor === 'fancy' ? 'primary' : 'ghost'} onClick={() => props.onDecorChange?.('fancy')}>
                Объёмное
              </Button>
            </div>
            <div style={{ color: 'var(--muted)' }}>Палитра</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant={props.palette === 'classic' ? 'primary' : 'ghost'} onClick={() => props.onPaletteChange?.('classic')}>Синяя</Button>
              <Button variant={props.palette === 'emerald' ? 'primary' : 'ghost'} onClick={() => props.onPaletteChange?.('emerald')}>Изумрудная</Button>
              <Button variant={props.palette === 'terracotta' ? 'primary' : 'ghost'} onClick={() => props.onPaletteChange?.('terracotta')}>Терракотовая</Button>
              <Button variant={props.palette === 'lilac' ? 'primary' : 'ghost'} onClick={() => props.onPaletteChange?.('lilac')}>Сиреневая</Button>
              <Button variant={props.palette === 'graphite' ? 'primary' : 'ghost'} onClick={() => props.onPaletteChange?.('graphite')}>Графитовая</Button>
            </div>
            {props.onTabletToggle != null && (
              <>
                <div style={{ color: 'var(--muted)' }}>Режим планшета</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button variant="ghost" onClick={() => props.onTabletToggle?.()}>
                    Сейчас: {props.uiMode ? UI_MODE_LABELS[props.uiMode] : '—'} ⇄
                  </Button>
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  Переключает по кругу: крупно → мелко → как на ПК. Точный размер выбирается
                  кнопками ниже.
                </div>
              </>
            )}
            {props.onUiModeChange != null && (
              <>
                <div style={{ color: 'var(--muted)' }}>Размер интерфейса на планшете</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(['tablet', 'compact', 'comp'] as const).map((mode) => (
                    <Button
                      key={mode}
                      variant={props.uiMode === mode ? 'primary' : 'ghost'}
                      onClick={() => props.onUiModeChange?.(mode)}
                    >
                      {UI_MODE_LABELS[mode]}
                    </Button>
                  ))}
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  «Мелко» — интерфейс под стилус: кнопки и строки меньше, на экране планшета
                  помещается больше. Применяется сразу и хранится на этом устройстве.
                </div>
              </>
            )}
            {personalUiBase && (
              <>
                <div style={{ color: 'var(--muted)' }}>Мой масштаб интерфейса</div>
                <div style={{ display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {UI_PRESET_IDS.map((id) => (
                      <Button
                        key={id}
                        variant={personalUiBase.presets.defaultPresetId === id ? 'primary' : 'ghost'}
                        onClick={() => applyPersonalPreset(id)}
                      >
                        {UI_PRESET_LABELS[id]}
                      </Button>
                    ))}
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Меняет размеры шрифтов, кнопок и полей только у вас — другие пользователи не
                    затронуты.
                  </div>
                </div>
                <div style={{ color: 'var(--muted)' }}>Размер кнопок и полей</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {[0.8, 0.9, 1, 1.1, 1.2].map((scale) => (
                    <Button
                      key={scale}
                      variant={Math.abs(personalUiBase.global.uiScale - scale) < 0.001 ? 'primary' : 'ghost'}
                      onClick={() =>
                        applyPersonalUi(
                          (t) => ({ ...t, global: { ...t.global, uiScale: scale } }),
                          `Размер кнопок и полей: ${Math.round(scale * 100)}%`,
                        )
                      }
                    >
                      {Math.round(scale * 100)}%
                    </Button>
                  ))}
                </div>
                <div style={{ color: 'var(--muted)' }}>Шрифт списков</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      applyPersonalUi(
                        (t) => ({ ...t, lists: { ...t.lists, fontSize: Math.max(9, t.lists.fontSize - 1) } }),
                        'Шрифт списков уменьшен',
                      )
                    }
                  >
                    −
                  </Button>
                  <span style={{ minWidth: 44, textAlign: 'center' }}>{personalUiBase.lists.fontSize}px</span>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      applyPersonalUi(
                        (t) => ({ ...t, lists: { ...t.lists, fontSize: Math.min(24, t.lists.fontSize + 1) } }),
                        'Шрифт списков увеличен',
                      )
                    }
                  >
                    +
                  </Button>
                </div>
                <div style={{ color: 'var(--muted)' }}>Шрифт карточек</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      applyPersonalUi(
                        (t) => ({ ...t, cards: { ...t.cards, fontSize: Math.max(9, t.cards.fontSize - 1) } }),
                        'Шрифт карточек уменьшен',
                      )
                    }
                  >
                    −
                  </Button>
                  <span style={{ minWidth: 44, textAlign: 'center' }}>{personalUiBase.cards.fontSize}px</span>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      applyPersonalUi(
                        (t) => ({ ...t, cards: { ...t.cards, fontSize: Math.min(24, t.cards.fontSize + 1) } }),
                        'Шрифт карточек увеличен',
                      )
                    }
                  >
                    +
                  </Button>
                </div>
                <div style={{ color: 'var(--muted)' }}>Отступы строк списка (вверху/внизу)</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {[0, 1, 2, 3].map((value) => (
                    <Button
                      key={value}
                      variant={personalUiBase.lists.rowPaddingY === value ? 'primary' : 'ghost'}
                      onClick={() =>
                        applyPersonalUi(
                          (t) => ({ ...t, lists: { ...t.lists, rowPaddingY: value } }),
                          `Отступы строк списка: ${value}px`,
                        )
                      }
                    >
                      {value} px
                    </Button>
                  ))}
                </div>
                <div style={{ color: 'var(--muted)' }}>Отступы строк списка (слева/справа)</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {[2, 4, 6, 8, 10].map((value) => (
                    <Button
                      key={value}
                      variant={personalUiBase.lists.rowPaddingX === value ? 'primary' : 'ghost'}
                      onClick={() =>
                        applyPersonalUi(
                          (t) => ({ ...t, lists: { ...t.lists, rowPaddingX: value } }),
                          `Отступы строк списка по бокам: ${value}px`,
                        )
                      }
                    >
                      {value} px
                    </Button>
                  ))}
                </div>
                <div style={{ color: 'var(--muted)' }}>Отступы карточек (вверху/внизу)</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {[0, 1, 2, 3].map((value) => (
                    <Button
                      key={value}
                      variant={personalUiBase.cards.rowPaddingY === value ? 'primary' : 'ghost'}
                      onClick={() =>
                        applyPersonalUi(
                          (t) => ({ ...t, cards: { ...t.cards, rowPaddingY: value } }),
                          `Отступы карточек: ${value}px`,
                        )
                      }
                    >
                      {value} px
                    </Button>
                  ))}
                </div>
                {personalUiStatus ? (
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>{personalUiStatus}</div>
                ) : null}
              </>
            )}
            {isSuperadmin && globalUiDefaults && (
              <>
                <div style={{ color: 'var(--muted)' }}>Масштаб интерфейса программы</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {UI_PRESET_IDS.map((id) => (
                    <Button
                      key={id}
                      variant={globalUiDefaults.presets.defaultPresetId === id ? 'primary' : 'ghost'}
                      onClick={() => void handleSetUiScale(id)}
                    >
                      {UI_PRESET_LABELS[id]}
                    </Button>
                  ))}
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  Один переключатель меняет размеры разом: шрифты, кнопки, поля, строки.
                  Действует во всей программе.
                </div>
                {uiScaleStatus ? (
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>{uiScaleStatus}</div>
                ) : null}
              </>
            )}
            <div style={{ color: 'var(--muted)' }}>Это планшет</div>
            <div style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant={isTabletDevice ? 'primary' : 'ghost'} onClick={() => setIsTabletDevice(true)}>
                  Да (цеховой режим)
                </Button>
                <Button variant={!isTabletDevice ? 'primary' : 'ghost'} onClick={() => setIsTabletDevice(false)}>
                  Нет (обычный ПК)
                </Button>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                На планшете в шапке появляется крупная кнопка «Комп/Планшет» — переключает размер
                интерфейса под палец. Применяется сразу и хранится на этом устройстве.
              </div>
            </div>
            <div style={{ color: 'var(--muted)' }}>Операторский пресет меню</div>
            <div style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  variant={operatorMenuPreset ? 'primary' : 'ghost'}
                  onClick={() => setOperatorMenuPreset(true)}
                >
                  Да (только цеховые разделы)
                </Button>
                <Button
                  variant={!operatorMenuPreset ? 'primary' : 'ghost'}
                  onClick={() => setOperatorMenuPreset(false)}
                >
                  Нет (полное меню)
                </Button>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                Пресет сужает меню до разделов «двигатели и всё, что с ними связано». Это НЕ права
                доступа: разделы и на планшете, и на компьютере одни и те же, режет их право и
                членство в разделе. По умолчанию пресет выключен — меню полное. Применяется сразу и
                хранится на этом устройстве.
              </div>
            </div>
            {isAndroidPlatform() && (
              <>
                <div style={{ color: 'var(--muted)' }}>Убирать панели ради данных</div>
                <div style={{ display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <Button
                      variant={chromeAutoHide ? 'primary' : 'ghost'}
                      onClick={() => {
                        writeChromeAutoHidePref(true);
                        setChromeAutoHide(true);
                      }}
                    >
                      Да (на весь экран)
                    </Button>
                    <Button
                      variant={!chromeAutoHide ? 'primary' : 'ghost'}
                      onClick={() => {
                        writeChromeAutoHidePref(false);
                        setChromeAutoHide(false);
                      }}
                    >
                      Нет (всё видно всегда)
                    </Button>
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Шапка, вкладки, кнопки списка и разделы уезжают за край, когда вы листаете
                    данные, — и возвращаются свайпом от язычка у края экрана или нажатием на него.
                    Кнопки сохранения не прячутся никогда.
                  </div>
                </div>
              </>
            )}
            {isSuperadmin && (
              <>
                <div style={{ color: 'var(--muted)' }}>Правила списков</div>
                <div style={{ display: 'grid', gap: 6 }}>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Одно правило на всю программу: перетаскивание с подсветкой, перемещение
                    стрелками по ручке, выделение контуром и контекстное меню — одинаково во
                    всех списках. Личных отступлений нет: меняется здесь — меняется везде.
                  </div>
                  {(
                    [
                      { key: 'dragVisual', label: 'Подсветка при перетаскивании' },
                      { key: 'keyboardMove', label: 'Перемещение стрелками по ручке' },
                      { key: 'lasso', label: 'Выделение контуром (Ctrl + рамка)' },
                      { key: 'contextMenu', label: 'Контекстное меню списка' },
                    ] as Array<{ key: keyof ListBehaviorSettings; label: string }>
                  ).map((item) => (
                    <div key={item.key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Button
                        variant={listBehavior[item.key] ? 'primary' : 'ghost'}
                        onClick={() => void handleSaveListBehavior({ ...listBehavior, [item.key]: !listBehavior[item.key] })}
                      >
                        {listBehavior[item.key] ? 'Включено' : 'Выключено'}
                      </Button>
                      <span style={{ fontSize: 12 }}>{item.label}</span>
                    </div>
                  ))}
                  {listBehaviorStatus ? (
                    <div style={{ color: listBehaviorStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--muted)', fontSize: 12 }}>
                      {listBehaviorStatus}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => void handleSaveUiPrefs()}>
              Сохранить настройки интерфейса
            </Button>
          </div>
        </div>

        {/*
          «Валентинки» — рядом с «Интерфейсом». Оформление рисует нативный оверлей клиента
          (переход на натив, 21.12.2026), а настройки по-прежнему живут в файле прежней
          программы — своего второго места настроек у клиента нет.
        */}
        <div style={{ ...sectionBaseStyle, background: 'rgba(236, 72, 153, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Валентинки</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            {valentinki?.unavailable
              ? 'Праздничное оформление рабочего стола на этом устройстве недоступно.'
              : 'Праздничное оформление рабочего стола: календарь РМЗ, неоновые нитки, фейерверки. Рисует сама «Матрица РМЗ» — отдельно ничего скачивать и устанавливать не нужно.'}
          </p>
          <div style={{ display: 'grid', gap: 8 }}>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>{valentinkiStateText(valentinki)}</div>
            {/* На устройстве, где оформления нет (планшет), кнопок нет: обещать оформление,
                которого не будет, нельзя — показываем честную причину. */}
            {valentinki?.unavailable ? null : (
              <>
                {/* Настройки оформления — прямо здесь, в «Матрице РМЗ» (заказ владельца
                    07.12.2026). Хранятся они в файле прежней программы, и оверлей
                    перечитывает его раз в секунду — переключение действует сразу. */}
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Настройки оформления — здесь, в «Матрице РМЗ». Переключение действует сразу.
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Виджет «Календарь РМЗ» можно перетащить мышью и изменить размер за угол; он
                    всегда поверх остальных окон.
                  </div>
                  {valentinkiSettingsState
                    ? VALENTINKI_TOGGLES.map((item) => (
                        <div key={item.key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <Button
                            variant={valentinkiSettingsState[item.key] ? 'primary' : 'ghost'}
                            disabled={valentinkiBusy || valentinki?.legacyChoice === 'keep'}
                            onClick={() =>
                              void toggleValentinkiSetting(item.key, !valentinkiSettingsState[item.key])
                            }
                          >
                            {valentinkiSettingsState[item.key] ? 'Включено' : 'Выключено'}
                          </Button>
                          <span style={{ fontSize: 12 }}>{item.label}</span>
                        </div>
                      ))
                    : null}
                  {valentinkiSettingsState ? (
                    <>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span style={{ fontSize: 12 }}>Фейерверки запускаются</span>
                        <select
                          value={valentinkiSettingsState.fireworksIntervalMinutes}
                          disabled={valentinkiBusy || valentinki?.legacyChoice === 'keep'}
                          onChange={(e) =>
                            void toggleValentinkiSetting(
                              'fireworksIntervalMinutes',
                              Number(e.target.value),
                            )
                          }
                          style={{
                            padding: '6px 10px',
                            borderRadius: 10,
                            border: '1px solid var(--input-border)',
                            background: 'var(--input-bg)',
                            color: 'var(--text)',
                          }}
                        >
                          {VALENTINKI_FIREWORK_INTERVALS.map((minutes) => (
                            <option key={minutes} value={minutes}>
                              {minutes === 30 ? 'раз в полчаса' : `раз в ${minutes} минут`}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span style={{ fontSize: 12 }}>Салют длится</span>
                        <select
                          value={valentinkiSettingsState.fireworksDurationSeconds}
                          disabled={valentinkiBusy || valentinki?.legacyChoice === 'keep'}
                          onChange={(e) =>
                            void toggleValentinkiSetting(
                              'fireworksDurationSeconds',
                              Number(e.target.value),
                            )
                          }
                          style={{
                            padding: '6px 10px',
                            borderRadius: 10,
                            border: '1px solid var(--input-border)',
                            background: 'var(--input-bg)',
                            color: 'var(--text)',
                          }}
                        >
                          {[5, 10, 15, 30].map((seconds) => (
                            <option key={seconds} value={seconds}>
                              {seconds} секунд
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  ) : null}
                </div>
                {/* Нативное оформление поднимает сам клиент; вручную — только если оператор
                    его остановил (или пока не решён вопрос с прежней программой). Пока решение
                    не принято, кнопки запуска нет: она бы только обещала отказ. */}
                {valentinki?.running ? (
                  <div>
                    <Button variant="ghost" onClick={() => void stopValentinki()} disabled={valentinkiBusy}>
                      Остановить оформление
                    </Button>
                  </div>
                ) : canStartOverlay ? (
                  <div>
                    <Button variant="primary" onClick={() => void startValentinki()} disabled={valentinkiBusy}>
                      Запустить оформление
                    </Button>
                  </div>
                ) : null}
                {/* Решение по отдельной программе — пока его нет, нативное оформление не
                    включается: двух источников оформления на одной машине быть не должно. */}
                {valentinki && !valentinki.unavailable && valentinki.legacyChoice === '' && valentinki.legacyInstalled ? (
                  <div style={{ display: 'grid', gap: 8 }}>
                    <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                      На этой машине стоит отдельная программа «Валентинки». Выберите: заменить её
                      нативным оформлением (программа, её ярлыки и автозапуск будут убраны) или
                      оставить (оформление ведёт она, нативное выключится).
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <Button
                        variant="primary"
                        onClick={() => void chooseValentinkiLegacy('replace')}
                        disabled={valentinkiBusy}
                      >
                        Заменить нативным оформлением
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => void chooseValentinkiLegacy('keep')}
                        disabled={valentinkiBusy}
                      >
                        Оставить отдельную программу
                      </Button>
                    </div>
                  </div>
                ) : null}
                {/* Отдельную программу оставили: настройки ведёт она, клиент в её файл не пишет. */}
                {valentinki?.legacyChoice === 'keep' ? (
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                    Оформление ведёт отдельная программа «Валентинки» — переключатели ниже не
                    действуют: «Матрица РМЗ» в её настройки не пишет.
                  </div>
                ) : null}
              </>
            )}
            {valentinkiStatus ? <div style={{ fontSize: 13 }}>{valentinkiStatus}</div> : null}
            {valentinkiError ? <div style={{ color: 'var(--danger)', fontSize: 13 }}>{valentinkiError}</div> : null}
          </div>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(168, 85, 247, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Смена пароля</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Безопасность вашей учетной записи.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 10, alignItems: 'center' }}>
            <div style={{ color: 'var(--muted)' }}>Текущий пароль</div>
            <input
              type="password"
              value={pwCurrent}
              onChange={(e) => setPwCurrent(e.target.value)}
              placeholder="текущий пароль"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
            <div style={{ color: 'var(--muted)' }}>Новый пароль</div>
            <input
              type="password"
              value={pwNew}
              onChange={(e) => setPwNew(e.target.value)}
              placeholder="новый пароль"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
            <div style={{ color: 'var(--muted)' }}>Повтор пароля</div>
            <input
              type="password"
              value={pwRepeat}
              onChange={(e) => setPwRepeat(e.target.value)}
              placeholder="повтор пароля"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => void handleChangePassword()} disabled={!authUser?.id}>
              Сменить пароль
            </Button>
            {pwStatus && <span style={{ color: 'var(--muted)', fontSize: 12 }}>{pwStatus}</span>}
          </div>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(245, 158, 11, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Аккаунт</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Действия, связанные с сессией пользователя.
          </p>
          <Button variant="ghost" onClick={() => void handleLogout()}>
            Выйти из аккаунта
          </Button>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(14, 165, 233, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Сервер синхронизации</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Обычно не требуется. Используйте при смене адреса сервера или диагностике.
          </p>
          <p style={{ color: 'var(--muted)', marginBottom: 12, fontSize: 12 }}>
            Смена адреса подтверждается отдельным окном программы: адрес применяет оператор, а не интерфейс.
          </p>
          <div style={{ display: 'grid', gap: 10 }}>
            <input
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="http://server:3001"
              style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--text)' }}
            />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button
                variant="ghost"
                onClick={async () => {
                  setApiSaveStatus('Сохраняю...');
                  const r = await window.matrica.sync.configSet({ apiBaseUrl });
                  setApiSaveStatus(r.ok ? 'Сохранено' : `Ошибка: ${formatError((r as any).error ?? 'unknown error')}`);
                  if (r.ok) await refreshServerHealth(apiBaseUrl);
                }}
              >
                Сохранить
              </Button>
              <Button variant="ghost" onClick={() => void refreshServerHealth()}>
                Проверить сервер
              </Button>
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>{apiSaveStatus}</span>
            </div>
            <div style={{ color: 'var(--muted)', fontSize: 12 }}>
              Клиент:{' '}
              <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{clientVersion || '—'}</span>
              {'  '}| Сервер:{' '}
              <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                {serverInfo?.ok ? serverInfo.version ?? '—' : '—'}
              </span>
              {serverInfo?.ok && serverInfo.buildDate && (
                <>
                  {' '}
                  | build: <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{serverInfo.buildDate}</span>
                </>
              )}
            </div>
            <div style={{ color: 'var(--muted)', fontSize: 12 }}>
              Версии клиента и сервера независимы (несовпадение не блокирует синхронизацию).
            </div>
            {serverStatus && <div style={{ color: serverStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--muted)', fontSize: 12 }}>{serverStatus}</div>}
          </div>
        </div>

        {backupPerms.view && (
        <div style={{ ...sectionBaseStyle, background: 'rgba(236, 72, 153, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Ночные резервные копии базы</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Открытие базы в режиме просмотра и запуск ночного бэкапа вручную.
          </p>
          <div style={{ display: 'grid', gap: 10 }}>
            <SearchSelect
              value={backupPick}
              options={backupList.map((b) => ({ id: b.date, label: b.date }))}
              placeholder={backupLoading ? 'Загрузка…' : backupList.length ? 'Выберите дату…' : 'Резервных копий нет'}
              disabled={backupLoading || backupList.length === 0 || backupStatus?.mode === 'backup'}
              onChange={setBackupPick}
            />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={() => void refreshBackups()} variant="ghost" disabled={backupLoading} title="Обновить список резервных копий">
                Обновить
              </Button>
              {backupPerms.run && (
                <Button
                  onClick={() => {
                    void (async () => {
                      setStatus('Запуск резервного копирования…');
                      const r = await window.matrica.backups.nightlyRunNow();
                      if (r.ok) {
                        setStatus('Резервное копирование запущено на сервере.');
                        setTimeout(() => void refreshBackups(), 4000);
                      } else {
                        setStatus(`Ошибка: ${formatError(r.error)}`);
                      }
                    })();
                  }}
                  variant="ghost"
                  disabled={backupLoading}
                  title="Запустить ночной бэкап прямо сейчас на сервере"
                >
                  Сделать бэкап сейчас
                </Button>
              )}
              <Button
                onClick={() => {
                  if (!backupPick) return;
                  void (async () => {
                    setStatus('Загрузка резервной копии…');
                    const r = await window.matrica.backups.nightlyEnter({ date: backupPick });
                    if (r.ok) {
                      setStatus('Открыт режим просмотра резервной копии.');
                      setBackupStatus({ mode: 'backup', backupDate: backupPick });
                    } else {
                      setStatus(`Ошибка: ${formatError(r.error)}`);
                    }
                  })();
                }}
                variant="primary"
                disabled={backupLoading || !backupPick || backupStatus?.mode === 'backup'}
              >
                Открыть резервную копию
              </Button>
              <Button
                onClick={() => {
                  void (async () => {
                    setStatus('Выход из режима просмотра…');
                    const r = await window.matrica.backups.exit();
                    if (r.ok) {
                      setStatus('Возврат к актуальной базе выполнен.');
                      setBackupStatus({ mode: 'live', backupDate: null });
                    } else {
                      setStatus(`Ошибка: ${r.error}`);
                    }
                  })();
                }}
                variant="ghost"
                disabled={backupLoading || backupStatus?.mode !== 'backup'}
              >
                Выйти из режима просмотра
              </Button>
            </div>
            {backupStatus?.mode === 'backup' && (
              <div style={{ color: 'var(--danger)', fontWeight: 800, fontSize: 12 }}>
                Сейчас открыт просмотр: {backupStatus.backupDate ?? '—'}
              </div>
            )}
          </div>
        </div>
        )}

        <div style={{ ...sectionBaseStyle, background: 'rgba(234, 179, 8, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Обновления</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            При проблеме с загрузкой можно очистить кэш обновлений.
          </p>
          <div style={{ marginBottom: 12 }}>
            <div style={{ color: 'var(--muted)', marginBottom: 6 }}>Папка для файла обновления:</div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 10,
                border: '1px solid var(--input-border)',
                background: 'var(--input-bg)',
                color: 'var(--text)',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                wordBreak: 'break-all',
                marginBottom: 8,
              }}
            >
              {updateDownloadDir || '—'}
            </div>
            <Button variant="ghost" disabled={updateDirLoading} onClick={() => void handlePickUpdateDownloadDir()}>
              {updateDirLoading ? 'Открываю Проводник...' : 'Выбрать другую папку'}
            </Button>
          </div>
          <Button variant="ghost" disabled={updateResetLoading} onClick={() => void handleResetUpdates()}>
            Сбросить кэш обновлений
          </Button>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(239, 68, 68, 0.1)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Локальная база</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Редкие операции восстановления: сброс базы и полная пересинхронизация.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="ghost" disabled={localDbResetLoading} onClick={() => void handleResetLocalDb()}>
              Сбросить локальную базу
            </Button>
            <Button variant="ghost" disabled={fullSyncLoading} onClick={() => void handleFullSync()}>
              Полная синхронизация
            </Button>
          </div>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(107, 114, 128, 0.12)' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>Отправка логов на сервер</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Диагностическая опция. Обычно используется при разборе проблем.
          </p>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button onClick={() => void handleToggleLogging()} variant={loggingEnabled ? 'ghost' : 'primary'}>
              {loggingEnabled ? 'Отключить отправку логов' : 'Включить отправку логов'}
            </Button>
            {loggingEnabled && <span style={{ color: 'var(--success)', fontSize: 12 }}>Включено</span>}
            {!loggingEnabled && <span style={{ color: 'var(--muted)', fontSize: 12 }}>Отключено</span>}
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>Режим:</span>
            <Button
              variant={loggingMode === 'prod' ? 'primary' : 'ghost'}
              onClick={() => void handleSetLoggingMode('prod')}
              disabled={!loggingEnabled}
              title="Минимальные логи: только критичные события"
            >
              Прод
            </Button>
            <Button
              variant={loggingMode === 'dev' ? 'primary' : 'ghost'}
              onClick={() => void handleSetLoggingMode('dev')}
              disabled={!loggingEnabled}
              title="Подробные логи для диагностики"
            >
              Разработка
            </Button>
          </div>
        </div>

        <div style={{ ...sectionBaseStyle, background: 'rgba(17, 24, 39, 0.08)', gridColumn: '1 / -1' }}>
          <h3 style={{ marginTop: 0, marginBottom: 10 }}>E2E ключи ledger</h3>
          <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
            Редкий технический раздел для управления ключами шифрования ledger.
          </p>
          {e2eStatus ? (
            <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
              <div className="muted">
                Основной ключ: {e2eStatus.primaryPresent ? 'есть' : 'нет'} • Предыдущих: {e2eStatus.previousCount}
              </div>
              <div className="muted">
                Обновлён: {e2eStatus.updatedAt ? new Date(e2eStatus.updatedAt).toLocaleString('ru-RU') : '—'}
              </div>
            </div>
          ) : (
            <div className="muted" style={{ marginBottom: 12 }}>
              Статус недоступен.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button
              variant="ghost"
              disabled={e2eLoading}
              onClick={async () => {
                setE2eExport('');
                await refreshE2eStatus();
              }}
            >
              Обновить статус
            </Button>
            <Button
              disabled={e2eLoading}
              onClick={async () => {
                setE2eLoading(true);
                const r = await window.matrica.e2eKeys.export();
                if (r.ok) {
                  setE2eExport(JSON.stringify(r.ring, null, 2));
                } else {
                  setStatus(`Ошибка экспорта ключей: ${formatError((r as any).error)}`);
                }
                setE2eLoading(false);
              }}
            >
              Экспорт ключей
            </Button>
            <Button
              variant="ghost"
              disabled={e2eLoading}
              onClick={async () => {
                if (!window.confirm('Ротация ключа создаст новый основной ключ. Старые останутся для чтения истории. Продолжить?')) return;
                setE2eLoading(true);
                const r = await window.matrica.e2eKeys.rotate();
                if (r.ok) {
                  setE2eExport(JSON.stringify(r.ring, null, 2));
                  await refreshE2eStatus();
                  setStatus('Ключ обновлён.');
                } else {
                  setStatus(`Ошибка ротации: ${formatError((r as any).error)}`);
                }
                setE2eLoading(false);
              }}
            >
              Ротация ключа
            </Button>
          </div>
          {e2eExport && (
            <div style={{ marginTop: 12 }}>
              <div className="muted" style={{ marginBottom: 6 }}>
                Сохраните этот JSON в безопасном месте для восстановления.
              </div>
              <textarea
                value={e2eExport}
                readOnly
                style={{ width: '100%', minHeight: 120, padding: 10, borderRadius: 8, border: '1px solid var(--border)' }}
              />
            </div>
          )}
        </div>

        {isSuperadmin && (
          <div style={{ ...sectionBaseStyle, background: 'rgba(185, 28, 28, 0.1)', gridColumn: '1 / -1' }}>
            <h3 style={{ marginTop: 0, marginBottom: 10 }}>Критические события приложения (последние 3 дня)</h3>
            <p style={{ color: 'var(--muted)', marginBottom: 12 }}>
              Автомониторинг: здесь копятся серьезные ошибки синхронизации и других важных частей системы. Блок доступен только superadmin.
            </p>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
              <Button variant="ghost" disabled={criticalLoading || criticalClearingAll} onClick={() => void refreshCriticalEvents()}>
                {criticalLoading ? 'Загрузка...' : 'Обновить список'}
              </Button>
              <Button
                variant="ghost"
                disabled={criticalEvents.length === 0 || criticalClearingAll}
                onClick={() =>
                  void copyText(
                    criticalEvents
                      .map((ev) =>
                        [
                          `[${formatCriticalTs(ev.createdAt)}] [${ev.severity.toUpperCase()}] [${ev.source}] ${ev.title}`,
                          ev.humanMessage,
                          ev.aiDetails,
                        ].join('\n'),
                      )
                      .join('\n\n-----\n\n'),
                  )
                }
              >
                Копировать всё для разработчика
              </Button>
              <Button
                variant="ghost"
                tone="danger"
                disabled={criticalEvents.length === 0 || criticalLoading || criticalClearingAll || Boolean(criticalDeletingId)}
                onClick={() => void handleClearAllCriticalEvents()}
              >
                {criticalClearingAll ? 'Очистка...' : 'Очистить всё'}
              </Button>
              {criticalStatus && <span style={{ color: 'var(--muted)', fontSize: 12 }}>{criticalStatus}</span>}
            </div>

            {criticalEvents.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>За последние 3 дня критичных событий не найдено.</div>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {criticalEvents.map((ev) => (
                  <div
                    key={ev.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      padding: 10,
                      background: 'rgba(15, 23, 42, 0.25)',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
                      <span style={{ fontWeight: 700 }}>{formatCriticalTs(ev.createdAt)}</span>
                      <span style={{ color: ev.severity === 'fatal' ? 'var(--danger)' : 'var(--muted)' }}>
                        {ev.severity.toUpperCase()}
                      </span>
                      <span style={{ color: 'var(--muted)' }}>source: {ev.source}</span>
                      <span style={{ color: 'var(--muted)' }}>category: {ev.category}</span>
                      {(ev.clientId || ev.username) && (
                        <span style={{ color: 'var(--muted)' }}>
                          клиент: {formatClientLabel({ clientId: ev.clientId, login: ev.username, fullName: ev.fullName })}
                        </span>
                      )}
                    </div>
                    <div style={{ fontWeight: 700, marginBottom: 6 }}>{ev.title}</div>
                    <div style={{ marginBottom: 8, whiteSpace: 'pre-wrap' }}>{ev.humanMessage}</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          void copyText(
                            [`[${formatCriticalTs(ev.createdAt)}] [${ev.severity.toUpperCase()}] ${ev.title}`, ev.humanMessage, ev.aiDetails].join('\n\n'),
                          )
                        }
                      >
                        Копировать событие
                      </Button>
                      <Button
                        variant="ghost"
                        tone="danger"
                        disabled={criticalClearingAll || criticalDeletingId === ev.id}
                        onClick={() => void handleDeleteCriticalEvent(ev.id)}
                      >
                        {criticalDeletingId === ev.id ? 'Удаление...' : 'Удалить'}
                      </Button>
                    </div>
                    <details style={{ marginTop: 8 }}>
                      <summary style={{ cursor: 'pointer', color: 'var(--muted)' }}>Подробности для разработчика/ИИ</summary>
                      <pre
                        style={{
                          marginTop: 8,
                          whiteSpace: 'pre-wrap',
                          fontSize: 12,
                          lineHeight: 1.35,
                          color: 'var(--muted)',
                        }}
                      >
                        {ev.aiDetails}
                      </pre>
                    </details>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

    </div>
  );
}
