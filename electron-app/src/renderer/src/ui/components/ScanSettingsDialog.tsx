import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  SCAN_DEFAULT_SETTINGS,
  SCAN_MODE_CHOICES,
  SCAN_MODE_LABELS,
  SCAN_RESOLUTION_CHOICES,
  SCAN_SAVE_STAGE_LABEL,
  SCAN_SIZE_CHOICES,
  SCAN_SIZE_LABELS,
  buildNextScanFileName,
  describeScanDevice,
  describeScanSettings,
  resolveScanMaxResolution,
  resolveScanResolution,
  scanModeNotice,
  scanResolutionNotice,
  scanSavedLabel,
  type ScanActual,
  type ScanDeviceState,
  type ScanMode,
  type ScanProgressEvent,
  type ScanSettings,
  type ScanSize,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { PopupLayer } from './PopupLayer.js';

// Окно сканирования (промт КАРМАНА #178; модернизировано заказом владельца
// 07.12.2026 — сканирование переехало в МОДАЛЬНОЕ окно и стало единой системой
// для всех карточек).
//
// Что в окне (заказ владельца целиком):
//   * настройки сканера — режим, разрешение, размер листа;
//   * поле названия файла;
//   * кнопка «Сканировать» — сканирование И сохранение идут сами, без второго
//     подтверждения: оператор правит имя и жмёт одну кнопку;
//   * кнопка «Закрыть сканирование»;
//   * прогресс в ДВА слоя: сначала съёмка («ищем сканер → снимаем → сохраняем»),
//     потом сохранение файла («файл сохраняется…» → «сохранено: <имя>»);
//   * параметры устройства — что программа знает о сканере ПРЯМО СЕЙЧАС.
//
// Окно НЕ исчезает само: оно живёт, пока оператор не закроет его сам. После
// сохранения в нём подставляется следующее имя — и следующий лист можно
// сканировать, не закрывая окно.
//
// Устройство читается на лету: пока окно открыто, программа следит за сканером
// и обновляет параметры, когда оператор его включает.

/** Чип-переключатель настроек: выбранный — тёмный, остальные — светлые. */
function ChoiceChip(props: { active: boolean; onClick: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      title={props.title}
      style={{
        borderRadius: 10,
        border: '1px solid #cbd5e1',
        background: props.active ? '#1d4ed8' : '#fff',
        color: props.active ? '#fff' : '#0f172a',
        padding: '7px 12px',
        fontSize: 13,
        cursor: 'pointer',
      }}
    >
      {props.children}
    </button>
  );
}

/**
 * Ластик «Стереть резинку» — тот же вид, что у выпадающих списков программы
 * (красно-белая стирательная резинка вместо крестика). Здесь она очищает поле
 * имени файла.
 */
