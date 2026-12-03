// Разбор секции импортов wasm: какие функции движок требует от JS-обвязки.
// Нужен, чтобы понять, почему линковка падает: «Import #34 "a" "I"».
// Размеры секций в wasm — LEB128 (varint), не 4 байта.
import { readFileSync } from 'node:fs';

let buf;
let p;

function u32() {
  let result = 0;
  let shift = 0;
  let byte;
  do {
    byte = buf[p++];
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  return result >>> 0;
}

function name() {
  const len = u32();
  const s = buf.toString('utf8', p, p + len);
  p += len;
  return s;
}

function importsOf(file) {
  buf = readFileSync(file);
  p = 8;
  const out = [];
  while (p < buf.length) {
    const id = buf[p++];
    const size = u32();
    const end = p + size;
    if (id === 2) {
      const count = u32();
      for (let i = 0; i < count; i++) {
        const mod = name();
        const nm = name();
        const kind = buf[p++];
        if (kind === 0) u32();
        else if (kind === 1) {
          p++;
          const flags = buf[p++];
          p += flags & 1 ? 8 : 4;
        } else if (kind === 2) {
          const flags = u32();
          p += flags & 1 ? 8 : 4;
        } else if (kind === 3) p += 2;
        out.push({ mod, name: nm, kind });
      }
      return out;
    }
    p = end;
  }
  return out;
}

const files = process.argv.slice(2);
const sets = [];
for (const f of files) {
  const list = importsOf(f);
  sets.push({ f, list });
  const byMod = {};
  for (const i of list) {
    byMod[i.mod] ??= [];
    byMod[i.mod].push(i.name);
  }
  console.log('=== ' + f);
  console.log('всего импортов: ' + list.length);
  for (const [mod, names] of Object.entries(byMod)) {
    console.log('  модуль "' + mod + '" (' + names.length + '): ' + names.join(','));
  }
}
if (sets.length === 2) {
  const a = new Set(sets[0].list.map((i) => i.mod + '::' + i.name));
  const b = new Set(sets[1].list.map((i) => i.mod + '::' + i.name));
  console.log('\n--- разница импортов ---');
  console.log('только в ' + sets[0].f + ': ' + [...a].filter((x) => !b.has(x)).join(', '));
  console.log('только в ' + sets[1].f + ': ' + [...b].filter((x) => !a.has(x)).join(', '));
}
