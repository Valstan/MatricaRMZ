// Подготовка статических ассетов стенда: копии нужных wasm и пред-бандла
// jeep-sqlite берутся из node_modules — в репозитории лежат только исходники.
//
//   node prepare-assets.mjs
//
// Почему копия, а не импорт: jeep-sqlite 2.8.0 приезжает **пред-бандлом**
// (`dist/esm/jeep-sqlite.entry.js`) и его нельзя пропускать через бандлер —
// ломается линковка wasm. Поэтому файл кладётся рядом как статика и
// подключается нативным ES-модулем (`<script type="module">` в index.html).
//
// Версия wasm обязана совпадать с версией sql.js **внутри** бандла:
// jeep-sqlite 2.8.0 несёт sql.js ≤ 1.12 (у wasm 34 импорта), а у sql.js 1.13+
// их 38 ⇒ линковка падает с «Import #34 "a" "I"». Поэтому берём wasm из
// `sqljs-legacy` (1.12.0), а не из `sql.js` (1.14.1).
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = (...parts) => resolve(here, 'node_modules', ...parts);
const to = (...parts) => resolve(here, ...parts);

const assets = to('public', 'assets');
mkdirSync(assets, { recursive: true });

// wasm для sqlite-wasm (кандидат «настоящий файл в OPFS»).
copyFileSync(from('@sqlite.org', 'sqlite-wasm', 'dist', 'sqlite3.wasm'), resolve(assets, 'sqlite3.wasm'));

// wasm для jeep-sqlite — версия sql.js, что внутри его пред-бандла.
copyFileSync(from('sqljs-legacy', 'dist', 'sql-wasm.wasm'), resolve(assets, 'sql-wasm.wasm'));

// пред-бандл jeep-sqlite: подключается нативным ES-модулем из index.html.
const jeepDst = resolve(assets, 'jeep');
mkdirSync(jeepDst, { recursive: true });
cpSync(from('jeep-sqlite', 'dist', 'esm'), jeepDst, { recursive: true });

console.log('ассеты стенда готовы:', assets);
