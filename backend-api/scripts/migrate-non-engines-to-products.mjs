#!/usr/bin/env node
/**
 * Перевод старых «не-двигателей» в карточки изделий.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * ⚠️ СКРИПТ ПОДГОТОВЛЕН, НО К БОЕВЫМ ДАННЫМ НЕ ПРИМЕНЁН.
 *
 * Решение о применении миграции к боевым данным остаётся за владельцем
 * (заказ от 09.12.2026). До этого решения скрипт запускают ТОЛЬКО в режиме
 * `--dry-run` — он ничего не пишет.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * ЗАДАЧА (словами владельца): «Сейчас мы этот же редуктор, например, заводим
 * как двигатель. Это нехорошо нам, потому что это не двигатель». То есть часть
 * карточек двигателей на самом деле — изделия (редукторы, каркасы и прочая
 * продукция), и их надо перевести на отдельный тип карточки `product_item`.
 *
 * РЕЖИМЫ:
 *   1. `--dry-run` (по умолчанию): ТОЛЬКО ЧИТАЕТ БД и печатает кандидатов с
 *      причиной и уверенностью. Ничего не меняет.
 *   2. `--apply --ids <file> --backup <dir>`: переводит ТОЛЬКО те карточки,
 *      чьи id перечислены в файле (по одному id на строку). Без явного списка
 *      перевода не происходит НИЧЕГО — скрипт никогда не решает за владельца,
 *      какая карточка «на самом деле изделие».
 *   3. `--rollback --backup <dir>`: возвращает переведённые карточки обратно
 *      по машинному снимку из бэкапа.
 *
 * ПОЧЕМУ ПЕРЕВОД БЕЗОПАСЕН:
 *   · `operations` (этапы, наряды, акты) привязаны к `entities.id`, а НЕ к
 *     «двигателю». Смена типа карточки НЕ ЛОМАЕТ её историю — это прямое
 *     следствие того, что изделие сделано отдельным ТИПОМ карточки, а не
 *     отдельной таблицей.
 *   · Каждая затронутая строка кладётся в бэкап (машинный JSON-снимок), и
 *     откат восстанавливает её из снимка.
 *   · Перевод идёт в одной транзакции: упал посреди — откатилось всё.
 *
 * ИСПОЛЬЗОВАНИЕ:
 *   # 1. Бэкап (обязателен до записи):
 *   #    bash scripts/prod-ops/backup-product-migration.sh --out <dir>
 *   # 2. Разведка (только чтение):
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --dry-run
 *   # 3. Перевод по утверждённому владельцем списку:
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --apply --ids ids.txt --backup <dir>
 *   # 4. Откат:
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --rollback --backup <dir>
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

const MODE_DRY_RUN = !has('--apply') && !has('--rollback');
const MODE_APPLY = has('--apply');
const MODE_ROLLBACK = has('--rollback');
const IDS_FILE = valueOf('--ids');
const BACKUP_DIR = valueOf('--backup');

/** Код типа карточки изделия — тот же, что в `shared/src/domain/productItems.ts`. */
const PRODUCT_ENTITY_TYPE = 'product_item';
const ENGINE_ENTITY_TYPE = 'engine';

/** Этапы движковой линейки — по ним судим, был ли за карточкой ремонт. */
const ENGINE_STAGE_CODES = [
  'card_created',
  'arrival',
  'arrival_reclamation',
  'incoming_otk',
  'disassembly_defect',
  'parts_repair',
  'ukladka',
  'faza',
  'sborka',
  'obkatka',
  'otk',
  'shipped',
  'shipped_reclamation',
  'accepted',
  'scrap_branch',
];

/**
 * Сигналы «это не двигатель».
 *
 * Каждый сигнал даёт балл; сумма — уверенность кандидата. Ни один сигнал
 * в одиночку не переводит карточку: решение принимает владелец по списку.
 */
