// Общий механизм карты отказов: «канал отвечает с причиной» — правило ОДНО на
// все платформы, а СПИСОК отказов — параметр платформы.
//
// Решение совета (этап 2, п. 8; docs/council/2026-12-03-web-admin-stage2-replica/
// 99-verdict.md, п. 8): «карта отказов — параметр платформы, а не второй файл».
// Значит: поиск причины живёт здесь, а объявляют причины платформы —
// планшет (`android-app/src/core/tabletDomains.ts`) и браузер
// (`platform/web/failureMap.ts`).
//
// ЗАЧЕМ так. Молчаливый отказ выглядит для оператора так же, как «не хватает
// прав», — а это ровно тот диагноз, который владелец ставил неверно (промт
// КАРМАНА #142). Правило «отказ называет причину» — одно; перечень причин у
// каждой платформы свой (у веба печать есть — решение владельца 03.12.2026,
// а диска, WIA-сканера, установщика .exe и почты ОС нет).

/** Канал зарегистрированного домена, который на платформе физически не работает. */
export type ChannelRefusalRule = {
  /** Точное имя канала. */
  channel: string;
  /** Почему канал на этой платформе не работает. */
  reason: string;
};

/** Домен, которого на платформе нет целиком. */
export type DomainRefusalRule = {
  /**
   * Имя домена как в `electron-app/src/main/ipc/registerIpc.ts` — имя
   * register-модуля без слова `register` и `Ipc` (`Files`, `FileSearch`, …).
   */
  domain: string;
  /** Префиксы каналов домена — по ним отказ находит свою причину. */
  channelPrefixes: readonly string[];
  /** Почему домена нет на платформе — правда, а не отписка. */
  reason: string;
};

/** Карта отказов одной платформы: точные каналы + домены-исключения. */
export type PlatformFailureMap = {
  /** Каналы, зарегистрированные, но физически невозможные на платформе. */
  channels: readonly ChannelRefusalRule[];
  /** Домены, которых на платформе нет целиком. */
  domains: readonly DomainRefusalRule[];
};

/**
 * Причина, по которой канала нет на платформе, — или null, если канал должен
 * работать.
 *
 * Ищется по двум спискам: сначала точный канал (зарегистрированный домен, но
 * физически невозможный на платформе), потом префиксы каналов доменов-
 * исключений (домен на платформе не подключён целиком).
 */
export function channelRefusalReason(channel: string, map: PlatformFailureMap): string | null {
  const rule = map.channels.find((r) => r.channel === channel);
  if (rule) return rule.reason;
  for (const ex of map.domains) {
    for (const prefix of ex.channelPrefixes) {
      if (channel === prefix || channel.startsWith(prefix)) return ex.reason;
    }
  }
  return null;
}

/** Имена доменов-исключений (для гейта паритета). */
export function exceptionDomains(map: PlatformFailureMap): ReadonlySet<string> {
  return new Set(map.domains.map((e) => e.domain));
}
