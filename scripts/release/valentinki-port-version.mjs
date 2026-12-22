#!/usr/bin/env node
/**
 * Сторож новых версий «Компика» для нативного порта «Валентинок» (фаза Ф4 плана
 * `docs/plans/valentinki-native-port-2026-12.md`).
 *
 * ЗАЧЕМ. Нативный порт сделан против поведения опубликованной версии «Компика». Вышел новый
 * релиз соседа — порт может отстать (новый рисунок ленты, новый ключ настроек, новый формат
 * спеки). Сторож это замечает и заводит ОДИН пункт в `docs/PENDING_FOLLOWUPS.md` + файл
 * пункта в `docs/pending/`.
 *
 * ПОЧЕМУ НЕ В КЛИЕНТЕ. Клиентский таймер и второй канал уведомлений не заводим (решение
 * совета 17.12.2026): сторож живёт в плановой автоматике, а решение по версии — за владельцем.
 *
 * ИДЕМПОТЕНТНОСТЬ. Прогон на одну и ту же версию ничего не меняет: строка заводится РОВНО ОДИН
 * РАЗ. Это и есть критерий фазы.
 *
 * РЕЖИМЫ.
 *   `--check` (по умолчанию) — только сказать, что нашлось; файлы не трогает.
 *   `--open` — завести пункт (правка `docs/PENDING_FOLLOWUPS.md` + файл пункта).
 *   `--version <v>` — подставить версию вместо сетевой (для прогона на подставной версии).
 *
 * СЕТЬ. Сторож **никогда** не роняет конвейер: нет сети — тихое сообщение и нулевой код.
 * Сторож, который краснеет по сети, — это не сторож, а новая причина поломки релизов.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const PORT_FILE = join(HERE, 'valentinki-port.json');
const INDEX_PATH = join(REPO, 'docs', 'PENDING_FOLLOWUPS.md');
const PENDING_DIR = join(REPO, 'docs', 'pending');
/** Раздел индекса, где живут крупные нити и решения владельца. */
const INDEX_HEADING = '## 🟢 Крупные фичи / решения владельца';

/**
 * Версия из манифеста релизов «Компика» ('' — манифест не прочитан или без версии).
 *
 * Мусор вместо версии — это '' , а не выдуманная версия: выдуманная сравнилась бы с портом
 * и молчала бы.
 */
export function parsePublishedVersion(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.version !== 'string') return '';
    return parsed.version.trim();
  } catch {
    return '';
  }
}

/**
 * Сравнить две версии по числам, а не по строкам.
 *
 * `'1.9.0' > '1.22.0'` по строке — истина (девятка > двойка по первому символу), а по сути
 * версия старее. Сравнение числовое: 1.9.0 < 1.22.0.
 */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pb = String(b).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** Новее ли опубликованная версия той, на которую сделан порт. */
export function isNewerVersion(published, ported) {
  if (!published) return false;
  return compareVersions(published, ported) > 0;
}

/**
 * Имя файла пункта: только латиница, цифры и дефисы.
 *
 * Форму индекса (`docsMemoryLayout.guard.test.ts`) разбирает регуляркой `[a-z0-9-]+` — с точкой
 * в имени файл пункта не считался бы пунктом, и ссылка из индекса осталась бы битой.
 */
export function pendingSlug(version) {
  return `valentinki-complek-${String(version).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
}

/**
 * Заголовок пункта — **один на индекс и файл**.
 *
 * Сторож раскладки (`docsMemoryLayout.guard.test.ts`) требует, чтобы заголовок файла пункта
 * дословно совпадал с текстом ссылки в индексе. Два разных текста ⇒ красный гейт.
 */
export function pendingTitle({ version, date }) {
  return `🔴 «Компик» ${version}: новая версия — сверка нативного порта «Валентинок» 🗓 since:${date}`;
}

/** Строка пункта в индексе (короткая: индекс упирается в потолок 100 КБ). */
export function followupLine({ version, date }) {
  return `- [${pendingTitle({ version, date })}](pending/${pendingSlug(version)}.md)`;
}

/**
 * Вписать строку пункта в индекс — **ровно один раз**.
 *
 * Идемпотентность: если ссылка на файл пункта уже есть в индексе, текст не трогаем вовсе.
 * Второй прогон на ту же версию ничего не меняет.
 */
export function applyFollowup(indexText, { version, date }) {
  const marker = `pending/${pendingSlug(version)}.md`;
  if (indexText.includes(marker)) return { text: indexText, changed: false };
  const at = indexText.indexOf(INDEX_HEADING);
  if (at < 0) return { text: indexText, changed: false };
  const eol = indexText.includes('\r\n') ? '\r\n' : '\n';
  const lines = indexText.split(/\r?\n/);
  const headingLine = lines.findIndex((line) => line.trim() === INDEX_HEADING);
  if (headingLine < 0) return { text: indexText, changed: false };
  let insertAt = headingLine + 1;
  for (let i = headingLine + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('- [')) {
      insertAt = i;
      break;
    }
  }
  const line = followupLine({ version, date });
  const next = [...lines.slice(0, insertAt), line, ...lines.slice(insertAt)];
  return { text: next.join(eol), changed: true };
}

/** Файл пункта: что нашлось и что решать (решение — за владельцем). */
export function pendingFileText({ version, date, portedVersion }) {
  const title = pendingTitle({ version, date });
  return [
    `# ${title}`,
    '',
    `Сторож новых версий «Компика» (фаза Ф4 плана \`docs/plans/valentinki-native-port-2026-12.md\`) нашёл опубликованную версию **${version}** — она новее той, на которую сделан нативный порт (**${portedVersion}**).`,
    '',
    '**За владельцем:**',
    '',
    '1. Посмотреть, что изменилось в «Компике» (репозиторий соседа — только чтение).',
    '2. Сверить с нативным портом: новые рисунки ленты, новые ключи настроек, новый формат спеки.',
    '3. Решить: портировать новое или сознательно оставить порт на прежней версии (тогда версия в `scripts/release/valentinki-port.json` обновляется на новую).',
    '',
    'Манифест релизов: `https://raw.githubusercontent.com/Valstan/kompik-releases/main/latest.json`.',
    '',
  ].join('\n');
}

