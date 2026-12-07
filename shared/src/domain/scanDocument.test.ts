import { describe, expect, it } from 'vitest';

import {
  SCAN_DEFAULT_RESOLUTION_DPI,
  SCAN_DEFAULT_SETTINGS,
  SCAN_DEVICE_ABSENT,
  SCAN_FILE_EXTENSION,
  SCAN_IMAGE_FORMAT,
  SCAN_IMAGE_QUALITY,
  SCAN_MAX_RESOLUTION_DPI,
  SCAN_MODE_CHOICES,
  SCAN_MODE_LABELS,
  SCAN_PROGRESS_STAGES,
  SCAN_RESOLUTION_CHOICES,
  SCAN_SIZE_CHOICES,
  applyScanModeToBgra,
  buildNextScanFileName,
  buildScanFileName,
  buildScanFileStem,
  buildScanProgress,
  describeScanDevice,
  describeScanSettings,
  formatScanStamp,
  resolveScanMaxResolution,
  resolveScanResolution,
  sanitizeScanLabel,
  sanitizeScanSettings,
  scanMillimetersToPixels,
  scanModeNotice,
  scanResolutionNotice,
  scanTargetPixels,
  type ScanCapabilities,
  type ScanDeviceState,
} from './scanDocument.js';

// Правила скана (промт КАРМАНА #148): формат JPG, качество 80 %, имя предлагается
// автоматически по одному правилу и правится оператором.
//
// Настройки съёмки (промт КАРМАНА #178): режим, разрешение, размер листа — и
// честная подпись под ними («что получится на самом деле»).

describe('формат скана', () => {
  it('JPG и качество 80 % — зафиксированные правилом значения', () => {
    expect(SCAN_IMAGE_FORMAT).toBe('jpg');
    expect(SCAN_IMAGE_QUALITY).toBe(80);
    expect(SCAN_FILE_EXTENSION).toBe('.jpg');
  });
});

describe('имя скана', () => {
  it('одно правило: карточка + «скан» + штамп времени', () => {
    const at = new Date(2026, 10, 26, 14, 32, 7);
    expect(buildScanFileStem('Двигатель 41/26', at)).toBe('Двигатель 41-26 - скан 26.11.2026 14-32-07');
    expect(buildScanFileName('Двигатель 41/26', at)).toBe('Двигатель 41-26 - скан 26.11.2026 14-32-07.jpg');
  });

  it('в имени нет символов, которые Windows в имя файла не пускает', () => {
    const at = new Date(2026, 10, 26, 9, 5, 3);
    const name = buildScanFileName('Накладная: склад/№ 12 ? *', at);
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
    expect(name.endsWith('.jpg')).toBe(true);
  });

  it('две карточки в одну секунду не дают одинаковых имён', () => {
    const at = new Date(2026, 10, 26, 14, 32, 7);
    expect(buildScanFileName('Двигатель 41/26', at)).not.toBe(buildScanFileName('Двигатель 41/27', at));
  });

  it('без названия карточки имя всё равно осмысленное', () => {
    const at = new Date(2026, 10, 26, 14, 32, 7);
    expect(buildScanFileName('', at)).toBe('Скан 26.11.2026 14-32-07.jpg');
    expect(buildScanFileName('   ', at)).toBe('Скан 26.11.2026 14-32-07.jpg');
  });

  it('название карточки обрезается — иначе имя не влезает на диск', () => {
    const long = 'Д'.repeat(200);
    expect(sanitizeScanLabel(long).length).toBeLessThanOrEqual(60);
    const at = new Date(2026, 10, 26, 14, 32, 7);
    expect(buildScanFileName(long, at).length).toBeLessThanOrEqual(100);
  });

  it('штамп времени без двоеточий — их Windows не пускает в имя', () => {
    expect(formatScanStamp(new Date(2026, 0, 5, 8, 9, 4))).toBe('05.01.2026 08-09-04');
  });
});

