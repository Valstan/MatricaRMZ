import React, { useEffect, useRef, useState } from 'react';

import { Button } from './Button.js';
import { ScanSettingsDialog } from './ScanSettingsDialog.js';

/**
 * Единая система сканирования — ОДИН компонент на ВСЕ карточки.
 *
 * Заказ владельца (07.12.2026): «Модуль сканирования должен быть во всех меню
 * карточек и во всех вкладках, где есть вкладка „Фото и документы“ и где вообще
 * возможно добавление файлов… Набор кнопок везде одинаковый: „Сканировать“ и
 * „Быстрое сканирование“. Две кнопки, единый стандарт».
 *
 * Поэтому набор кнопок и модальное окно живут ЗДЕСЬ, а не в каждой карточке
 * отдельно: карточка ставит компонент — и получает тот же набор кнопок, то же
 * окно и то же поведение. Копия по одному месту разъехалась бы с первой же
 * правкой.
 *
 * Две кнопки — две роли:
 *   * «Сканировать» — окно с ПОСЛЕДНИМИ настройками оператора;
 *   * «Быстрое сканирование» — то же окно, но сразу с правильными умолчаниями
 *     (300 dpi, A4), чтобы оператору не приходилось ничего подбирать. Имя и
 *     настройки поправить он по-прежнему может.
 *
 * Само окно — модальное (см. `ScanSettingsDialog`): оно перекрывает страницу, но
 * список вложений за ним виден, и результат виден сразу после сохранения.
 */
export function ScanModule(props: {
  /** Название карточки объекта — по нему программа предлагает имя файла. */
  objectLabel: string;
  /** Право на загрузку: без него кнопок нет. */
  canUpload: boolean;
  /**
   * Кадр снят и положен в папку объекта — его надо загрузить на сервер и записать
   * в карточку. Панель вложений делает это тем же путём, что и для файла с диска.
   */
  onSaveFile: (file: { path: string; fileName: string }) => Promise<{ ok: boolean; error?: string }>;
  /** Живой прогресс сохранения (загрузка на сервер) — показывается вторым слоем. */
  saveProgress?: { active: boolean; percent: number; label: string; indeterminate?: boolean };
  /** Отказ называем словами оператора. */
  onError?: (message: string) => void;
  /**
   * Внешний запрос «открыть окно» — СЧЁТЧИК (каждый новый запрос = новое открытие).
   *
   * Зачем: кнопка «Сканировать» стоит в управляющих кнопках модуля «Производственная
   * программа» (заказ владельца 09.12.2026), а окно и набор кнопок живут ЗДЕСЬ, в
   * общей системе сканирования. Без этого поля кнопке пришлось бы заводить своё
   * окно — вторая копия, которая разъедется с общей при первой же правке.
   *
   * Число, а не флаг: один и тот же запрос не должен открывать окно второй раз —
   * иначе перерисовка списка снова и снова поднимала бы скан.
   */
  openRequest?: number;
}) {
  /** Как открыли окно: последние настройки оператора или умолчания. */
  const [mode, setMode] = useState<'saved' | 'quick' | null>(null);
  const lastOpenRequestRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const request = props.openRequest;
    if (typeof request !== 'number' || request <= 0) return;
    if (lastOpenRequestRef.current === request) return;
    lastOpenRequestRef.current = request;
    setMode('saved');
  }, [props.openRequest]);

  if (!props.canUpload) return null;

  return (
    <>
      <Button
        variant="ghost"
        data-scan-button="scan"
        title="Открыть окно сканирования с последними настройками"
        onClick={() => setMode('saved')}
      >
        Сканировать
      </Button>
      <Button
        variant="ghost"
        data-scan-button="quick"
        title="Сканировать сразу с 300 dpi и A4 — ничего подбирать не нужно"
        onClick={() => setMode('quick')}
      >
        Быстрое сканирование
      </Button>
      {mode ? (
        <ScanSettingsDialog
          open
          mode={mode}
          objectLabel={props.objectLabel}
          onSaveFile={props.onSaveFile}
          {...(props.saveProgress ? { saveProgress: props.saveProgress } : {})}
          {...(props.onError ? { onError: props.onError } : {})}
          onClose={() => setMode(null)}
        />
      ) : null}
    </>
  );
}