function EraserButton(props: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      title="Стереть резинку"
      aria-label="Стереть резинку"
      style={{
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 40,
        height: 40,
        borderRadius: 10,
        border: '1px solid #cbd5e1',
        background: '#f8fafc',
        cursor: props.disabled ? 'default' : 'pointer',
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <g transform="rotate(-45 12 12)">
          <rect x="3" y="9" width="18" height="8" rx="1.6" fill="#ffffff" stroke="#9f1239" strokeWidth="1.5" />
          <path
            d="M3 10.6 a1.6 1.6 0 0 1 1.6 -1.6 H10 v8 H4.6 A1.6 1.6 0 0 1 3 15.4 Z"
            fill="#e11d48"
            stroke="#9f1239"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </g>
      </svg>
    </button>
  );
}

/** Этапы окна: съёмка, сохранение файла, готово. */
type ScanStage = 'idle' | 'scanning' | 'saving' | 'done';

export function ScanSettingsDialog(props: {
  open: boolean;
  /** Название карточки объекта — по нему программа предлагает имя файла. */
  objectLabel: string;
  /**
   * Как открыли окно:
   *   * `saved` — с последними настройками оператора (кнопка «Сканировать»);
   *   * `quick` — с умолчаниями 300 dpi и A4 (кнопка «Быстрое сканирование»):
   *     оператору не приходится ничего подбирать, но править имя и настройки он
   *     по-прежнему может.
   */
  mode?: 'saved' | 'quick';
  /** Окно закрыли. */
  onClose: () => void;
  /**
   * Кадр снят и положен в папку объекта: панель грузит его на сервер тем же
   * путём, что и файл с диска. Возвращает честный ответ — сохранён или нет.
   */
  onSaveFile: (file: { path: string; fileName: string }) => Promise<{ ok: boolean; error?: string }>;
  /** Живой прогресс сохранения (загрузка на сервер) — из панели вложений. */
  saveProgress?: { active: boolean; percent: number; label: string; indeterminate?: boolean };
  /** Отказ называем словами оператора. */
  onError?: (message: string) => void;
}) {
  const [settings, setSettings] = useState<ScanSettings>(SCAN_DEFAULT_SETTINGS);
  const [device, setDevice] = useState<ScanDeviceState | null>(null);
  const [deviceError, setDeviceError] = useState('');
  const [stage, setStage] = useState<ScanStage>('idle');
  /** Отказ — словами оператора, В САМОМ окне: за окном его не видно. */
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<ScanProgressEvent | null>(null);
  /** Снятый кадр: во ВРЕМЕННОЙ папке, в объект ещё не попал. */
  const [captured, setCaptured] = useState<{ path: string; fileName: string; actual: ScanActual | null } | null>(null);
  const [fileName, setFileName] = useState('');
  /** Трогал ли оператор поле имени: раз трогал — программа своё имя не подставляет. */
  const nameTouched = useRef(false);
  const [nameTouchedState, setNameTouchedState] = useState(false);
  /** Что уже добавили за этот сеанс окна — видно оператору, что получилось. */
  const [savedFiles, setSavedFiles] = useState<Array<{ name: string; actual: ScanActual | null }>>([]);
  /** Имена, которые уже заняты в этом сеансе — чтобы следующий лист не затёр предыдущий. */
  const usedNamesRef = useRef<string[]>([]);

  const mode = props.mode ?? 'saved';

  /** Что предложить: имя по правилу «карточка + скан + время». */
  const proposedName = useMemo(
    () => buildNextScanFileName(props.objectLabel, new Date(), usedNamesRef.current),
    // Имя пересчитывается при открытии окна и после каждого сохранения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.objectLabel, props.open, savedFiles.length],
  );

  // Настройки оператора: последние выбранные — для «Сканировать», умолчания —
  // для «Быстрое сканирования» (оператору не приходится ничего подбирать).
  useEffect(() => {
    if (!props.open) return;
    let alive = true;
    const apply = (saved: ScanSettings | null) => {
      if (!alive) return;
      setSettings(mode === 'quick' ? { ...SCAN_DEFAULT_SETTINGS } : saved ?? { ...SCAN_DEFAULT_SETTINGS });
    };
    if (mode === 'quick') {
      apply(null);
      return () => {
        alive = false;
      };
    }
    void window.matrica.scan.settingsGet()
      .then((res) => {
        if (!alive) return;
        if (res.ok) apply(res.settings);
        else apply(null);
      })
      .catch(() => apply(null));
    return () => {
      alive = false;
    };
  }, [props.open, mode]);

  // Устройство: спрашиваем и следим за ним, пока окно открыто. Оператор включил
  // сканер — программа перечитывает его параметры и показывает новые.
  useEffect(() => {
    if (!props.open) return;
    let alive = true;
    const unsubscribe = window.matrica.scan.onDevice((state) => {
      if (!alive) return;
      setDevice(state);
      if (state.present) setDeviceError('');
    });
    void window.matrica.scan
      .watch({ active: true })
      .then((res) => {
        if (!alive) return;
        if (res.ok && res.device) {
          setDevice(res.device);
          setDeviceError(res.device.present ? '' : res.device.error);
        }
      })
      .catch((e) => {
        if (!alive) return;
        setDeviceError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
      unsubscribe();
      void window.matrica.scan.watch({ active: false }).catch(() => undefined);
    };
  }, [props.open]);

  // Имя предлагается при открытии окна и обновляется после съёмки, если оператор
  // его не трогал: штамп времени должен быть от момента съёмки.
  useEffect(() => {
    if (!props.open) return;
    nameTouched.current = false;
    setNameTouchedState(false);
    setFileName(proposedName);
  }, [props.open, proposedName]);

  // Максимум — с потолком 600 dpi: главный процесс считает так же, иначе окно
  // обещало бы оператору одно число, а кадр вышел бы другим.
  const maxResolution = resolveScanMaxResolution(device?.capabilities ?? null);
  /** Отдельный выбор «максимум сканера» нужен, только если он отличается от 150 и 300. */
  const maxChoiceVisible = maxResolution > 0 && maxResolution !== 150 && maxResolution !== 300;

  /** Разрешение, которое получится на самом деле (сканер может не уметь запрошенное). */
  const plannedResolution = useMemo(() => {
    const supported = device?.capabilities?.supportedResolutions ?? [];
    if (settings.resolution === 'max') return maxResolution > 0 ? maxResolution : 300;
    if (supported.length === 0) return settings.resolution;
    return resolveScanResolution(settings.resolution, supported);
  }, [settings.resolution, maxResolution, device]);

  const plannedCaption = useMemo(
    () =>
      describeScanSettings({
        mode: settings.mode,
        resolution: plannedResolution,
        size: settings.size,
      }),
    [settings.mode, settings.size, plannedResolution],
  );

  /** Подпись ПОСЛЕ съёма — по тому, что сканер отдал на самом деле. */
  const actualCaption = useMemo(() => {
    if (!captured?.actual) return '';
    const a = captured.actual;
    return describeScanSettings({
      mode: a.mode,
      resolution: a.resolution,
      size: a.size,
      framePixels: { width: a.width, height: a.height },
    });
  }, [captured]);

  const handleProgress = useCallback((event: ScanProgressEvent) => {
    setProgress(event);
  }, []);

  /** Съёмка И сохранение — одним нажатием (заказ владельца 07.12.2026). */
  const runCapture = useCallback(async () => {
    if (stage === 'scanning' || stage === 'saving') return;
    const name = fileName.trim();
    if (!name) {
      props.onError?.('Введите имя файла — без него скан не положить в объект.');
      return;
    }
    setStage('scanning');
    setProgress(null);
    setCaptured(null);
    setError('');
    const unsubscribe = window.matrica.scan.onProgress(handleProgress);
    try {
      const shot = await window.matrica.scan.document({ label: props.objectLabel, settings });
      if (!shot.ok) {
        setProgress(null);
        setStage('idle');
        setError(shot.error);
        props.onError?.(shot.error);
        return;
      }
      // Полоса доходит до конца — окно переходит к этапу сохранения.
      setProgress({ stage: 'saving', label: 'Кадр снят', done: 3, total: 3 });
      setStage('saving');
      const placed = await window.matrica.scan.place({
        path: shot.path,
        fileName: name,
        label: props.objectLabel,
      });
      if (!placed.ok) {
        setStage('idle');
        setError(`Скан не попал в объект: ${placed.error}`);
        props.onError?.(`Скан не попал в объект: ${placed.error}`);
        await window.matrica.scan.discard({ path: shot.path }).catch(() => undefined);
        return;
      }
      // Файл уходит на сервер тем же путём, что и файл с диска.
      const saved = await props.onSaveFile({ path: placed.path, fileName: placed.fileName });
      if (!saved.ok) {
        setStage('idle');
        setError(`Файл не сохранился: ${saved.error ?? 'причина неизвестна'}`);
        props.onError?.(`Файл не сохранился: ${saved.error ?? 'причина неизвестна'}`);
        return;
      }
      usedNamesRef.current = [...usedNamesRef.current, placed.fileName];
      setCaptured({ path: placed.path, fileName: placed.fileName, actual: shot.actual ?? null });
      setSavedFiles((prev) => [...prev, { name: placed.fileName, actual: shot.actual ?? null }]);
      setStage('done');
      setProgress(null);
      // Следующий лист: имя подставляется само, окно остаётся открытым.
      if (!nameTouched.current) {
        setFileName(buildNextScanFileName(props.objectLabel, new Date(), usedNamesRef.current));
        setNameTouchedState(false);
      }
      // Настройки запоминаются — их и «Быстрое сканирование» возьмёт в следующий раз.
      await window.matrica.scan.settingsSet({ settings }).catch(() => undefined);
    } catch (e) {
      setProgress(null);
      setStage('idle');
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      props.onError?.(message);
    } finally {
      unsubscribe();
    }
  }, [stage, fileName, settings, props, handleProgress]);

  const close = useCallback(async () => {
    // Кадр, который оператор не сохранил, убираем — иначе он лежит мусором.
    if (captured && stage !== 'done') {
      await window.matrica.scan.discard({ path: captured.path }).catch(() => undefined);
    }
    props.onClose();
  }, [captured, stage, props]);

  if (!props.open) return null;

  const busy = stage === 'scanning' || stage === 'saving';
  const progressPercent = progress ? Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100)) : 0;
  const savePercent = props.saveProgress?.active ? Math.min(100, Math.round(props.saveProgress.percent)) : 0;
  const deviceCaption = describeScanDevice(device);

  return (
    <PopupLayer>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Сканирование документа"
        data-scan-dialog
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.45)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 4100,
          padding: 16,
        }}
      >
        <div
          data-scan-dialog-body
          style={{
            width: 620,
            maxWidth: '94vw',
            maxHeight: '92vh',
            overflow: 'auto',
            background: 'var(--surface, #fff)',
            color: 'var(--text, #0f172a)',
            border: '1px solid var(--border, #e5e7eb)',
            borderRadius: 12,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontWeight: 900, fontSize: 15 }}>Сканирование документа</div>
          <div style={{ fontSize: 13, color: '#334155' }}>
            Положите документ в сканер и нажмите «Сканировать»: съёмка и сохранение пойдут
            сами. Окно останется открытым — можно сканировать листы подряд.
          </div>

          {/* Устройство — что программа знает ПРЯМО СЕЙЧАС. */}
          <div data-scan-device style={{ fontSize: 12, color: '#334155' }}>
            {deviceCaption}
            {device && device.present ? (
              <span style={{ color: '#64748b' }}> · параметры обновляются сами</span>
            ) : null}
            {deviceError && !device?.present ? (
              <span style={{ color: '#b45309' }}> · {deviceError}</span>
            ) : null}
          </div>

          {/* Разрешение */}
          <div>
            <div style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>Разрешение</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {SCAN_RESOLUTION_CHOICES.filter((choice) => choice !== 'max' || maxChoiceVisible).map((choice) => (
                <ChoiceChip
                  key={String(choice)}
                  active={settings.resolution === choice}
                  onClick={() => setSettings((prev) => ({ ...prev, resolution: choice }))}
                  {...(choice === 'max' ? { title: `Максимум, который умеет сканер: ${maxResolution} dpi` } : {})}
                >
                  {choice === 'max' ? `Максимум (${maxResolution} dpi)` : `${choice} dpi`}
                </ChoiceChip>
              ))}
            </div>
          </div>

          {/* Режим */}
          <div>
            <div style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>Режим</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {SCAN_MODE_CHOICES.map((modeItem: ScanMode) => (
                <ChoiceChip
                  key={modeItem}
                  active={settings.mode === modeItem}
                  onClick={() => setSettings((prev) => ({ ...prev, mode: modeItem }))}
                >
                  {SCAN_MODE_LABELS[modeItem]}
                </ChoiceChip>
              ))}
            </div>
          </div>

          {/* Размер */}
          <div>
            <div style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>Размер</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {SCAN_SIZE_CHOICES.map((size: ScanSize) => (
                <ChoiceChip
                  key={size}
                  active={settings.size === size}
                  onClick={() => setSettings((prev) => ({ ...prev, size }))}
                  {...(size === 'max' ? { title: 'Скан целиком, сколько сканер умеет' } : {})}
                >
                  {SCAN_SIZE_LABELS[size]}
                </ChoiceChip>
              ))}
            </div>
          </div>

          {/* Подпись под настройками: что получится на самом деле. */}
          <div style={{ fontSize: 12, color: '#334155' }}>
            {captured && actualCaption ? actualCaption : plannedCaption}
          </div>
          {captured && captured.actual ? (
            <div style={{ fontSize: 12, color: '#b45309' }}>
              {scanResolutionNotice(
                settings.resolution === 'max' ? captured.actual.resolution : Number(settings.resolution),
                captured.actual.resolution,
              )}
              {scanModeNotice(settings.mode, captured.actual.mode)}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: '#64748b' }}>
              {scanResolutionNotice(
                settings.resolution === 'max' ? plannedResolution : Number(settings.resolution),
                plannedResolution,
              )}
            </div>
          )}

          {/* Имя файла — правится прямо здесь. */}
          <div>
            <div style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>Имя файла</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                value={fileName}
                onChange={(e) => {
                  nameTouched.current = true;
                  setNameTouchedState(true);
                  setFileName(e.target.value);
                }}
                placeholder="Имя файла"
                style={{
                  flex: 1,
                  minWidth: 200,
                  border: '1px solid #cbd5e1',
                  borderRadius: 10,
                  padding: '9px 11px',
                  fontSize: 14,
                  background: '#fff',
                }}
              />
              <EraserButton
                disabled={!fileName}
                onClick={() => {
                  nameTouched.current = true;
                  setNameTouchedState(true);
                  setFileName('');
                }}
              />
            </div>
            <div style={{ marginTop: 4, fontSize: 11, color: '#64748b' }}>
              Программа назвала файл по правилу «карточка + скан + время». Напишите своё — можно
              стереть ластиком.
              {nameTouchedState ? ' Ваше имя останется как есть.' : ''}
            </div>
          </div>

          {/* Прогресс — два слоя: съёмка, потом сохранение файла. */}
          <div data-scan-progress style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12, color: '#475569' }}>
              {stage === 'scanning'
                ? (progress?.label ?? 'Сканируем…')
                : stage === 'saving'
                  ? SCAN_SAVE_STAGE_LABEL
                  : stage === 'done'
                    ? scanSavedLabel(captured?.fileName ?? '')
                    : 'Готов к съёмке'}
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 4,
                background: '#e2e8f0',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${stage === 'saving' ? savePercent : progressPercent}%`,
                  background: '#2563eb',
                  transition: 'width .2s ease-out',
                }}
              />
            </div>
            {stage === 'saving' && props.saveProgress?.label ? (
              <div style={{ fontSize: 11, color: '#64748b' }}>{props.saveProgress.label}</div>
            ) : null}
          </div>

          {/* Отказ — в САМОМ окне: за окном оператор его не видит. */}
          {error ? (
            <div data-scan-error style={{ fontSize: 13, color: '#b91c1c' }}>
              {error}
            </div>
          ) : null}

          {/* Что добавили за этот сеанс — видно и здесь, и в списке на странице. */}
          {savedFiles.length > 0 ? (
            <div data-scan-saved style={{ fontSize: 12, color: '#334155' }}>
              <div style={{ fontWeight: 700, marginBottom: 2 }}>
                Добавлено в карточку: {savedFiles.length}
              </div>
              {savedFiles.slice(-3).map((f) => (
                <div key={f.name} style={{ color: '#166534' }}>
                  ✓ {f.name}
                </div>
              ))}
            </div>
          ) : null}

          {/* Кнопки окна. Закрывает только оператор — само окно не исчезает. */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button disabled={busy || !fileName.trim()} onClick={() => void runCapture()}>
              {stage === 'scanning' ? 'Сканируем...' : stage === 'saving' ? 'Сохраняем...' : 'Сканировать'}
            </Button>
            <Button variant="ghost" onClick={() => void close()}>
              Закрыть сканирование
            </Button>
            {stage === 'done' ? (
              <span style={{ fontSize: 12, color: '#166534' }}>
                {scanSavedLabel(captured?.fileName ?? '')} — можно сканировать следующий лист
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </PopupLayer>
  );
}