describe('настройки съёмки (промт КАРМАНА #178)', () => {
  it('оператору предлагаются все три режима и все три размера', () => {
    // Критерий приёмки: «в окне настроек есть выбор режима: цветное, чёрно-белое,
    // серое» и «выбор размера: A4, A3 и максимум».
    expect([...SCAN_MODE_CHOICES]).toEqual(['color', 'grayscale', 'blackwhite']);
    expect([...SCAN_SIZE_CHOICES]).toEqual(['a4', 'a3', 'max']);
    expect([...SCAN_RESOLUTION_CHOICES]).toEqual([150, 300, 'max']);
  });

  it('по умолчанию — цвет, 300 dpi и лист A4 (заказ владельца 07.12.2026)', () => {
    // Раньше стояло «максимум сканера» (потолок 600 dpi) и «во всю доступную
    // величину» — оператору приходилось каждый раз переключать. Теперь дефолт —
    // то, что просит владелец: 300 dpi и A4.
    expect(SCAN_DEFAULT_SETTINGS).toEqual({ resolution: 300, mode: 'color', size: 'a4' });
    expect(SCAN_DEFAULT_RESOLUTION_DPI).toBe(300);
  });

  it('«максимум сканера» остался выбором оператора, но не умолчанием', () => {
    // Потолок 600 dpi не тронут: он честная оптическая граница, а не умолчание.
    expect(SCAN_MAX_RESOLUTION_DPI).toBe(600);
    expect(SCAN_RESOLUTION_CHOICES).toContain('max');
    expect(SCAN_DEFAULT_SETTINGS.resolution).not.toBe('max');
    expect(SCAN_DEFAULT_SETTINGS.size).not.toBe('max');
  });

  it('названия режимов — словами оператора, а не буквами драйвера', () => {
    expect(SCAN_MODE_LABELS.color).toBe('Цветное');
    expect(SCAN_MODE_LABELS.grayscale).toBe('Серое');
    expect(SCAN_MODE_LABELS.blackwhite).toBe('Чёрно-белое');
  });
});

describe('настройки извне чистятся (заказ владельца 07.12.2026)', () => {
  it('знакомое значение принимается, незнакомое — заменяется умолчанием', () => {
    expect(sanitizeScanSettings({ resolution: 150, mode: 'grayscale', size: 'a3' })).toEqual({
      resolution: 150,
      mode: 'grayscale',
      size: 'a3',
    });
  });

  it('пришедшая с порчи или из хранилища чепуха не ломает съёмку', () => {
    expect(sanitizeScanSettings({ resolution: 'какая-то дичь', mode: 42, size: null })).toEqual(
      SCAN_DEFAULT_SETTINGS,
    );
    expect(sanitizeScanSettings(null)).toEqual(SCAN_DEFAULT_SETTINGS);
    expect(sanitizeScanSettings(undefined)).toEqual(SCAN_DEFAULT_SETTINGS);
    expect(sanitizeScanSettings('не объект')).toEqual(SCAN_DEFAULT_SETTINGS);
  });
});

describe('имя для следующего листа (несколько листов подряд)', () => {
  it('первый лист — обычное имя по правилу', () => {
    const at = new Date(2026, 11, 7, 15, 38, 22);
    expect(buildNextScanFileName('Двигатель 41/26', at, [])).toBe('Двигатель 41-26 - скан 07.12.2026 15-38-22.jpg');
  });

  it('совпавшее имя не повторяется — второй лист не затёр бы первый', () => {
    const at = new Date(2026, 11, 7, 15, 38, 22);
    const first = buildNextScanFileName('Двигатель 41/26', at, []);
    const second = buildNextScanFileName('Двигатель 41/26', at, [first]);
    expect(second).not.toBe(first);
    expect(second.endsWith('.jpg')).toBe(true);
    // Счётчик — ДО расширения, а не после: иначе имя было бы «.jpg (2)».
    expect(second).not.toContain('.jpg (2)');
  });

  it('имя не повторяется и после десятка листов подряд', () => {
    const at = new Date(2026, 11, 7, 15, 38, 22);
    const used: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const name = buildNextScanFileName('Карточка', at, used);
      expect(used).not.toContain(name);
      used.push(name);
    }
    expect(new Set(used).size).toBe(10);
  });
});

