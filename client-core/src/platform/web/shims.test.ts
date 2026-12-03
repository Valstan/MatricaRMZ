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

  it('E2E-шим отказывает СТРОГО — identity-подмены быть не должно', () => {
    // Если бы encrypt был identity, веб записал бы чувствительные поля
    // открытым текстом рядом с шифрованными строками парка.
    expect(() => e2eCrypto.encryptRowSensitive({ payload: 'секрет' }, null)).toThrow();
    expect(() => e2eCrypto.decryptRowSensitive({ payload: 'секрет' }, [])).toThrow();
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
