/**
 * Версионный барьер на двери записи `POST /ledger/tx/submit`.
 *
 * Зачем (решение владельца 31.12.2026 по итогам совета о пороге 426): после флипа
 * B6.1c-1 старая сборка, которая продолжает писать EAV HR-коды, получает
 * permanent-карантин `forbidden:frozen_eav_attr:*`, из которого для `attribute_values`
 * нет выхода «Отбросить». Отказ ДО применения батча (426) безопаснее: строки остаются
 * `pending` и уедут после обновления (проверено по коду: ветка `!r.ok` в
 * `syncService.ts` не зовёт ни `markPendingError`, ни карантин).
 *
 * Порог — **переменная окружения**, по умолчанию ВЫКЛЮЧЕН: включать его можно только
 * тогда, когда активный парк уже на сборке, которая умеет писать строгую `employees`.
 * Включённый порог отказывает и тем, кто версию не прислал: старые сборки поля
 * `client_version` не знают, а «не представился» сервер обязан читать как «старый».
 *
 * Сравнение версий — общим правилом `compareAppVersion` (эпохи нумерации: 1.x / CalVer /
 * 3.x), а не числами: «3 меньше 2026» — известная ловушка проекта.
 */
import { compareAppVersion, versionEpoch } from '@matricarmz/shared';

/** Переменная окружения порога: минимальная версия клиента, которой можно писать. */
export const WRITE_MIN_CLIENT_VERSION_ENV = 'SYNC_WRITE_MIN_CLIENT_VERSION';

export type WriteMinClientVersion = {
  /** Порог включён и корректен; `null` — выключен. */
  min: string | null;
  /** Значение переменной задано, но не разбирается как версия — порог не включён. */
  invalid: string | null;
};

export type WriteVersionGateResult =
  | { allowed: true }
  | { allowed: false; requiredVersion: string; clientVersion: string | null };

/**
 * Порог из окружения. Неразбираемое значение порогом не считается (иначе «3.176» против
 * мусора в env молча сравнивалось бы как «равны» — см. `compareAppVersion`).
 */
export function readWriteMinClientVersion(env: NodeJS.ProcessEnv = process.env): WriteMinClientVersion {
  const raw = String(env[WRITE_MIN_CLIENT_VERSION_ENV] ?? '').trim();
  if (!raw) return { min: null, invalid: null };
  if (versionEpoch(raw) === null) return { min: null, invalid: raw };
  return { min: raw, invalid: null };
}

/** Пускать ли клиента этой версии на дверь записи. */
export function evaluateWriteVersionGate(
  clientVersion: string | null | undefined,
  minVersion: string | null,
): WriteVersionGateResult {
  if (!minVersion) return { allowed: true };
  const client = String(clientVersion ?? '').trim();
  if (!client || versionEpoch(client) === null) {
    return { allowed: false, requiredVersion: minVersion, clientVersion: client || null };
  }
  if (compareAppVersion(client, minVersion) < 0) {
    return { allowed: false, requiredVersion: minVersion, clientVersion: client };
  }
  return { allowed: true };
}
