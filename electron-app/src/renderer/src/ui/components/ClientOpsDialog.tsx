import React, { useEffect, useState } from 'react';

import type { ClientOpsBundleInfo, ClientOpsTab, ValentinkiState } from '@matricarmz/shared';

import { Button } from './Button.js';

/**
 * «Скрипты обслуживания» — вход в окно обслуживания машины.
 *
 * Раньше здесь заканчивалась помощь программы: оператору показывали архив и пароль, а дальше
 * он сам — найти файл, распаковать, выбрать из двух `.cmd` нужный, догадаться про права
 * администратора. Каждый из этих шагов терял часть парка. Теперь кнопка делает всё: клиент
 * распаковывает архив своим ключом и открывает окно, где утилиты разложены по вкладкам.
 *
 * Показ архива в проводнике и копия в «Загрузки» остались ЗАПАСНЫМ путём, а не основным:
 * они нужны, когда окно не открылось (нет PowerShell, политика запуска, чужая машина) —
 * тогда у оператора по-прежнему есть файл и пароль к нему.
 */

/** Что программа «Валентинки» сейчас на машине — одной строкой для оператора. */
function valentinkiStateText(state: ValentinkiState | null): string {
  if (!state) return 'Календарь и напоминания на этой машине.';
  // Планшет: канала нет, мост отвечает отказом. Обещать установку там нельзя — её не будет.
  if (state.unavailable) return state.unavailableReason || 'На этом устройстве оформление недоступно.';
  if (state.running) return 'Программа запущена.';
  if (state.installed) return 'Программа установлена, но не запущена.';
  // Программы нет — честно: она ставится явным действием (кнопкой), а не сама.
  return 'Программа не установлена — поставьте её отдельной кнопкой.';
}
export function ClientOpsDialog(props: {
  open: boolean;
  onClose: () => void;
  /** Открыть окно инструкции для системного администратора (короткая последовательность шагов). */
  onOpenInstruction?: () => void;
  notify?: (text: string, tone?: 'info' | 'error') => void;
}) {
  const [bundle, setBundle] = useState<ClientOpsBundleInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  // «Валентинки»: состояние программы на машине и что происходит по нажатию.
  const [valentinki, setValentinki] = useState<ValentinkiState | null>(null);
  const [valentinkiBusy, setValentinkiBusy] = useState(false);
  const [valentinkiStatus, setValentinkiStatus] = useState('');
  const [valentinkiError, setValentinkiError] = useState('');

  useEffect(() => {
    if (!props.open) return;
    setFallbackOpen(false);
    void (async () => {
      try {
        setBundle(await window.matrica.clientOps.bundle());
      } catch {
        setBundle(null);
      }
    })();
  }, [props.open]);

  // Состояние «Валентинок» живёт своей подпиской: пока идёт проверка и установка, оператор
  // должен видеть, что происходит, а не гадать, зависло ли нажатие.
  useEffect(() => {
    if (!props.open) return;
    setValentinkiError('');
    setValentinkiStatus('');
    const off = window.matrica.clientOps.valentinki.onProgress((progress) => {
      setValentinkiStatus(progress.message);
      if (progress.phase === 'error') setValentinkiError(progress.message);
    });
    void (async () => {
      try {
        setValentinki(await window.matrica.clientOps.valentinki.status());
      } catch {
        setValentinki(null);
      }
    })();
    return off;
  }, [props.open]);

  if (!props.open) return null;

  const launchValentinki = async () => {
    setValentinkiBusy(true);
    setValentinkiError('');
    setValentinkiStatus('Проверяю, установлена ли программа…');
    try {
      const res = await window.matrica.clientOps.valentinki.launch();
      if (!res.ok) {
        setValentinkiError(res.error);
        setValentinkiStatus('');
        props.notify?.(res.error, 'error');
        return;
      }
      setValentinki(res.state);
      setValentinkiStatus(
        res.outcome === 'already-running'
          ? 'Программа уже запущена — второй раз не открываю.'
          : 'Программа запущена.',
      );
      props.notify?.('Валентинки запущены.');
    } catch (e) {
      const text = `Не удалось запустить «Валентинки»: ${String(e)}`;
      setValentinkiError(text);
      setValentinkiStatus('');
      props.notify?.(text, 'error');
    } finally {
      setValentinkiBusy(false);
    }
  };

  /**
   * Явное действие оператора: поставить или обновить праздничное оформление.
   *
   * Только здесь запускается установщик — по нажатию (уточнение владельца 15.12.2026:
   * установка и обновление — только по явному действию пользователя).
   */
  const installValentinki = async () => {
    setValentinkiBusy(true);
    setValentinkiError('');
    setValentinkiStatus('Ставлю праздничное оформление…');
    try {
      const res = await window.matrica.clientOps.valentinki.install();
      if (!res.ok) {
        setValentinkiError(res.error);
        setValentinkiStatus('');
        props.notify?.(res.error, 'error');
        return;
      }
      setValentinki(res.state);
      setValentinkiStatus(
        res.action === 'updated'
          ? 'Праздничное оформление обновлено.'
          : 'Праздничное оформление установлено.',
      );
      props.notify?.('Праздничное оформление поставлено.');
    } catch (e) {
      const text = `Не удалось поставить «Валентинки»: ${String(e)}`;
      setValentinkiError(text);
      setValentinkiStatus('');
      props.notify?.(text, 'error');
    } finally {
      setValentinkiBusy(false);
    }
  };

  const launch = async (tab: ClientOpsTab) => {
    setBusy(true);
    try {
      const res = await window.matrica.clientOps.launch({ tab });
      if (!res.ok) {
        props.notify?.(res.error, 'error');
        // Окно не открылось — оставляем оператора у запасного пути, а не у пустого экрана.
        setFallbackOpen(true);
        return;
      }
      // Окно поднимается несколько секунд (сбор данных о компьютере), и всё это время оно
      // ничем не проявляется. Без этой строки оператор успевает нажать кнопку второй раз.
      props.notify?.('Открываю окно обслуживания — оно появится через несколько секунд.');
      props.onClose();
    } catch (e) {
      props.notify?.(`Не удалось открыть окно обслуживания: ${String(e)}`, 'error');
      setFallbackOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: 'reveal' | 'saveCopy') => {
    setBusy(true);
    try {
      const res = action === 'reveal' ? await window.matrica.clientOps.reveal() : await window.matrica.clientOps.saveCopy();
      if (!res.ok) props.notify?.(res.error, 'error');
      else if (action === 'saveCopy') props.notify?.('Копия положена в «Загрузки» — папка открыта.');
    } catch (e) {
      props.notify?.(`Не удалось открыть архив: ${String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(2, 6, 23, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1200,
        padding: 16,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        data-client-ops-dialog
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          padding: 16,
          maxWidth: 640,
          width: '100%',
          display: 'grid',
          gap: 10,
          // Панель доверия с инструкцией администратору делает окно длинным: на невысокой
          // панели управления без прокрутки нижние кнопки уезжали бы за край.
          maxHeight: '90vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 18 }}>🧰 Скрипты обслуживания</div>

        {/*
          «Валентинки» — программа агента «Компик» (календарь и напоминания) на машине оператора.
          Живёт рядом с остальными пунктами обслуживания и НЕ зависит от архива скриптов: программа
          едет в поставке клиента, ставится и запускается сама, в профиль пользователя, без прав
          администратора и без единого вопроса оператору.
        */}
        <div
          style={{
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '8px 10px',
            display: 'grid',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {valentinki?.unavailable ? null : (
              <Button data-valentinki-launch="1" onClick={() => void launchValentinki()} disabled={valentinkiBusy}>
                💌 Валентинки
              </Button>
            )}
            {/* Установка — отдельное явное действие: кнопка «Валентинки» только открывает
                окно уже установленной программы и никогда не запускает установщик сама. */}
            {valentinki && !valentinki.unavailable && !valentinki.installed ? (
              <Button data-valentinki-install="1" onClick={() => void installValentinki()} disabled={valentinkiBusy}>
                Установить оформление
              </Button>
            ) : null}
            <span style={{ color: 'var(--subtle)', fontSize: 13 }}>{valentinkiStateText(valentinki)}</span>
          </div>
          {valentinkiStatus ? (
            <div data-valentinki-status="1" style={{ fontSize: 13 }}>
              {valentinkiStatus}
            </div>
          ) : null}
          {/* Сборка без режима «Автоматически» — говорим прямо: иначе выглядит «не работает». */}
          {valentinki?.installed && !valentinki.autoNeonSupported ? (
            <div data-valentinki-auto-neon="1" style={{ color: 'var(--danger)', fontSize: 12 }}>
              Эта сборка оформления не знает режима «Автоматически (смена раз в минуту)» — нужен свежий релиз
              «Валентинок».
            </div>
          ) : null}
          {valentinkiError ? (
            <div data-valentinki-error="1" style={{ color: 'var(--danger)', fontSize: 13 }}>
              {valentinkiError}
            </div>
          ) : null}
        </div>

        {bundle?.available ? (
          <>
            <div style={{ color: 'var(--subtle)', fontSize: 13 }}>
              Откроется окно с вкладками: настройка Касперского, раздача соседям и памятка.
            </div>

            {bundle.canLaunch ? (
              <>
                <div
                  style={{
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '6px 10px',
                    fontSize: 13,
                  }}
                >
                  Программа распакует скрипты сама и откроет окно. Прав администратора не
                  нужно: список исключений и доверенных программ готовится под этот компьютер
                  без повышенных прав, а вносит их в Касперский системный администратор.
                  <br />
                  Это справочное окно: сам запуск окна обслуживания — по плитке «Скрипты
                  обслуживания» на Верстаке (или по кнопке ниже).
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button onClick={() => void launch('kaspersky')} disabled={busy}>
                    Открыть окно обслуживания
                  </Button>
                  <Button variant="ghost" onClick={() => void launch('lan')} disabled={busy}>
                    Сразу к раздаче соседям
                  </Button>
                  {props.onOpenInstruction ? (
                    <Button variant="ghost" onClick={props.onOpenInstruction} disabled={busy}>
                      Инструкция для администратора
                    </Button>
                  ) : null}
                  {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                      «Закрыть» — сразу за кнопками запуска, не у правого края окна. */}
                  <Button variant="ghost" onClick={props.onClose}>
                    Закрыть
                  </Button>
                </div>
              </>
            ) : (
              <div
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '8px 10px',
                }}
              >
                Открыть окно на этой системе нельзя — скрипты рассчитаны на Windows. Архив можно
                забрать вручную: пароль <b>{bundle.password}</b>.
              </div>
            )}

            {fallbackOpen || !bundle.canLaunch ? (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'grid', gap: 8 }}>
                <div style={{ color: 'var(--subtle)', fontSize: 13 }}>
                  Если окно не открылось — архив можно распаковать руками. Пароль — <b>{bundle.password}</b>; он
                  не секрет, без него антивирус успевает удалить скрипт раньше, чем для него заведено
                  исключение. Проводник Windows такой архив открывает сам.
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button variant="ghost" onClick={() => void run('reveal')} disabled={busy}>
                    Показать в проводнике
                  </Button>
                  <Button variant="ghost" onClick={() => void run('saveCopy')} disabled={busy}>
                    Сохранить копию в «Загрузки»
                  </Button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex' }}>
                <button
                  type="button"
                  onClick={() => setFallbackOpen(true)}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: 'var(--subtle)',
                    fontSize: 13,
                    textDecoration: 'underline',
                    cursor: 'pointer',
                  }}
                >
                  Окно не открылось? Забрать архив вручную
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ color: 'var(--danger)' }}>
              В этой сборке клиента архива со скриптами нет. Так бывает у сборки для разработки; на
              рабочей машине сообщите об этом — значит, ресурс не попал в установщик.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={props.onClose}>
                Закрыть
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
