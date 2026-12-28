/**
 * Перевод ключа секции контракта на стабильный `primary`.
 *
 * Исторически ключом основной секции служил САМ номер договора — редактируемое поле
 * карточки. Правка номера молча отвязывала слоты с платежами (`contract_payments.slots[].sectionKey`)
 * и привязки двигателей (EAV `contract_section_number`): сохранённые строки оставались
 * прежними, а секция уже называлась иначе. Клиент с этой ветки канонизирует ключ на
 * чтении и пишет `primary`, так что данные чинятся сами по мере сохранений; скрипт
 * приводит к канону разом всё, что лежит в базе.
 *
 * Ключи ДС («ДС {seq}») уже стабильны и не трогаются.
 *
 * ⚠️ Запускать ТОЛЬКО после того, как парк клиентов обновится: версия без канонизации
 * читает `primary` как незнакомую секцию и покажет двигатель «без привязки».
 *
 * ⚠️ Запускать ПОСЛЕ `contracts:backfill-section-tokens` (перенос раздела ДС к канону).
 * Голые номера («3») — это номер ДС без слова «ДС», и по решению владельца 13.11.2026 они
 * должны стать «ДС 3»; общий разбор ниже различает их с мусором импорта, поэтому порядок
 * больше не важен — но перенос всё равно идёт первым: он и есть источник истины о том,
 * что считать «ДС», а что «основным договором».
 *
 * Записи идут штатным путём: слоты — `writeSyncChanges` (журнал + seq), привязки
 * двигателей — `patchEngineCardStrict`; поэтому доезжают клиентам инкрементальным
 * sync — прямой UPDATE этого не делает (GOTCHAS M6/M8). С шага 5 (D-281) EAV-атрибут
 * `contract_payments` закрыт: слоты читаются и пишутся только в строгих таблицах.
 *
 * Dry-run по умолчанию. Флаги:
 *   --apply              — выполнить запись
 *   --actor=<username>   — актор change_log (по умолчанию: первый superadmin)
 *
 *   pnpm -F @matricarmz/backend-api contracts:canonicalize-section-keys
 *   pnpm -F @matricarmz/backend-api contracts:canonicalize-section-keys --apply
 */
import 'dotenv/config';

import {
  canonicalContractSectionKey,
  planContractSectionToken,
  PRIMARY_CONTRACT_SECTION_KEY,
  SyncTableName,
} from '@matricarmz/shared';

import { pool } from '../database/db.js';
import { patchEngineCardStrict } from '../services/engineStrictService.js';
import { writeSyncChanges } from '../services/sync/syncWriteService.js';

const APPLY = process.argv.includes('--apply');
const actorArg = process.argv.find((a) => a.startsWith('--actor='));
const ACTOR_OVERRIDE = actorArg ? actorArg.split('=')[1] : null;

type Actor = { id: string; username: string; role: 'admin' | 'superadmin' };

function log(...args: unknown[]) {
  console.log(...args);
}

async function resolveActor(): Promise<Actor> {
  const r = await pool.query(
    `select e.id::text as id, trim(both '"' from lg.value_json) as username
       from entities e
       join attribute_defs sd on sd.code='system_role' and sd.deleted_at is null
       join attribute_values sr on sr.entity_id=e.id and sr.attribute_def_id=sd.id and sr.deleted_at is null
            and trim(both '"' from sr.value_json)='superadmin'
       join attribute_defs ld on ld.code='login' and ld.deleted_at is null
       left join attribute_values lg on lg.entity_id=e.id and lg.attribute_def_id=ld.id and lg.deleted_at is null
      where e.deleted_at is null
      order by username`,
  );
  if (r.rows.length === 0) throw new Error('no superadmin employee found — pass --actor=<username>');
  const pick = ACTOR_OVERRIDE
    ? r.rows.find((x: { username: string }) => String(x.username) === ACTOR_OVERRIDE)
    : r.rows[0];
  if (!pick) throw new Error(`--actor=${ACTOR_OVERRIDE} is not a superadmin`);
  return { id: String(pick.id), username: String(pick.username), role: 'superadmin' };
}

