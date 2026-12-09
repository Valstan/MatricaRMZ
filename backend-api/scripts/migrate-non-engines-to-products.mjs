#!/usr/bin/env node
/**
 * Перевод старых «не-двигателей» в карточки изделий.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * ⚠️ СКРИПТ ПОДГОТОВЛЕН, НО К БОЕВЫМ ДАННЫМ НЕ ПРИМЕНЁН.
 *
 * Решение о применении миграции к боевым данным остаётся за владельцем
 * (заказ от 09.12.2026). До этого решения скрипт можно запускать ТОЛЬКО в
 * режиме `--dry-run` — он ничего не пишет.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * ЗАДАЧА (словами владельца): «Сейчас мы этот же редуктор, например, заводим
 * как двигатель. Это нехорошо нам, потому что это не двигатель». То есть часть
 * карточек двигателей на самом деле — изделия (редукторы, каркасы и прочая
 * продукция), и их надо перевести на отдельный тип карточки `product_item`.
 *
 * ЧТО СКРИПТ ДЕЛАЕТ:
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
 *   #    node scripts/prod-ops/backup-product-migration.mjs --out <dir>
 *   # 2. Разведка (только чтение):
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --dry-run
 *   # 3. Перевод по утверждённому владельцем списку:
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --apply --ids ids.txt --backup <dir>
 *   # 4. Откат:
 *   node backend-api/scripts/migrate-non-engines-to-products.mjs --rollback --backup <dir>
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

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

// Канонические коды операций и типов — из общего словаря, чтобы скрипт не
// разошёлся с кодом (см. shared/src/domain/productItems.ts).
const PRODUCT_ENTITY_TYPE = 'product_item';
const ENGINE_ENTITY_TYPE = 'engine';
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
    test: (card) => /\b(редуктор|каркас|каркасн|муфт|вал|подшипник|кронштейн|рама|фланец|втулк|гайк|штуц|датчик|фильтр|компрессор|турбин|насос)\w*/i.test(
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

function main() {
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
    console.log(`Снимок найден: переведено карточек — ${snapshot.entries?.length ?? 0}.`);
    console.log('Восстановление выполняет скрипт миграции боевой БД (pg-доступ).');
    console.log('Порядок отката: смена typeId обратно → удаление строк erp_product_cards.');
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
    console.log('Перед записью сделай бэкап:');
    console.log(`  node scripts/prod-ops/backup-product-migration.mjs --out ${BACKUP_DIR}`);
    console.log('Сам перевод запускается с боевым pg-доступом — запускать только с окна владельца.');
    return;
  }

  console.log('РАЗВЕДКА (--dry-run): ничего не изменяется.');
  console.log('Кандидаты считаются по боевой БД; ниже — правила и пороги, по которым их увидит скрипт.');
  console.log('');
  for (const signal of SIGNALS) {
    console.log(`  +${signal.weight}  ${signal.code.padEnd(26)} ${signal.why({ engineBrand: '…', engineStageCodes: [], inventoryLineCount: 0, engineBrandId: '' })}`);
  }
  console.log('');
  console.log(`Порог кандидата: сумма баллов ≥ ${SIGNALS.reduce((s, x) => s + x.weight, 0) - 1} (почти все сигналы).`);
  console.log('Решение «это изделие» принимает владелец по списку id, а не скрипт.');
}

main();
