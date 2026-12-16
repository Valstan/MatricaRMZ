// Шим 'database/db' для БРАУЗЕРА.
//
// ЗАЧЕМ ФАЙЛ. Основной сервис Electron-клиента
// (`electron-app/src/main/database/db.ts`) открывает локальную реплику через
// better-sqlite3-multiple-ciphers (шифрование на диске, ключ в DPAPI). В браузере
// ни better-sqlite3, ни файла реплики на диске нет: реплика веба живёт в OPFS и
// открывается движком `@sqlite.org/sqlite-wasm` внутри Worker
// (`client-core/src/sqlite/webSqlite.ts`).
//
// ПОЧЕМУ ЧЕСТНЫЙ ОТКАЗ. Десктопные open-функции возвращают `{ sqlite, db }` —
// соединение с файлом. Подменить его чем-то «похожим» нельзя: вызывающий код
// (воркеры данных и синка, `bootstrap/runtimeInitDeps.ts`) рассчитывает на файл на
// диске. Поэтому open отказывает с причиной, а `getSqliteHandle()` честно отдаёт
// null: «десктопного соединения в браузере нет».
//
// ВАЖНО. Это НЕ отказ «веб не умеет работать с БД»: реплика в вебе есть, она живёт
// по другому пути (OPFS + sqlite-wasm) и открывается не здесь.
//
// ОБРАЗЕЦ: `android-app/src/shims/dbHandle.ts` (планшет) — там причина «нет
// better-sqlite3», здесь — та же причина плюс указание, где реплика веба лежит.

/** Открыть реплику для записи — в браузере нечем (нет better-sqlite3). */
export function openSqlite(): never {
  throw new Error(
    'в браузере нет better-sqlite3: реплика клиента живёт в OPFS и открывается движком sqlite-wasm (client-core/src/sqlite/webSqlite.ts)',
  );
}

/** Открыть реплику только для чтения — в браузере нечем (нет better-sqlite3). */
export function openSqliteReadonly(): never {
  throw new Error(
    'в браузере нет better-sqlite3: реплику клиента только для чтения открывает sqlite-wasm поверх OPFS (client-core/src/sqlite/webSqlite.ts)',
  );
}

/** Десктопного соединения с файлом в браузере нет — и врать про него нельзя. */
export function getSqliteHandle(): null {
  return null;
}
