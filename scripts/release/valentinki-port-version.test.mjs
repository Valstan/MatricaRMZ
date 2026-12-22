// Сторож новых версий «Компика» для нативного порта «Валентинок» (фаза Ф4 плана
// `docs/plans/valentinki-native-port-2026-12.md`).
//
// Критерий фазы: **прогон на подставной версии — строка заводится ровно один раз**.
// Проверяется здесь чистыми функциями (без сети и без записи в репозиторий).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyFollowup,
  compareVersions,
  followupLine,
  indexContentBytes,
  isNewerVersion,
  parseArgs,
  parsePublishedVersion,
  pendingFileText,
  pendingSlug,
  pendingTitle,
  PENDING_INDEX_LIMIT_BYTES,
} from './valentinki-port-version.mjs';

const INDEX = [
  '# Открытые пункты',
  '',
  '## 🟢 Крупные фичи / решения владельца',
  '',
  '- [🟢 «Валентинки»: нативный порт](pending/valentinki-native-port-2026-12-17.md)',
  '',
  '## Прочее',
  '',
].join('\n');

test('манифест: версия есть — версия возвращается; мусор — пусто, а не выдумка', () => {
  assert.equal(parsePublishedVersion('{"version":"1.23.0","url":"https://x"}'), '1.23.0');
  assert.equal(parsePublishedVersion('{"version":""}'), '');
  assert.equal(parsePublishedVersion('не json'), '');
  assert.equal(parsePublishedVersion('{}'), '');
});

test('сравнение версий — по числам, а не по строкам', () => {
  // По строке «1.9.0» > «1.22.0» (девятка > двойка по первому символу) — а по сути нет.
  assert.equal(compareVersions('1.9.0', '1.22.0'), -1);
  assert.equal(compareVersions('1.22.0', '1.22.0'), 0);
  assert.equal(compareVersions('1.23.0', '1.22.0'), 1);
  assert.equal(compareVersions('1.22.1', '1.22.0'), 1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
});

test('новая версия — только строго новее порта', () => {
  assert.equal(isNewerVersion('1.23.0', '1.22.0'), true);
  assert.equal(isNewerVersion('1.22.0', '1.22.0'), false);
  assert.equal(isNewerVersion('1.21.0', '1.22.0'), false);
  assert.equal(isNewerVersion('', '1.22.0'), false);
});

test('имя файла пункта — форма индекса: латиница, цифры, дефисы (без точек)', () => {
  // Форму индекса разбирает регуляркой `[a-z0-9-]+` — с точкой файл не считался бы пунктом.
  assert.equal(pendingSlug('1.23.0'), 'valentinki-complek-1-23-0');
  assert.match(pendingSlug('1.23.0'), /^[a-z0-9-]+$/);
});

test('строка пункта — с датой и ссылкой на файл пункта', () => {
  const line = followupLine({ version: '1.23.0', date: '2026-12-21' });
  assert.match(line, /^- \[.+\]\(pending\/valentinki-complek-1-23-0\.md\)$/);
  assert.match(line, /since:2026-12-21/);
});

test('критерий фазы: строка заводится РОВНО ОДИН РАЗ', () => {
  const first = applyFollowup(INDEX, { version: '1.23.0', date: '2026-12-21' });
  assert.equal(first.changed, true);
  const occurrences = first.text.split('pending/valentinki-complek-1-23-0.md').length - 1;
  assert.equal(occurrences, 1);

  // Второй прогон на ту же версию — ничего не меняет.
  const second = applyFollowup(first.text, { version: '1.23.0', date: '2026-12-22' });
  assert.equal(second.changed, false);
  assert.equal(second.text, first.text);
  assert.equal(second.text.split('pending/valentinki-complek-1-23-0.md').length - 1, 1);
});

test('другая версия — это другой пункт (старый остаётся)', () => {
  const first = applyFollowup(INDEX, { version: '1.23.0', date: '2026-12-21' });
  const second = applyFollowup(first.text, { version: '1.24.0', date: '2026-12-22' });
  assert.equal(second.changed, true);
  assert.match(second.text, /pending\/valentinki-complek-1-23-0\.md/);
  assert.match(second.text, /pending\/valentinki-complek-1-24-0\.md/);
});

test('индекс без нужного раздела — индекс не трогаем (лучше молча, чем портить)', () => {
  const res = applyFollowup('# Открытые пункты\n\n- [чего-то](pending/x.md)\n', {
    version: '1.23.0',
    date: '2026-12-21',
  });
  assert.equal(res.changed, false);
  assert.equal(res.text, '# Открытые пункты\n\n- [чего-то](pending/x.md)\n');
});

test('тело файла пункта говорит, что решать (за владельцем)', () => {
  const text = pendingFileText({ version: '1.23.0', date: '2026-12-21', portedVersion: '1.22.0' });
  assert.match(text, /1\.23\.0/);
  assert.match(text, /1\.22\.0/);
  assert.match(text, /За владельцем/);
  assert.match(text, /valentinki-port\.json/);
});

test('заголовок файла пункта дословно совпадает с текстом ссылки — сторож раскладки иначе красный', () => {
  const args = { version: '1.23.0', date: '2026-12-21' };
  const line = followupLine(args);
  const title = line.slice(line.indexOf('[') + 1, line.lastIndexOf(']'));
  const h1 = pendingFileText({ ...args, portedVersion: '1.22.0' }).split('\n')[0];
  assert.equal(h1, `# ${title}`);
  assert.equal(title, pendingTitle(args));
});

test('потолок индекса считается по содержимому (CRLF нормализуется)', () => {
  const crlf = INDEX.replace(/\n/g, '\r\n');
  assert.equal(indexContentBytes(crlf), indexContentBytes(INDEX));
  assert.ok(PENDING_INDEX_LIMIT_BYTES > 0);
});

test('аргументы: режим по умолчанию — только проверить, --open — завести', () => {
  assert.equal(parseArgs([]).mode, 'check');
  assert.equal(parseArgs(['--open']).mode, 'open');
  assert.equal(parseArgs(['--version', '1.23.0']).version, '1.23.0');
  assert.equal(parseArgs(['--date', '2026-12-21']).date, '2026-12-21');
});