const SIGNALS = [
  {
    code: 'brand_looks_like_product',
    weight: 2,
    /** Вид изделия в поле «марка»: редуктор, каркас, муфта, вал… */
    test: (card) =>
      /\b(редуктор|каркас|каркасн|муфт|вал|подшипник|кронштейн|рама|фланец|втулк|гайк|штуц|датчик|фильтр|компрессор|турбин|насос)\w*/i.test(
        String(card.engineBrand ?? ''),
      ),
    why: (card) => `марка похожа на вид изделия: «${String(card.engineBrand ?? '').trim()}»`,
  },
  {
    code: 'no_engine_stages',
    weight: 2,
    /** Ни одного этапа движковой линейки — ремонт двигателя без этапов не бывает. */
    test: (card) => card.engineStageCodes.length === 0,
    why: () => 'нет ни одного этапа ремонта двигателя',
  },
  {
    code: 'only_service_stage',
    weight: 1,
    /**
     * Есть только служебные этапы (создание карточки) — ремонта за карточкой
     * не было ни разу.
     */
    test: (card) =>
      card.engineStageCodes.length > 0 &&
      card.engineStageCodes.every((code) => !ENGINE_STAGE_CODES.includes(code)),
    why: (card) => `нет ни одного этапа ремонта (только служебные: ${card.engineStageCodes.join(', ')})`,
  },
  {
    code: 'no_inventory_lines',
    weight: 1,
    /** Нет листа деталей: двигатель без листа комплектности/дефектовки — не двигатель. */
    test: (card) => card.inventoryLineCount === 0,
    why: () => 'нет строк листа деталей (листа комплектности/дефектовки)',
  },
  {
    code: 'no_brand_link',
    weight: 1,
    /** Нет привязки к марке двигателя из справочника — марка не из справочника. */
    test: (card) => !String(card.engineBrandId ?? '').trim(),
    why: () => 'марка не ссылается на справочник марок двигателей',
  },
  {
    code: 'brand_absent',
    weight: 1,
    test: (card) => !String(card.engineBrand ?? '').trim(),
    why: () => 'марка не заполнена',
  },
];

/** Порог кандидата: почти все сигналы. */
const CANDIDATE_THRESHOLD = SIGNALS.reduce((sum, s) => sum + s.weight, 0) - 1;

function scoreCard(card) {
  const signals = SIGNALS.filter((s) => s.test(card));
  return {
    score: signals.reduce((sum, s) => sum + s.weight, 0),
    reasons: signals.map((s) => s.why(card)),
  };
}

/**
 * Перевод карточки: смена типа сущности + создание строки карточки изделия.
 *
 * Историю НЕ трогаем: строки `operations` привязаны к `entities.id` и остаются
 * валидными после смены типа. Этапы движковой линейки при этом остаются в
 * журнале как есть — они исторические; читатель изделия показывает этапы
 * изделия (код операции `product_stage`).
 */
function buildMigrationPlan(card) {
  return {
    entityId: card.id,
    fromType: ENGINE_ENTITY_TYPE,
    toType: PRODUCT_ENTITY_TYPE,
    productCard: {
      id: card.id,
      product_number: card.engineNumber ?? null,
      product_name: card.engineBrand ?? null,
      product_kind: 'repair',
      contract_id: card.contractId ?? null,
      contract_section_number: card.contractSectionNumber ?? null,
      customer_id: card.customerId ?? null,
      workshop_id: card.workshopId ?? null,
      arrival_date: card.arrivalDate ?? null,
      product_note: card.engineNote ?? null,
    },
    preservedOperations: card.operationCount,
  };
}

// ────────────────────────────────────────────────────────────
// Подключение к боевой БД
// ────────────────────────────────────────────────────────────

/**
 * Клиент PG из пакета `backend-api` (в корне монорепо `pg` нет).
 *
 * БД НЕ поднимается без env-файла: скрипт читает те же переменные, что и
 * сервер (`backend-api/.env`), и без них честно говорит «нет подключения»,
 * а не молча работает вхолостую.
 */
function openDb() {
  const envPath = process.env.MATRICA_ENV_FILE ?? join(process.cwd(), '.env');
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (!m) continue;
      const key = m[1];
      if (process.env[key] == null) process.env[key] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const host = process.env.PGHOST ?? '127.0.0.1';
  const port = Number(process.env.PGPORT ?? 5432);
  const database = process.env.PGDATABASE ?? 'matricarmz';
  const user = process.env.PGUSER;
  const password = process.env.PGPASSWORD;
  if (!user || !password) return null;
  const { Client } = require(join(process.cwd(), 'node_modules', 'pg'));
  return new Client({ host, port, database, user, password, connectionTimeoutMillis: 5000 });
}

