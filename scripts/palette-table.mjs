// Печать палитры каталога ПП таблицей + проверка контраста (для отчёта).
import {
  productionProgramPaletteContrast,
  productionProgramPaletteHalfTone,
  productionProgramPaletteMonthTone,
  productionProgramPaletteShopTone,
  productionProgramPaletteTextColor,
  productionProgramPaletteYearTone,
} from '../shared/dist/domain/productionProgramPalette.js';

const MONTH_NAMES = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

function luminance(hex) {
  const raw = hex.replace('#', '');
  const num = Number.parseInt(raw, 16);
  const ch = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

const rows = [];
for (let i = 0; i < 8; i += 1) {
  const t = productionProgramPaletteYearTone(2020 + i);
  rows.push({ level: 'год', name: `${2020 + i} (шаг ${i})`, ...t });
}
for (let m = 1; m <= 12; m += 1) {
  const t = productionProgramPaletteMonthTone(m);
  rows.push({ level: 'месяц', name: MONTH_NAMES[m - 1], ...t });
}
for (const h of [1, 2]) {
  const t = productionProgramPaletteHalfTone(h);
  rows.push({ level: 'половина', name: `${h}-я половина`, ...t });
}
for (let i = 1; i <= 8; i += 1) {
  const t = productionProgramPaletteShopTone(i);
  rows.push({ level: 'цех', name: `№${i}`, ...t });
}

let bad = 0;
for (const r of rows) {
  const onWhite = productionProgramPaletteContrast(r.background, '#ffffff');
  const onInk = productionProgramPaletteContrast(r.background, '#1f2937');
  const chosen = productionProgramPaletteTextColor(r.background);
  const contrast = chosen === '#ffffff' ? onWhite : onInk;
  if (contrast < 4.5) bad += 1;
  console.log(
    [
      r.level.padEnd(8),
      r.name.padEnd(18),
      r.background,
      r.border,
      r.text,
      `L=${luminance(r.background).toFixed(3)}`,
      `белый=${onWhite.toFixed(2)}`,
      `ink=${onInk.toFixed(2)}`,
      `выбран=${contrast.toFixed(2)}${contrast < 4.5 ? '  ❌' : ''}`,
    ].join('  '),
  );
}
console.log(`\nниже порога 4.5: ${bad} из ${rows.length}`);
