import 'dotenv/config';

import { backfillMissingEngineBrandNomenclature } from '../services/warehouseService.js';
import { pool } from '../database/db.js';

// Зеркала марок двигателей в номенклатуре (нитка «карточка продукции», шаг Э3.1).
//
// Заказ владельца 17.12.2026: «в карточке двигателя выбирать не только марку
// двигателя но и другие типы номенклатуры» ⇒ марка должна быть позицией
// номенклатуры. Позиция марки — зеркало СУЩЕСТВУЮЩЕЙ карточки марки
// (`directory_engine_brands`), а не отдельная сущность: одна марка — одна
// позиция, дублей в номенклатуре владелец прямо запретил.
//
// Скрипт CREATE-only и идемпотентен (проверка — по обеим конвенциям: id зеркала
// равен id марки ИЛИ `directory_ref_id` равен id марки).
//
// Usage:
//   pnpm -F @matricarmz/backend-api warehouse:backfill-engine-brand-nomenclature            # dry-run (default)
//   pnpm -F @matricarmz/backend-api warehouse:backfill-engine-brand-nomenclature -- --apply # write
//
// ⚠️ `--apply` пишет ЖИВУЮ номенклатуру ⇒ на проде — только с явного
// подтверждения владельца.

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

async function main() {
  const apply = hasFlag('--apply');
  if (hasFlag('--help') || hasFlag('-h')) {
    console.log(
      [
        'Usage: tsx src/scripts/backfillEngineBrandNomenclature.ts [--apply]',
        '',
        '  --apply   Create the missing erp_nomenclature rows for engine brands',
        '            (signed upsert path). Without this flag the script only',
        '            lists what is missing (dry-run).',
      ].join('\n'),
    );
    await pool.end();
    return;
  }
  try {
    const res = await backfillMissingEngineBrandNomenclature({ apply });
    console.log(`Марок двигателей без позиции номенклатуры: ${res.orphans.length}`);
    for (const o of res.orphans) {
      console.log(`  - ${o.id} "${o.name}"`);
    }
    if (res.withDeletedMirror.length > 0) {
      console.log('');
      console.log(`Марок со СНЯТОЙ позицией (воскрешать бэкофилл не будет): ${res.withDeletedMirror.length}`);
      for (const o of res.withDeletedMirror) {
        console.log(`  - ${o.id} "${o.name}"`);
      }
    }
    if (res.withForeignPosition.length > 0) {
      console.log('');
      console.log(`Марок, чей id занят посторонней позицией номенклатуры: ${res.withForeignPosition.length}`);
      for (const o of res.withForeignPosition) {
        console.log(`  - ${o.id} "${o.name}" (источник позиции: ${o.kind})`);
      }
    }
    if (!apply) {
      console.log('');
      console.log('Dry-run. Re-run with --apply to create the nomenclature rows.');
      return;
    }
    console.log('');
    console.log(
      `Applied: created ${res.created.length} nomenclature row(s)${res.created.length ? `: ${res.created.join(', ')}` : ''}`,
    );
    if (res.failed.length > 0) {
      console.log(`Failed: ${res.failed.length}`);
      for (const f of res.failed) console.log(`  - ${f.id}: ${f.error}`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(2);
});