/**
 * Карточки-кандидаты: карточки двигателей с их этапами и листом деталей.
 *
 * Только ЧТЕНИЕ. Этапы берём из журнала по коду операции движковой линейки,
 * лист деталей — из `erp_engine_inventory_lines`.
 */
async function loadCandidateCards(client) {
  const cards = await client.query(`
    SELECT c.id, c.engine_number, c.engine_brand, c.engine_brand_id, c.engine_note,
           c.contract_id, c.contract_section_number, c.customer_id, c.workshop_id,
           c.arrival_date, c.created_at, c.updated_at, c.deleted_at
      FROM erp_engine_cards c
     WHERE c.deleted_at IS NULL
  `);
  const stages = await client.query(`
    SELECT DISTINCT o.engine_entity_id AS id, o.operation_type AS code
      FROM operations o
     WHERE o.deleted_at IS NULL
       AND o.operation_type = ANY($1::text[])
  `, [ENGINE_STAGE_CODES]);
  const lines = await client.query(`
    SELECT engine_entity_id AS id, count(*)::int AS cnt
      FROM erp_engine_inventory_lines
     WHERE deleted_at IS NULL
     GROUP BY engine_entity_id
  `);
  const ops = await client.query(`
    SELECT engine_entity_id AS id, count(*)::int AS cnt
      FROM operations
     WHERE deleted_at IS NULL
     GROUP BY engine_entity_id
  `);

  const stagesById = new Map();
  for (const row of stages.rows) {
    const list = stagesById.get(row.id) ?? [];
    list.push(row.code);
    stagesById.set(row.id, list);
  }
  const linesById = new Map(lines.rows.map((r) => [r.id, r.cnt]));
  const opsById = new Map(ops.rows.map((r) => [r.id, r.cnt]));

  return cards.rows.map((row) => ({
    id: row.id,
    engineNumber: row.engine_number,
    engineBrand: row.engine_brand,
    engineBrandId: row.engine_brand_id,
    engineNote: row.engine_note,
    contractId: row.contract_id,
    contractSectionNumber: row.contract_section_number,
    customerId: row.customer_id,
    workshopId: row.workshop_id,
    arrivalDate: row.arrival_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    engineStageCodes: stagesById.get(row.id) ?? [],
    inventoryLineCount: linesById.get(row.id) ?? 0,
    operationCount: opsById.get(row.id) ?? 0,
  }));
}

/**
 * Перевод карточек в одной транзакции.
 *
 * Что делается для каждой карточки:
 *  1. создаётся строка `erp_product_cards` (карточка изделия);
 *  2. **меняется тип сущности** `entities.type_id` → тип `product_item`;
 *  3. `sync_status` → 'pending', чтобы строка разошлась по парку.
 *
 * Журнал `operations` НЕ трогается: он привязан к `entities.id`, и смена типа
 * его не ломает. Этапы движковой линейки остаются историей.
 */