describe('состояние устройства видно оператору', () => {
  const CAPS: ScanCapabilities = {
    maxResolution: 300,
    supportedResolutions: [150, 300],
    supportedModes: ['grayscale', 'color'],
    bedMm: { width: 210, height: 297 },
  };

  it('подпись называет устройство и его настоящие параметры', () => {
    const state: ScanDeviceState = {
      present: true,
      deviceId: '{6BDD1FC6}',
      deviceName: 'HP LaserJet MFP M437-M443',
      capabilities: CAPS,
      probedAt: 1,
      code: null,
      error: '',
    };
    const caption = describeScanDevice(state);
    expect(caption).toContain('HP LaserJet MFP M437-M443');
    expect(caption).toContain('300 dpi');
  });

  it('устройства нет — подпись говорит об этом прямо, а не молчит', () => {
    expect(describeScanDevice(null)).toContain('Сканер не найден');
    expect(describeScanDevice(SCAN_DEVICE_ABSENT)).toContain('Сканер не найден');
  });
});

describe('разрешение: сканер может не уметь запрошенное', () => {
  it('берётся наибольшее поддерживаемое, что не выше запроса', () => {
    // Замер на боевой машине (28.11.2026): WIA-устройство HP LaserJet MFP
    // M437-M443 умеет {75, 100, 150, 200} dpi — 300 через WIA не берётся.
    expect(resolveScanResolution(300, [75, 100, 150, 200])).toBe(200);
    expect(resolveScanResolution(150, [75, 100, 150, 200])).toBe(150);
    expect(resolveScanResolution(600, [75, 100, 150, 200])).toBe(200);
  });

  it('если поддерживаемых меньше запроса нет — берётся наименьшее из доступных', () => {
    expect(resolveScanResolution(150, [300, 600])).toBe(300);
  });

  it('когда список пуст, разрешение остаётся запрошенным', () => {
    expect(resolveScanResolution(300, [])).toBe(300);
  });

  it('подпись говорит словами, что сканер не умеет запрошенное', () => {
    expect(scanResolutionNotice(300, 300)).toBe('');
    expect(scanResolutionNotice(300, 200)).toContain('200 dpi');
    expect(scanResolutionNotice(300, 200)).toContain('не умеет 300 dpi');
  });

  it('режим, которого сканер не умеет, тоже говорится словами', () => {
    expect(scanModeNotice('color', 'color')).toBe('');
    expect(scanModeNotice('color', 'grayscale')).toContain('Серое');
  });
});

describe('потолок разрешения: 600 dpi (решение владельца 28.11.2026)', () => {
  /** Сканер, который умеет больше потолка. */
  const CAPS_1200: ScanCapabilities = {
    maxResolution: 1200,
    supportedResolutions: [150, 300, 600, 1200],
    supportedModes: ['color'],
    bedMm: { width: 297, height: 420 },
  };

  it('потолок — 600 dpi', () => {
    expect(SCAN_MAX_RESOLUTION_DPI).toBe(600);
  });

  it('максимум сканера ограничен потолком — окно и съёмка считают одинаково', () => {
    expect(resolveScanMaxResolution(CAPS_1200)).toBe(600);
  });

  it('сканер со скромным максимумом остаётся со своим', () => {
    const caps: ScanCapabilities = { ...CAPS_1200, maxResolution: 200, supportedResolutions: [75, 100, 150, 200] };
    expect(resolveScanMaxResolution(caps)).toBe(200);
  });

  it('не ответивший сканер — максимума нет (ноль, а не выдуманное число)', () => {
    expect(resolveScanMaxResolution(null)).toBe(0);
    expect(resolveScanMaxResolution(undefined)).toBe(0);
  });

  it('запрошенное выше потолка не превышает потолок', () => {
    expect(resolveScanResolution(1200, [150, 300, 600, 1200])).toBe(600);
  });

  it('и то, что умеет сканер, выше потолка мы тоже не берём', () => {
    // Сканер умеет только 1200 — но столько мы не просим.
    expect(resolveScanResolution(1200, [1200])).toBe(600);
  });
});

