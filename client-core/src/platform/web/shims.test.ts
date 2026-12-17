// Тесты веб-шимов: браузер — fail-closed, а не «шифрование без ключа».
//
// Проверяем РЕШЕНИЯ, а не детали реализации:
//   * шифрования реплики в браузере нет (совет, этап 2, п. 6);
//   * E2E-шим отказывает СТРОГО (identity-подмена записала бы
//     `meta_json`/`payload_json` открытым текстом рядом с парком);
//   * временной папки в браузере нет — путь, который нельзя записать, — ложь.
import { describe, expect, it } from 'vitest';

import { e2eCrypto, nodeOs, safeStorage, setWebPlatformHooks } from './shims.js';

describe('веб-шимы: fail-closed', () => {
  it('защищённого хранилища ОС в браузере нет', () => {
    expect(safeStorage.isEncryptionAvailable()).toBe(false);
  });

  it('шифрование сессии в браузере отказывает, а не пишет открытым текстом', () => {
    expect(() => safeStorage.encryptString('сессия')).toThrow(/защищённого хранилища/i);
    expect(() => safeStorage.decryptString(Buffer.from('x'))).toThrow(/защищённого хранилища/i);
  });

  it('E2E в браузере выключен', () => {
    expect(e2eCrypto.isE2eEnabled()).toBe(false);
  });

  it('E2E-шим отказывает СТРОГО, если ключ есть, — identity-подмены быть не должно', () => {
    // Ключ в браузере появиться не может (isE2eEnabled() = false ⇒ ключа нет),
    // но если ключ всё-таки подсунут — отказ, а не молчаливая запись открытым
    // текстом рядом с шифрованными строками парка.
    expect(() => e2eCrypto.encryptRowSensitive({ payload: 'секрет' }, Buffer.from('key'))).toThrow();
    expect(() => e2eCrypto.decryptRowSensitive({ payload: 'секрет' }, [Buffer.from('key')])).toThrow();
  });

  it('без ключа E2E — no-op, как на десктопе (иначе в вебе падает каждая запись)', () => {
    // Контракт десктопа (`electron-app/src/main/services/sync/e2eCrypto.ts:49` и `:61`):
    // ключа нет ⇒ строка идёт как есть. Шим обязан вести себя так же: `toLedgerTx`
    // (`syncService.ts:1906`) зовёт `encryptRowSensitive` без условия, и отказ на
    // пустом ключе ронял ВЕСЬ push веба — ни документ, ни карточка не создавались.
    const row = { id: 'r1', payload: 'данные' };
    expect(e2eCrypto.encryptRowSensitive(row, null)).toBe(row);
    expect(e2eCrypto.encryptRowSensitive(row, undefined)).toBe(row);
    expect(e2eCrypto.decryptRowSensitive(row, [])).toBe(row);
    expect(e2eCrypto.getE2eKeys().primary).toBeNull();
    expect(e2eCrypto.getE2eKeys().all).toHaveLength(0);
  });

  it('имя устройства устойчиво и не пустое', () => {
    setWebPlatformHooks({});
    expect(nodeOs.hostname()).toBe('web');
    setWebPlatformHooks({ deviceName: () => 'Матрица РМЗ / web' });
    expect(nodeOs.hostname(), 'имя устройства должно быть безопасным для clientId').not.toContain(
      ' ',
    );
    setWebPlatformHooks({});
  });

  it('временной папки в браузере нет — отказ с причиной', () => {
    expect(() => nodeOs.tmpdir()).toThrow(/временной папки/i);
  });
});
