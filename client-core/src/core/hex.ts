// Один дом для двух идиом слоя клиента: «байты → hex» и «sha256 от текста → hex».
//
// ЗАЧЕМ. Идиома `Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')`
// была написана вчетверо: шифрование сессии (шим `electron`), пароль реплики
// (`platform/replica.ts`), хэш миграции (`db/migrations/drizzleChain.ts`) и хэш схемы
// сервера (`db/migrations/clientSchemaCompatible.ts`). Две из этих копий обязаны
// БИТ-В-БИТ совпадать с десктопными (паритет хэшей держит гейт
// `db/migrations/clientSchemaCompatible.test.ts`, бухгалтерию миграций —
// `db/migrations/drizzleChain.test.ts`), и разъехались бы они тихо: тест поймает
// несовпадение хэша, но не «почему» оно разошлось.
//
// ВАЖНО. Здесь только кодирование байт, НЕ шифрование: ноль-байтовый «пароль»
// реплики и identity-«шифрование» сессии — разные вещи, и обе deliberately
// identity (см. шапку `shims/electron.ts`).
//
// Перенос из android-app: предикат `toString(16)` должен иметь один дом на все
// платформы — иначе веб скопирует идиому молча (гейт «один источник правды»
// расширен по области на клиентское ядро).

/** Байты → hex (нижний регистр, по два знака на байт). */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** SHA-256 от текста → hex. Тот же результат, что у node:crypto `.digest('hex')`. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}
