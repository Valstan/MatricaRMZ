// Шим 'node:os' для БРАУЗЕРА.
//
// `hostname()` — устойчивое имя устройства для clientId/heartbeat: у вкладки
// своего имени нет, но имя должно быть ОДНИМ для всех вкладок одной машины
// (иначе каждая вкладка = свой клиент в ledger, и владелец увидит «кучу
// клиентов» вместо одного). Поэтому имя хранится в localStorage и при
// отсутствии создаётся один раз на машину.
//
// `tmpdir()` — честный отказ: временной папки на диске у вкладки нет.
//
// ОБРАЗЕЦ: `client-core/src/platform/web/shims.ts` (уже содержит nodeOs для
// веба) — этот файл ТОТ ЖЕ дом правила, поэтому он переиспользует его, а не
// заводит вторую реализацию.

import { nodeOs } from './shims.js';

export const hostname = (): string => nodeOs.hostname();
export const tmpdir = (): string => nodeOs.tmpdir();
export const homedir = (): string => nodeOs.tmpdir();
export const platform = (): string => 'browser';
export const release = (): string => 'browser';
export const arch = (): string => 'wasm';

export default { hostname, tmpdir, homedir, platform, release, arch };
