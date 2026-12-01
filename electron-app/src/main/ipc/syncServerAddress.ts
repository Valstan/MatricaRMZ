import { BrowserWindow, dialog } from 'electron';

/**
 * Адрес сервера синхронизации: проверка формата и подтверждение оператора.
 *
 * Находка аудита 2026-11-29 F-D05: канал `sync:config:set` принимал адрес ОТ RENDERER
 * и без всякой проверки писал его в машинно-локальные настройки. Скомпрометированный
 * renderer (XSS или подмена бандла) этим каналом уводил ВЕСЬ API-трафик клиента
 * (логин с паролем, refresh-токен, данные парка, файлы) на свой хост, а ответы чужого
 * сервера подмешивал в локальную реплику. Адрес переживал перезапуск — он лежал в БД.
 *
 * Правило теперь: адрес меняет ОПЕРАТОР, а не renderer. Renderer может только
 * ПРЕДЛОЖИТЬ адрес; главный процесс проверяет формат, показывает адрес в нативном
 * окне и применяет его лишь после подтверждения оператора, с записью в журнал.
 *
 * Образец — модуль «Поиск по файлам» (`fileSearchPathRegistry.ts`): там путь выдаёт
 * программа (диалог выбора в MAIN), и renderer может ссылаться только на выданное.
 * Здесь ту же роль играет подтверждение оператора в окне MAIN: адрес применяет
 * главный процесс, а не пришедшая от renderer строка.
 */

/** Схемы, которые понимает клиент: только http(s). */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/** Потолок длины адреса: строка длиннее — точно не адрес сервера. */
const MAX_URL_LENGTH = 512;

export type ApiBaseUrlCheck = { ok: true; value: string } | { ok: false; error: string };

/**
 * Канонический вид адреса: без пробелов по краям и без хвостовых слэшей.
 *
 * Хвостовые слэши для базового адреса ничего не значат (потребители их срезают сами),
 * а из-за них «http://server:3001/» и «http://server:3001» считались бы разными
 * адресами — и оператора спрашивали бы подтверждение смены, которой не было.
 */
export function normalizeApiBaseUrl(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

/**
 * Проверка формата адреса сервера.
 *
 * Проверяется ФОРМАТ, а не «этот ли адрес»: парк переезжает между контурами, и
 * жёсткий белый список адресов сломал бы переезд клиента (риск из промта). Поэтому:
 *   - адрес непустой и без пробелов;
 *   - схема http или https (никаких file:, ftp:, javascript:);
 *   - хост указан (может быть с портом — `http://server:3001`);
 *   - без логина/пароля внутри адреса и без «?»/«#» — базовый адрес их не несёт.
 *
 * Пустая строка, произвольная схема и мусор отклоняются с понятным сообщением —
 * оператор должен видеть, что именно не так, а не «unknown error».
 */
export function validateApiBaseUrl(raw: unknown): ApiBaseUrlCheck {
  const value = String(raw ?? '').trim();
  if (!value) return { ok: false, error: 'Адрес сервера не указан' };
  if (value.length > MAX_URL_LENGTH) return { ok: false, error: 'Адрес сервера слишком длинный' };
  if (/\s/.test(value)) return { ok: false, error: 'В адресе сервера не должно быть пробелов' };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: `Некорректный адрес сервера: ${value}` };
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    const scheme = parsed.protocol.replace(/:$/, '');
    return { ok: false, error: `Адрес сервера должен быть http:// или https:// (сейчас: ${scheme})` };
  }
  if (!parsed.hostname) return { ok: false, error: 'В адресе сервера не указан хост' };
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'В адресе сервера не должно быть логина и пароля' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'В адресе сервера не должно быть параметров после «?» или «#»' };
  }
  return { ok: true, value: normalizeApiBaseUrl(value) };
}

/**
 * Подтверждение смены адреса оператором — НАРИСОВАННОЕ ОКНО главного процесса.
 *
 * Ключевое: окно нативное, его рисует система, а не renderer. Поэтому адрес, который
 * оператор видит и на который соглашается, — это ровно тот адрес, который уйдёт в
 * настройки: подменить его из интерфейса нельзя.
 *
 * Кнопка по умолчанию — «Отмена» (defaultId/cancelId = 1): смена адреса не должна
 * случаться по одному нажатию Enter.
 */
export async function confirmApiBaseUrlChange(args: { current: string; next: string }): Promise<boolean> {
  const parent = BrowserWindow.getFocusedWindow();
  const options = {
    type: 'warning' as const,
    title: 'Смена адреса сервера синхронизации',
    message: `Сменить адрес сервера синхронизации?\n\nСейчас: ${args.current || '(не задан)'}\nСтанет: ${args.next}`,
    detail:
      'Весь обмен клиента с сервером — вход, данные парка, файлы — пойдёт на новый адрес. ' +
      'Убедитесь, что адрес верный: чужой сервер получит логины, пароли и данные парка.',
    buttons: ['Сменить адрес', 'Отмена'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const picked = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return picked.response === 0;
}
