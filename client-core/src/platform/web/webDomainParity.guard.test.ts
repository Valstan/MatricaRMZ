// Гейт паритета доменов: десктоп ↔ веб (нить веб-паритета, этап 4).
//
// ЗАЧЕМ. Решение владельца (03.12.2026): веб-админ — полноценный клиент, объём
// = полный паритет (369 мостов в 56 доменах). Домены подключаются к вебу ТЕМИ ЖЕ
// настоящими `ipc/register/*`, что и на десктопе, — значит, список доменов на
// десктопе и в вебе должен совпадать.
//
// ЧТО ЛОВИТ. Домен добавили на десктопе (или на планшете) — а в вебе он молча
// не заработал: канала нет, интерфейс показывает «ошибка сохранения», и
// оператор решает, что программа сломалась. Именно этот класс дефекта владелец
// диагностировал как «недостаточно прав» (промт КАРМАНА #142).
//
// МОЛЧАЛИВЫЙ ОТКАЗ ЗАПРЕЩЁН. Домен, которого в браузере физически нет (диск,
// WIA-сканер, установщик .exe, почта ОС), обязан отвечать ОТКАЗОМ С ПРИЧИНОЙ —
// такие домены перечислены в карте отказов (`platform/web/failureMap.ts`).
// Проверка 3 требует, чтобы у каждого такого домена была причина; проверка 4 —
// чтобы отказ накрывал реальные каналы preload (иначе запись мёртвая и гейт
// зеленеет враньё).
//
// ПРОВЕРКА СТАТИЧЕСКАЯ (по коду регистрации), а не функциональная: «канал из
// домена есть в мосте?» — про поверхность; «работает ли он» — факт на стенде
// (`bench/web-shell-check.mjs`).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { WEB_DOMAIN_EXCEPTIONS } from './failureMap.js';

const REPO = resolve(__dirname, '../../../..');

const DESKTOP_REGISTRY = resolve(REPO, 'electron-app/src/main/ipc/registerIpc.ts');
const WEB_WIRING = resolve(REPO, 'client-core/src/platform/web/ipcWiring.ts');
const PRELOAD = resolve(REPO, 'electron-app/src/preload/index.ts');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Имена доменов из вызовов `registerXxxIpc(...)`. */
function registeredDomains(source: string): Set<string> {
  const out = new Set<string>();
  for (const m of source.matchAll(/\bregister([A-Za-z0-9]+)Ipc\s*\(/g)) out.add(m[1] as string);
  return out;
}

/** Каналы preload, которые зовёт renderer. */
function preloadChannels(): string[] {
  const text = read(PRELOAD);
  const out = new Set<string>();
  for (const m of text.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)) out.add(m[1] as string);
  return [...out];
}

const desktop = registeredDomains(read(DESKTOP_REGISTRY));
const web = registeredDomains(read(WEB_WIRING));
const refusalDomains = new Set<string>(WEB_DOMAIN_EXCEPTIONS.map((d) => d.domain));
const preload = preloadChannels();

/**
 * Домен, который в вебе есть, а на десктопе нет.
 *
 * `FilesBridge` — мост вложений для платформ без диска: на десктопе своя
 * реализация `Files` (вокруг путей на диске), у веба — общий мост из
 * `client-core`. Это единственное расхождение, и оно названо.
 */
const WEB_NATIVE_DOMAINS: readonly string[] = ['FilesBridge'];

describe('паритет доменов: десктоп ↔ веб', () => {
  it('реестры прочитаны (иначе гейт молчит вхолостую)', () => {
    expect(desktop.size, 'десктопных доменов подозрительно мало').toBeGreaterThan(40);
    expect(web.size, 'веб-доменов подозрительно мало').toBeGreaterThan(40);
  });

  it('каждый домен десктопа в вебе либо заведён, либо отказан по карте отказов', () => {
    const missing = [...desktop]
      .filter((d) => !web.has(d) && !refusalDomains.has(d))
      .sort();
    expect(
      missing,
      'домен заведён на десктопе, но в вебе его нет — ни каналов, ни отказа с причиной: в браузере он молча не работает',
    ).toEqual([]);
  });

  it('в вебе нет «своих» доменов, которых нет на десктопе', () => {
    const extra = [...web].filter((d) => !desktop.has(d) && !WEB_NATIVE_DOMAINS.includes(d)).sort();
    expect(extra, 'домен есть только в вебе — расхождение в другую сторону').toEqual([]);
  });

  it('у каждого отказа по домену есть причина — «в браузере этого нет» без причины не причина', () => {
    for (const d of WEB_DOMAIN_EXCEPTIONS) {
      expect(d.reason.trim().length, `у отказа по домену ${d.domain} нет причины`).toBeGreaterThan(20);
      expect(d.channelPrefixes.length, `у отказа по домену ${d.domain} нет префиксов каналов`).toBeGreaterThan(0);
    }
  });

  it('отказ по домену накрывает реальные каналы preload (иначе правило мёртвое)', () => {
    for (const d of WEB_DOMAIN_EXCEPTIONS) {
      const hit = preload.filter((c) => d.channelPrefixes.some((p) => c === p || c.startsWith(p)));
      expect(hit.length, `отказ по домену ${d.domain} не накрывает ни одного канала preload`).toBeGreaterThan(0);
    }
  });

  it('отказ по домену не объявлен, а сам домен в вебе заведён (запись протухла)', () => {
    // Домен завели в вебе — а отказ о нём остался в карте. Тогда канал домена
    // отвечает «в браузере этого нет», хотя он есть: молчащий неверный отказ.
    const stale = WEB_DOMAIN_EXCEPTIONS.filter((d) => web.has(d.domain)).map((d) => d.domain);
    expect(stale, 'домен заведён в вебе, а отказ о нём остался в карте отказов — уберите запись').toEqual([]);
  });

  it('нативный домен веба действительно заведён — иначе запись протухла', () => {
    const stale = WEB_NATIVE_DOMAINS.filter((d) => !web.has(d)).sort();
    expect(stale, 'нативный домен веба объявлен, но не заведён — уберите запись').toEqual([]);
  });
});
