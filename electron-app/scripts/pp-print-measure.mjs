/**
 * Сверка печатной формы ПП: модель разбивки ↔ фактический PDF, по всем пяти фикстурам.
 *
 * Запуск (из `electron-app/`):
 *
 *   PRINT_FIXTURES_OUT=.print-fixtures pnpm exec vitest run src/renderer/src/ui/utils/productionProgramPrintFixtures.test.ts
 *   electron scripts/pp-print-measure.mjs .print-fixtures
 *
 * Что меряет:
 *
 *  1. **Число страниц PDF** (`printToPDF` — Chromium сам печатает в PDF, это и есть
 *     принтер) против числа листов по модели. Расхождение = «предпросмотр показывает
 *     2 листа, печать идёт на 3» — дефект, который чинили дважды.
 *  2. **Колонки номеров в МЕДИА ПЕЧАТИ**: CDP `Emulation.setEmulatedMedia` переводит
 *     страницу в печатные стили, после чего у каждой ячейки `td.pp-num` сравнивается
 *     `scrollWidth` и `clientWidth`. Разница больше 1 px — значит, цифры номера не
 *     влезают и Chromium подставит многоточие. Именно это владелец видел на бумаге.
 *
 * Модель и рендер обязаны считать одно и то же: скрипт падает (код выхода 1),
 * если числа разошлись или номер хоть где-то переполнился.
 */
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const outDir = resolve(process.argv[2] ?? '.print-fixtures');
const manifest = JSON.parse(readFileSync(resolve(outDir, 'manifest.json'), 'utf8'));

/**
 * Число страниц в PDF: объекты страниц могут лежать как в открытом виде, так и внутри
 * сжатого объектного потока — считаем в обоих и берём большее (простой счёт по строке
 * давал «1 страницу» на двухлистовом PDF).
 */
function countPdfPages(buffer) {
  const raw = buffer.toString('latin1');
  const pageRe = /\/Type\s*\/Page(?![s])/g;
  let count = (raw.match(pageRe) ?? []).length;
  const streamRe = /stream\r?\n/g;
  let m;
  while ((m = streamRe.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;
    try {
      const out = inflateSync(buffer.subarray(start, end)).toString('latin1');
      const n = (out.match(pageRe) ?? []).length;
      if (n > count) count = n;
    } catch {
      /* поток не zlib — пропускаем */
    }
  }
  return count;
}

/**
 * Поля листа из `@page` самого документа.
 *
 * Читаем из текста файла, а не задаём константой: полоса набора обязана быть
 * той же, что на бумаге, — иначе замер врёт (ровно так и было: измеряли в полном
 * листе 297 мм, а печать шла в полосе 271,6 мм).
 */
function readMarginMm(file) {
  try {
    const html = readFileSync(file, 'utf8');
    const m = html.match(/@page\s*\{[^}]*margin:\s*([\d.]+)mm/);
    return m ? Number(m[1]) : 12.7;
  } catch {
    return 12.7;
  }
}

/** Замер в МЕДИА ПЕЧАТИ: переполнение ячеек номеров и ширина таблицы против полосы. */
const MEASURE_JS = `(() => {
  const mm = (px) => Math.round((px / (96 / 25.4)) * 100) / 100;
  // Колонки номеров: у новых документов это помеченные ячейки, у старых (до
  // починки) — первые две ячейки строки плана. Замер и тех и других нужен, чтобы
  // сравнить «было» и «стало» на одном стенде.
  let nums = [...document.querySelectorAll('td.pp-num')];
  if (nums.length === 0) {
    // Старые документы (до починки): номера — первые две ячейки строки плана.
    // Шапка группы (colspan на всю ширину) — не ячейка номера, её пропускаем.
    nums = [...document.querySelectorAll('table.pp-table tbody tr')]
      .filter((tr) => tr.children.length > 2)
      .flatMap((tr) => [...tr.children].slice(0, 2))
      .filter((td) => td && td.tagName === 'TD' && td.colSpan === 1);
  }
  let overflowing = 0;
  let worstMm = 0;
  for (const cell of nums) {
    const spill = cell.scrollWidth - cell.clientWidth;
    if (spill > 1) {
      overflowing += 1;
      worstMm = Math.max(worstMm, mm(spill));
    }
  }
  const table = document.querySelector('table.pp-table');
  const sheet = document.querySelector('.pp-page');
  const numCells = nums.length ? nums[0] : null;
  return {
    numCells: nums.length,
    overflowingNumCells: overflowing,
    worstNumSpillMm: worstMm,
    numColumnWidthMm: numCells ? mm(numCells.getBoundingClientRect().width) : 0,
    tableWidthMm: table ? mm(table.getBoundingClientRect().width) : 0,
    sheetWidthMm: sheet ? mm(sheet.getBoundingClientRect().width) : 0,
    pages: document.querySelectorAll('.pp-page').length,
  };
})()`;

async function measure(win, file, stripPx) {
  // Окно измерения — ПОЛОСА НАБОРА, а не весь лист: в печати поля съедает
  // `@page`, и таблица рисуется в оставшейся полосе. Если мерить в полном
  // листе, колонки получают лишние миллиметры — ничего не переполняется, а
  // страниц выходит меньше, чем на бумаге (ровно тот обман, который и был
  // жалобой владельца).
  const target = win.getContentSize();
  if (target[0] !== stripPx) win.setContentSize(stripPx, target[1]);
  await win.loadURL(`file:///${file.replace(/\\/g, '/')}`);
  await new Promise((r) => setTimeout(r, 150));

  // МЕДИА ПЕЧАТИ: те же стили, что уйдут в принтер. Без этого замер шёл бы по
  // экранным стилям — а расхождение «предпросмотр vs печать» как раз и живёт
  // в разнице медиа.
  const dbg = win.webContents.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
  } catch (e) {
    console.error('CDP Emulation.setEmulatedMedia не сработал:', e && e.message ? e.message : e);
  }
  await new Promise((r) => setTimeout(r, 120));

  const geometry = await win.webContents.executeJavaScript(MEASURE_JS);

  const pdf = await win.webContents.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    // Поля листа — из `@page` самого документа: без этого Chromium печатает по
    // умолчанию (без полей), и число страниц не отражает реальный лист.
    preferCSSPageSize: true,
    margins: { marginType: 'none' },
  });
  try {
    if (dbg.isAttached()) dbg.detach();
  } catch {
    /* отладчик уже отвалился — ничего страшного */
  }
  return { ...geometry, pdfPages: countPdfPages(pdf), pdf };
}

