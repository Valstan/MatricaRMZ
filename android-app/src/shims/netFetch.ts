// Шим сетевого слоя планшетного порта — тело живёт в общем пакете
// `@matricarmz/client-core` (перенос 03.12.2026, этап 2 нитки веб-паритета).
//
// Реализация переносима (fetch есть и в WebView, и в браузере), и второй
// такой же шим в вебе был бы молчаливой копией, которая со временем
// разошлась бы с планшетной.
export {
  downloadToFileWithProgress,
  downloadWithResume,
  fetchWithRetry,
  isTransientNetworkError,
  putBufferWithProgress,
} from '@matricarmz/client-core/shims/netFetch';
export type { RetryOptions } from '@matricarmz/client-core/shims/netFetch';