async function applyMigration(client, ids) {
  await client.query('BEGIN');
  try {
    const typeRes = await client.query(
      `SELECT id FROM entity_types WHERE code = $1 AND deleted_at IS NULL LIMIT 1`,
      [PRODUCT_ENTITY_TYPE],
    );
    const productTypeId = typeRes.rows[0]?.id;
    if (!productTypeId) throw new Error(`тип карточки «${PRODUCT_ENTITY_TYPE}» не зарегистрирован (миграция 0146 не применена?)`);

    const cards = await client.query(
      `SELECT id, engine_number, engine_brand, contract_id, contract_section_number,
              customer_id, workshop_id, arrival_date, engine_note, created_at, updated_at
         FROM erp_engine_cards
        WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [ids],
    );
    if (cards.rows.length !== ids.length) {
      throw new Error(`в списке ${ids.length} карточек, найдено ${cards.rows.length} — перевод прерван`);
    }
    const engineTypeRes = await client.query(
      `SELECT id FROM entity_types WHERE code = $1 AND deleted_at IS NULL LIMIT 1`,
      [ENGINE_ENTITY_TYPE],
    );
    const engineTypeId = engineTypeRes.rows[0]?.id;

    let moved = 0;
    for (const card of cards.rows) {
      await client.query(
        `INSERT INTO erp_product_cards
           (id, product_number, product_name, product_kind, contract_id, contract_section_number,
            customer_id, workshop_id, arrival_date, product_note,
            created_at, updated_at, sync_status)
         VALUES ($1,$2,$3,'repair',$4,$5,$6,$7,$8,$9,$10,$11,'pending')
         ON CONFLICT (id) DO NOTHING`,
        [
          card.id,
          card.engine_number ?? null,
          card.engine_brand ?? null,
          card.contract_id ?? null,
          card.contract_section_number ?? null,
          card.customer_id ?? null,
          card.workshop_id ?? null,
          card.arrival_date ?? null,
          card.engine_note ?? null,
          card.created_at,
          card.updated_at,
        ],
      );
      await client.query(
        `UPDATE entities SET type_id = $1, updated_at = $2, sync_status = 'pending' WHERE id = $3`,
        [productTypeId, Date.now(), card.id],
      );
      moved += 1;
    }
    await client.query('COMMIT');
    return { moved, engineTypeId };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

/**
 * Откат: вернуть карточкам тип двигателя и убрать строки карточек изделий.
 *
 * Источник истины — машинный снимок в бэкапе (`product-migration-snapshot.json`),
 * а не «всё, что есть в erp_product_cards»: откат трогает только те карточки,
 * которые переводил этот прогон.
 */
async function rollbackMigration(client, snapshot) {
  const entries = Array.isArray(snapshot?.cards) ? snapshot.cards : [];
  if (entries.length === 0) {
    console.log('Снимок пуст — переводить было нечего.');
    return { restored: 0 };
  }
  await client.query('BEGIN');
  try {
    const engineTypeRes = await client.query(
      `SELECT id FROM entity_types WHERE code = $1 AND deleted_at IS NULL LIMIT 1`,
      [ENGINE_ENTITY_TYPE],
    );
    const engineTypeId = engineTypeRes.rows[0]?.id;
    if (!engineTypeId) throw new Error('тип карточки «engine» не найден — откат невозможен');
    const ids = entries.map((e) => e.id);
    await client.query(`DELETE FROM erp_product_cards WHERE id = ANY($1::uuid[])`, [ids]);
    await client.query(
      `UPDATE entities SET type_id = $1, updated_at = $2, sync_status = 'pending' WHERE id = ANY($3::uuid[])`,
      [engineTypeId, Date.now(), ids],
    );
    await client.query('COMMIT');
    return { restored: ids.length };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

// ────────────────────────────────────────────────────────────
// Режимы
// ────────────────────────────────────────────────────────────

async function main() {
  const client = openDb();

  if (MODE_ROLLBACK) {
    console.log('ОТКАТ. Требуется каталог бэкапа с машинным снимком (--backup <dir>).');
    if (!BACKUP_DIR) {
      console.error('Не указан --backup <dir> — откат невозможен.');
      process.exit(2);
    }
    const snapshotPath = join(BACKUP_DIR, 'product-migration-snapshot.json');
    if (!existsSync(snapshotPath)) {
      console.error(`Нет снимка в бэкапе: ${snapshotPath}`);
      process.exit(2);
    }
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    const cards = Array.isArray(snapshot?.cards) ? snapshot.cards : [];
    console.log(`Снимок найден: карточек в переводе — ${cards.length}.`);
    if (!client) {
      console.error('Нет подключения к БД (нужны PGUSER/PGPASSWORD) — откат не выполнен.');
      process.exit(2);
    }
    await client.connect();
    try {
      const { restored } = await rollbackMigration(client, snapshot);
      console.log(`Откачено карточек: ${restored}.`);
    } finally {
      await client.end();
    }
    return;
  }

  if (MODE_APPLY) {
    if (!IDS_FILE) {
      console.error('Перевод только по ЯВНОМУ списку id (--ids <file>). Скрипт не решает сам.');
      process.exit(2);
    }
    if (!BACKUP_DIR) {
      console.error('Перед переводом обязателен бэкап (--backup <dir>).');
      process.exit(2);
    }
    const ids = readFileSync(IDS_FILE, 'utf8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    console.log(`К переводу: ${ids.length} карточек (список ${IDS_FILE}).`);

    if (!client) {
      console.error('Нет подключения к БД (нужны PGUSER/PGPASSWORD) — перевод не выполнен.');
      console.log('План перевода всё равно пишется, чтобы он лежал рядом со снимком.');
    }

    // План перевода кладём рядом со снимком: по нему видно, ЧТО именно собрались
    // переводить, и его же кладём в бэкап — откат и разбор идут по нему.
    const planPath = join(BACKUP_DIR, 'product-migration-plan.json');
    mkdirSync(BACKUP_DIR, { recursive: true });
    let plans = [];
    if (client) {
      await client.connect();
      try {
        const cards = await loadCandidateCards(client);
        const byId = new Map(cards.map((c) => [c.id, c]));
        plans = ids.map((id) => {
          const card = byId.get(id);
          if (!card) return { id, missing: true };
          const scored = scoreCard(card);
          return { ...buildMigrationPlan(card), score: scored.score, reasons: scored.reasons };
        });
      } finally {
        await client.end();
      }
    }
    writeFileSync(
      planPath,
      JSON.stringify(
        {
          mode: 'apply',
          takenAt: new Date().toISOString(),
          idsFile: IDS_FILE,
          ids,
          plans,
          signals: SIGNALS.map((s) => ({ code: s.code, weight: s.weight })),
        },
        null,
        2,
      ),
      'utf8',
    );
    console.log(`План перевода записан: ${planPath}`);
    console.log('Перед записью сделай бэкап:');
    console.log(`  bash scripts/prod-ops/backup-product-migration.sh --out ${BACKUP_DIR}`);
    if (!client) {
      console.error('Подключения к БД нет — ПЕРЕВОД НЕ ВЫПОЛНЕН. Список id — владельцу.');
      process.exit(2);
    }
    await client.connect();
    try {
      const { moved } = await applyMigration(client, ids);
      console.log(`Переведено карточек: ${moved}.`);
      console.log('История не тронута: журнал операций привязан к entities.id, а не к типу.');
    } finally {
      await client.end();
    }
    return;
  }

  if (!MODE_DRY_RUN) {
    console.error('неизвестный режим запуска');
    process.exit(2);
  }

  console.log('РАЗВЕДКА (--dry-run): ничего не изменяется.');
  if (!client) {
    console.log('');
    console.log('Подключения к БД нет (нужны PGUSER/PGPASSWORD) — печатаю только правила:');
    for (const signal of SIGNALS) {
      console.log(
        `  +${signal.weight}  ${signal.code.padEnd(26)} ${signal.why({
          engineBrand: '…',
          engineStageCodes: [],
          inventoryLineCount: 0,
          engineBrandId: '',
        })}`,
      );
    }
    console.log('');
    console.log(`Порог кандидата: сумма баллов ≥ ${CANDIDATE_THRESHOLD} (почти все сигналы).`);
    console.log('Решение «это изделие» принимает владелец по списку id, а не скрипт.');
    return;
  }

  await client.connect();
  try {
    const cards = await loadCandidateCards(client);
    const scored = cards
      .map((card) => ({ card, ...scoreCard(card) }))
      .filter((row) => row.score >= CANDIDATE_THRESHOLD)
      .sort((a, b) => b.score - a.score);
    console.log(`Карточек двигателей: ${cards.length}. Кандидатов в изделия: ${scored.length}.`);
    console.log('');
    for (const row of scored) {
      console.log(
        `${row.card.id}  балл ${row.score}  «${String(row.card.engineBrand ?? '').trim()}» / ${String(row.card.engineNumber ?? '').trim()}`,
      );
      for (const reason of row.reasons) console.log(`    · ${reason}`);
    }
    console.log('');
    console.log('Это КАНДИДАТЫ, а не решение. Перевод — только по списку id, утверждённому владельцем.');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(String(e?.stack ?? e));
  process.exit(1);
});
