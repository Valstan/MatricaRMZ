// Шим 'sessionSidecarStore' для БРАУЗЕРА: копия сессии рядом с программой.
//
// ЗАЧЕМ ФАЙЛ. Основной сервис Electron-клиента
// (`electron-app/src/main/services/sessionSidecarStore.ts`) держит копию сессии в
// файле `%APPDATA%\MatricaRMZ\auth-session.json`. Файл нужен затем, что пересборка
// локальной БД (self-heal, schema-rebuild) удаляет её целиком — и оператор
// оказывается разлогинен, хотя его refresh-токен на сервере ещё действителен.
//
// ЧТО ЗДЕСЬ. В браузере «рядом с программой» — это localStorage: он переживает
// перезапуск вкладки (ровно та задача, ради которой sidecar и заведён) и не требует
// прав на диск. Поэтому sidecar браузера — запись в localStorage под своим ключом.
//
// ЧЕСТНОСТЬ. В sidecar кладётся ТОЛЬКО зашифрованный payload (`enc: true`), никогда
// — открытый текст: в браузере защищённого хранилища ОС нет (safeStorage
// недоступен, см. `platform/web/shims.ts`), поэтому нормальный путь сюда не
// приводит, а «best-effort» поведение (ошибка хранилища — просто нет sidecar)
// сохранено: клиент вернётся к прежнему поведению «пересборка БД = повторный вход».
//
// Ошибки localStorage (приватный режим, запрещённые cookie-хранилища) перехватываются
// и трактуются как «sidecar нет» — падать там нельзя: подпись входа не должна
// зависеть от того, разрешено ли браузеру хранилище.
//
// ОБРАЗЕЦ: `android-app/src/shims/sessionSidecarStore.ts` (планшет) — тот же приём
// для WebView; здесь носитель — localStorage.

/** Ключ записи sidecar в localStorage. */
const SIDECAR_KEY = 'matricarmz.auth-session';

/** Что лежит в sidecar: только зашифрованный payload (hex) и метка времени. */
type SidecarSession = {
  enc: true;
  data: string;
  updatedAtMs?: number;
};

/**
 * localStorage — или null, если хранилища нет.
 *
 * Доступ к `globalThis.localStorage` сам по себе может бросить (приватный режим),
 * поэтому он под try/catch: отсутствие хранилища — не ошибка клиента.
 */
function sidecarStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Прочитать копию сессии.
 *
 * Возвращает только валидный зашифрованный payload; всё остальное (нет записи,
 * битый JSON, `enc !== true`, не-hex) — это «sidecar нет».
 */
export function readSidecarSession(): { enc: true; data: string } | null {
  const store = sidecarStorage();
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(SIDECAR_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SidecarSession | null;
    if (!parsed || parsed.enc !== true || typeof parsed.data !== 'string' || !parsed.data) return null;
    if (!/^[0-9a-f]+$/i.test(parsed.data)) return null;
    return { enc: true, data: parsed.data };
  } catch {
    return null;
  }
}

/**
 * Записать копию сессии.
 *
 * Открытый текст не пишется никогда (только `enc: true` с непустым payload) — так
 * же, как на десктопе: в sidecar лежит только зашифрованный blob.
 */
export function writeSidecarSession(stored: { enc: boolean; data: string }): void {
  // Never persist a plaintext session — encrypted payloads only.
  if (stored.enc !== true || !stored.data) return;
  const store = sidecarStorage();
  if (!store) return;
  try {
    store.setItem(
      SIDECAR_KEY,
      JSON.stringify({ enc: true, data: stored.data, updatedAtMs: Date.now() }, null, 2),
    );
  } catch {
    // Best-effort: без sidecar клиент просто вернётся к прежнему поведению
    // («пересборка БД = повторный вход»).
  }
}

/** Убрать копию сессии (явный выход из программы). */
export function clearSidecarSession(): void {
  const store = sidecarStorage();
  if (!store) return;
  try {
    store.removeItem(SIDECAR_KEY);
  } catch {
    // ignore
  }
}