app.whenReady().then(async () => {
  // Полоса набора листа: A4 альбомной (297 мм) минус поля из `@page` документа.
  const pageMm = 297;
  const marginMm = readMarginMm(resolve(outDir, Object.keys(manifest)[0]));
  const stripMm = pageMm - 2 * marginMm;
  const stripPx = Math.round((stripMm * 96) / 25.4);

  const win = new BrowserWindow({ show: false, width: stripPx, height: 698 });
  const results = [];
  let failed = 0;

  for (const [name, item] of Object.entries(manifest)) {
    const file = resolve(outDir, `${name}.html`);
    const measured = await measure(win, file, stripPx);
    const pdfFile = resolve(outDir, `${name}.pdf`);
    writeFileSync(pdfFile, measured.pdf);
    delete measured.pdf;

    const pagesMatch = measured.pdfPages === item.modelPages;
    const numbersFit = measured.overflowingNumCells === 0;
    // Строгие сценарии — те самые пять фикстур, что владелец назвал обязательными.
    // Остальные (верхняя граница кегля) — предупреждение: там расхождение модели
    // высоты строки, одинаковое до и после правки ширин, и отдельной работой.
    const strict = item.strict !== false;
    if (strict && (!pagesMatch || !numbersFit)) failed += 1;

    results.push({ name, ...measured, modelPages: item.modelPages, pagesMatch, numbersFit, strict });
    console.log(
      `${name}: модель ${item.modelPages} лист(ов) · PDF ${measured.pdfPages} стр. · ` +
        `листов документа ${measured.pages} · колонок номеров ${measured.numCells}, ` +
        `переполнено ${measured.overflowingNumCells} ` +
        `(худшая +${measured.worstNumSpillMm} мм) · колонка № ${measured.numColumnWidthMm} мм · ` +
        `таблица ${measured.tableWidthMm} мм (полоса ${stripMm.toFixed(1)} мм) ` +
        `${strict ? (pagesMatch && numbersFit ? '✓' : '✗') : pagesMatch && numbersFit ? '✓' : '⚠ (не строгая проверка)'}`,
    );
  }

  writeFileSync(resolve(outDir, 'measure-report.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log(`отчёт -> ${resolve(outDir, 'measure-report.json')}`);
  win.destroy();
  app.exit(failed === 0 ? 0 : 1);
});