describe('размер листа в пикселях', () => {
  it('миллиметры переводятся в пиксели при заданном разрешении', () => {
    expect(scanMillimetersToPixels(210, 300)).toBe(2480);
    expect(scanMillimetersToPixels(297, 300)).toBe(3507);
    expect(scanMillimetersToPixels(297, 200)).toBe(2338);
  });

  it('A4 и A3 считаются по листу, а «во всю величину» — по стеклу сканера', () => {
    const bedMm = { width: 297, height: 420 };
    expect(scanTargetPixels({ size: 'a4', dpi: 200, bedMm })).toEqual({ width: 1653, height: 2338 });
    expect(scanTargetPixels({ size: 'a3', dpi: 200, bedMm })).toEqual({ width: 2338, height: 3307 });
    expect(scanTargetPixels({ size: 'max', dpi: 200, bedMm })).toEqual({ width: 2338, height: 3307 });
  });

  it('размер кадра никогда не нулевой — иначе драйверу нечего снимать', () => {
    expect(scanMillimetersToPixels(210, 0)).toBe(0);
    expect(scanTargetPixels({ size: 'a4', dpi: 200, bedMm: { width: 297, height: 420 } }).width).toBeGreaterThan(0);
  });
});

describe('режим кадра: серый отличается от чёрно-белого', () => {
  /** Пиксель цвета: R=200, G=100, B=50. */
  const colorPixel = [50, 100, 200, 255];

  function render(mode: 'color' | 'grayscale' | 'blackwhite'): number[] {
    const buf = new Uint8Array(colorPixel);
    const out = applyScanModeToBgra(buf, 1, 1, mode);
    return [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0, out[3] ?? 0];
  }

  it('цветное сохраняет каналы как есть', () => {
    expect(render('color')).toEqual(colorPixel);
  });

  it('серое делает каналы одинаковыми, но тон сохраняет', () => {
    const gray = render('grayscale');
    expect(gray[0]).toBe(gray[1]);
    expect(gray[1]).toBe(gray[2]);
    // Полутон: не белый и не чёрный — оттенок остался.
    expect(gray[0]).toBeGreaterThan(0);
    expect(gray[0]).toBeLessThan(255);
  });

  it('чёрно-белое оставляет два тона: белый или чёрный', () => {
    const bw = render('blackwhite');
    expect([0, 255]).toContain(bw[0]);
    expect(bw[0]).toBe(bw[1]);
    expect(bw[1]).toBe(bw[2]);
  });

  it('серый и чёрно-белое дают РАЗНЫЕ картинки — их можно перепутать', () => {
    expect(render('grayscale')).not.toEqual(render('blackwhite'));
  });
});

describe('подпись под настройками', () => {
  it('в одной строке: режим, разрешение, размер и кадр в пикселях', () => {
    const text = describeScanSettings({
      mode: 'color',
      resolution: 300,
      size: 'a4',
      framePixels: { width: 2480, height: 3507 },
    });
    expect(text).toContain('Цветное');
    expect(text).toContain('300 dpi');
    expect(text).toContain('A4');
    expect(text).toContain('2480×3507');
  });
});

describe('полоса прогресса съёма', () => {
  it('три этапа: ищем сканер → снимаем → сохраняем', () => {
    expect([...SCAN_PROGRESS_STAGES]).toEqual(['searching', 'capturing', 'saving']);
  });

  it('полоса идёт по этапам и доходит до конца', () => {
    const first = buildScanProgress('searching');
    const second = buildScanProgress('capturing');
    const last = buildScanProgress('saving');
    expect(first.done).toBe(0);
    expect(second.done).toBe(1);
    expect(last.done).toBe(2);
    expect(last.total).toBe(3);
    // Этапы названы словами оператора.
    expect(first.label).toContain('Ищем сканер');
    expect(second.label).toContain('Снимаем');
    expect(last.label).toContain('Сохраняем');
  });
});
