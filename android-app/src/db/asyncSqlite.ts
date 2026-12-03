// Дом интерфейса `AsyncSqlite` — общий пакет `@matricarmz/client-core`
// (перенос 03.12.2026, этап 2 нитки веб-паритета:
// docs/plans/web-admin-parity-2026-12.md §Этап 2, п. 1).
//
// Здесь — только реэкспорт. Копия объявления интерфейса в планшетном пакете
// разъехалась бы с браузерной реализацией: реализаций уже три (планшет —
// Capacitor, десктоп/тесты — better-sqlite3, браузер — sqlite-wasm + OPFS), и
// объявление должно быть одно на всех.
export type { AsyncSqlite, RunResult, SqlValue } from '@matricarmz/client-core/db/asyncSqlite';
