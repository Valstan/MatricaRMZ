// Тесты идиомы «байты → hex»: единственный дом предиката, значит и проверка
// его результата — здесь (паритет с десктопом держат гейты android-app).
import { describe, expect, it } from 'vitest';

import { bytesToHex, sha256Hex } from './hex.js';

describe('идиома «байты → hex»', () => {
  it('байты кодируются по два знака, в нижнем регистре', () => {
    expect(bytesToHex(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff');
  });

  it('пустая строка даёт нули', () => {
    expect(bytesToHex(new Uint8Array([]))).toBe('');
  });

  it('sha256 от текста совпадает с эталоном', async () => {
    await expect(sha256Hex('')).resolves.toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });
});
