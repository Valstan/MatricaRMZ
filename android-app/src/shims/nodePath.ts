// Шим 'node:path' — тело живёт в общем пакете `@matricarmz/client-core`
// (перенос 03.12.2026, этап 2 нитки веб-паритета).
//
// Реализация переносима (POSIX-стиль нужен и планшету, и вебу), и второй
// такой же шим в вебе был бы молчаливой копией.
export { basename, dirname, extname, join, resolve } from '@matricarmz/client-core/shims/nodePath';
export { default } from '@matricarmz/client-core/shims/nodePath';