/** Потолок индекса открытых пунктов — тот же, что у сторожа раскладки (`100 * 1024`). */
export const PENDING_INDEX_LIMIT_BYTES = 100 * 1024;

/**
 * Размер индекса в байтах — так же, как его мерит сторож раскладки: переводы строк
 * нормализуются (на Windows файл в CRLF, а в git он поедет в LF).
 */
export function indexContentBytes(text) {
  return Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8').length;
}

/** Разобрать аргументы командной строки. */
export function parseArgs(argv) {
  const args = { mode: 'check', version: '', date: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--open') args.mode = 'open';
    else if (arg === '--check') args.mode = 'check';
    else if (arg === '--version') args.version = String(argv[i + 1] ?? '').trim();
    else if (arg === '--date') args.date = String(argv[i + 1] ?? '').trim();
  }
  return args;
}

/** Прочитать манифест релизов «Компика» ('' — сети нет или ответ негодный). */
export async function fetchPublishedVersion(manifestUrl) {
  try {
    const res = await fetch(manifestUrl, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return '';
    return parsePublishedVersion(await res.text());
  } catch {
    return '';
  }
}

/** Главный сценарий: 0 — всегда (сторож не роняет конвейер). */
export async function main(argv) {
  const args = parseArgs(argv);
  let port = { portedVersion: '', manifestUrl: '' };
  try {
    port = JSON.parse(readFileSync(PORT_FILE, 'utf8'));
  } catch {
    console.log('Файл версии порта не прочитан — сторож молчит.');
    return 0;
  }
  const published = args.version || (await fetchPublishedVersion(port.manifestUrl));
  if (!published) {
    console.log('Версию «Компика» узнать не удалось (нет сети или манифест негодный) — сторож молчит.');
    return 0;
  }
  if (!isNewerVersion(published, port.portedVersion)) {
    console.log(`Новой версии нет: опубликована ${published}, порт сделан против ${port.portedVersion}.`);
    return 0;
  }
  const date = args.date || new Date().toISOString().slice(0, 10);
  const slug = pendingSlug(published);
  const filePath = join(PENDING_DIR, `${slug}.md`);
  const indexText = readFileSync(INDEX_PATH, 'utf8');
  const { text, changed } = applyFollowup(indexText, { version: published, date });
  const fileExists = existsSync(filePath);
  if (!changed && fileExists) {
    console.log(`Пункт по версии ${published} уже заведён — ничего не меняем.`);
    return 0;
  }
  if (args.mode !== 'open') {
    console.log(`Новая версия «Компика»: ${published} (порт сделан против ${port.portedVersion}).`);
    console.log(`Завести пункт: ${filePath} + строка в docs/PENDING_FOLLOWUPS.md (режим --open).`);
    return 0;
  }
  // Потолок индекса: переполнить его нельзя — упал бы сторож раскладки. Лучше не завести
  // пункт и сказать владельцу, чем завести и уронить гейт.
  const sizeAfter = indexContentBytes(text);
  if (sizeAfter > PENDING_INDEX_LIMIT_BYTES) {
    console.log(
      `Индекс открытых пунктов не вместит строку: ${sizeAfter} байт при потолке ${PENDING_INDEX_LIMIT_BYTES}. Пункт не заведён — сократите формулировки в docs/PENDING_FOLLOWUPS.md и повторите.`,
    );
    return 0;
  }
  // Файл пункта — СНАЧАЛА, индекс — потом. Если оборвётся между двумя записями, останется
  // лишний файл (его найдёт сторож раскладки), а не ссылка без файла: битая ссылка в индексе
  // уводит читателя в никуда. Откат: не смогли записать индекс — убираем и файл.
  mkdirSync(PENDING_DIR, { recursive: true });
  if (!fileExists) {
    writeFileSync(filePath, pendingFileText({ version: published, date, portedVersion: port.portedVersion }), 'utf8');
  }
  try {
    writeFileSync(INDEX_PATH, text, 'utf8');
  } catch (e) {
    if (!fileExists) {
      try {
        rmSync(filePath, { force: true });
      } catch {
        // Файл остался — его увидит сторож раскладки; молчание здесь честнее правки наугад.
      }
    }
    throw e;
  }
  console.log(`Пункт по версии ${published} заведён: ${filePath}.`);
  return 0;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.log(`Сторож «Компика» не отработал: ${String(e)}`);
      process.exitCode = 0;
    },
  );
}