type SlotRow = {
  id: string;
  contract_id: string;
  section_key: string;
  engine_brand_id: string | null;
  engine_id: string | null;
  contract_price_kop: string | number | null;
  created_at: string | number;
  updated_at: string | number;
};

/** Слоты контрактов: ключи, не равные канону, переписываем в строгой строке слота. */
async function migrateContractPayments(actor: Actor): Promise<{ contracts: number; slots: number }> {
  const r = await pool.query<SlotRow>(
    `select id::text as id, contract_id::text as contract_id, section_key,
            engine_brand_id::text as engine_brand_id, engine_id::text as engine_id,
            contract_price_kop, created_at, updated_at
       from erp_contract_payment_slots
      where deleted_at is null`,
  );
  let slots = 0;
  const touchedContracts = new Set<string>();
  for (const row of r.rows) {
    const raw = String(row.section_key ?? '');
    const canonical = canonicalContractSectionKey(raw);
    if (!canonical || canonical === raw) continue;
    touchedContracts.add(row.contract_id);
    slots += 1;
    log(`  ${row.contract_id}: слот ${row.id} «${raw}» → «${canonical}»`);
    if (APPLY) {
      await writeSyncChanges([
        {
          type: 'upsert',
          table: SyncTableName.ErpContractPaymentSlots,
          row_id: row.id,
          row: {
            id: row.id,
            contract_id: row.contract_id,
            section_key: canonical,
            engine_brand_id: row.engine_brand_id,
            engine_id: row.engine_id,
            contract_price_kop: row.contract_price_kop == null ? null : Number(row.contract_price_kop),
            created_at: Number(row.created_at),
            updated_at: Date.now(),
            deleted_at: null,
            sync_status: 'synced',
          },
        },
      ], actor);
    }
  }
  return { contracts: touchedContracts.size, slots };
}

/** Привязки двигателей: значение строгой карточки заменяем на канон. */
async function migrateEngineBindings(actor: Actor): Promise<{ engines: number }> {
  const r = await pool.query<{ entity_id: string; value: string | null }>(
    `select id::text as entity_id, contract_section_number as value
       from erp_engine_cards
      where deleted_at is null and contract_section_number is not null
        and contract_section_number <> ''`,
  );
  let engines = 0;
  for (const row of r.rows) {
    const raw = String(row.value ?? '');
    // Разбор — общий с переносом раздела (`planContractSectionToken`): голое число «3» —
    // это номер ДС, а не основной договор. Простой `canonicalContractSectionKey` свернул бы
    // его в «primary» и сдвинул бы двигатель с его ДС.
    const plan = planContractSectionToken(raw);
    if (!plan.next || plan.next === plan.current) continue;
    engines += 1;
    log(`  ${row.entity_id}: «${raw}» → «${plan.next}»`);
    if (APPLY) {
      const written = await patchEngineCardStrict(row.entity_id, { contract_section_number: plan.next }, actor);
      if (!written.ok) log(`  !! ${row.entity_id}: ${written.error}`);
    }
  }
  return { engines };
}

async function main() {
  const actor = await resolveActor();
  log(`Режим: ${APPLY ? 'APPLY (запись)' : 'DRY-RUN (только отчёт)'}; актор: ${actor.username}`);
  log(`Канон основной секции: «${PRIMARY_CONTRACT_SECTION_KEY}»; ключи ДС не трогаем.`);

  log('\nСлоты контрактов (erp_contract_payment_slots):');
  const payments = await migrateContractPayments(actor);
  log(`  итого: контрактов ${payments.contracts}, слотов ${payments.slots}`);

  log('\nПривязки двигателей (contract_section_number):');
  const bindings = await migrateEngineBindings(actor);
  log(`  итого: двигателей ${bindings.engines}`);

  if (!APPLY && (payments.slots > 0 || bindings.engines > 0)) {
    log('\nЗапись не выполнялась. Повторить с --apply (идемпотентно: повторный запуск даст 0/0).');
  }
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
