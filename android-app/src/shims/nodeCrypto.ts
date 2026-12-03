// Шим 'node:crypto' — тело живёт в общем пакете `@matricarmz/client-core`
// (перенос 03.12.2026, этап 2 нитки веб-паритета).
//
// Реализация переносима (WebCrypto есть и в WebView, и в браузере), и второй
// такой же шим в вебе был бы молчаливой копией.
export { createHash, randomBytes, randomUUID } from '@matricarmz/client-core/shims/nodeCrypto';
export { default } from '@matricarmz/client-core/shims/nodeCrypto';
