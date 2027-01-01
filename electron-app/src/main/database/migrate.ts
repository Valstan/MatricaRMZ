import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type Database from 'better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

// ⚠️ Android-клиент держит async-порт этого файла (android-app/src/db/migrate.ts);
// правки в ensureClientSchemaParity/purge зеркаль туда (парити ловит тест android-app
// только по итоговой схеме свежей БД).
export function migrateSqlite(
  db: BetterSQLite3Database,
  sqlite: Database.Database,
  migrationsFolder: string,
) {
  // drizzle migrator ожидает исходный sqlite handle
  migrate(db, { migrationsFolder });
  ensureClientSchemaParity(sqlite);
  purgeLeakedCredentialAttributes(sqlite);
  // VACUUM не запускаем автоматически — это дорого. Только при обслуживании.
  sqlite.pragma('optimize');
}

// security-hardening-2026-06 H1-B*: purge employee `password_hash` rows that
// leaked into the client SQLite before the server stopped syncing them (H1-B1a).
// `password_hash` is an employee EAV attribute that used to be pulled to every
// client; authentication is server-side only (no client reads the hash), so any
// local copy is pure exposure. Idempotent and run on every startup (self-healing)
// in the unconditional, pre-sync, pre-auth path so existing installs are cleaned
// without a re-sync.
export function purgeLeakedCredentialAttributes(sqlite: Database.Database) {
  const hasTable = (name: string): boolean =>
    !!sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
  if (!hasTable('attribute_values') || !hasTable('attribute_defs')) return;
  sqlite.exec(
    `DELETE FROM attribute_values WHERE attribute_def_id IN (SELECT id FROM attribute_defs WHERE code = 'password_hash');`,
  );
}

// Несколько объектов схемы (см. schema.ts) попали в клиент только через
// version-chained мигратор `clientSchemaMigrations.ts`, но НЕ были продублированы
// в безусловный drizzle-путь (`drizzle/*.sql`). Свежая установка базлайнит
// ClientSchemaVersion сразу до текущей версии и пропускает эту цепочку, поэтому
// колонки/таблица на холодной БД отсутствуют, и cold full-sync падает
// (`table erp_nomenclature has no column named directory_kind`). align добавил бы
// их, но ловит 401 до логина. Чиним в безусловном, до-sync, до-auth шаге миграции.
//
// Почему не drizzle-миграция: drizzle гоняет сырой SQL одной транзакцией, а
// `ALTER TABLE ADD COLUMN` в SQLite не имеет `IF NOT EXISTS`. На долгоживущих
// клиентах эти колонки уже добавлены вне drizzle (alignSchemaWithServer /
// clientSchemaMigrations), и неэкранированный ALTER упал бы с «duplicate column
// name» → откат транзакции → self-heal-перестройка БД в index.ts. Поэтому
// идемпотентная PRAGMA-обёртка в стиле clientSchemaMigrations.ts.
export function ensureClientSchemaParity(sqlite: Database.Database) {
  const hasTable = (name: string): boolean =>
    !!sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
  const columnNames = (table: string): Set<string> =>
    new Set(
      (sqlite.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );

  // notes.reminders_json — точки напоминания заметки (их может быть несколько).
  // Таблица приходит из drizzle 0004, а колонка добавлена позже: свежая БД
  // базлайнит ClientSchemaVersion мимо version-chained мигратора, поэтому колонку
  // доводим здесь (PRAGMA-проверка + ALTER — SQLite не умеет ADD COLUMN IF NOT
  // EXISTS, повторный ALTER уронил бы транзакцию миграции).
  if (hasTable('notes') && !columnNames('notes').has('reminders_json')) {
    sqlite.exec(`ALTER TABLE notes ADD COLUMN reminders_json text;`);
  }

  // warehouse_command_outbox — локальный outbox, добавлен через clientSchemaMigrations 6->7.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS warehouse_command_outbox (
      id text PRIMARY KEY NOT NULL,
      client_operation_id text NOT NULL,
      command_type text NOT NULL,
      aggregate_type text NOT NULL DEFAULT 'warehouse_document',
      aggregate_id text,
      payload_json text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      attempts integer NOT NULL DEFAULT 0,
      next_retry_at integer NOT NULL DEFAULT 0,
      last_error text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS warehouse_command_outbox_client_operation_id_uq
      ON warehouse_command_outbox(client_operation_id);
    CREATE INDEX IF NOT EXISTS warehouse_command_outbox_status_next_retry_idx
      ON warehouse_command_outbox(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS warehouse_command_outbox_aggregate_idx
      ON warehouse_command_outbox(aggregate_type, aggregate_id);
  `);

  // card_drafts — синкаемая таблица черновиков/recovery (Phase 3). Дублируем в idempotent-путь:
  // свежая установка базлайнит ClientSchemaVersion мимо drizzle-цепочки → таблица иначе не создастся.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS card_drafts (
      id text PRIMARY KEY NOT NULL,
      owner_user_id text NOT NULL,
      card_type text NOT NULL,
      card_id text NOT NULL,
      kind text NOT NULL DEFAULT 'recovery',
      title text,
      payload_json text,
      base_updated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS card_drafts_owner_kind_idx ON card_drafts(owner_user_id, kind);
    CREATE INDEX IF NOT EXISTS card_drafts_owner_card_idx ON card_drafts(owner_user_id, card_type, card_id);
    CREATE INDEX IF NOT EXISTS card_drafts_sync_status_idx ON card_drafts(sync_status);
  `);

  // ai_chat_requests — синкаемая таблица асинхронного AI-чата. Дублируем в idempotent-путь
  // (та же причина, что card_drafts: свежая установка идёт мимо drizzle-цепочки).
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS ai_chat_requests (
      id text PRIMARY KEY NOT NULL,
      user_id text NOT NULL,
      username text NOT NULL,
      question_text text NOT NULL,
      question_file_json text,
      status text NOT NULL DEFAULT 'pending',
      answer_text text,
      answer_files_json text,
      answered_at integer,
      escalation_note text,
      verdict_text text,
      answer_source text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ai_chat_requests_user_created_idx ON ai_chat_requests(user_id, created_at);
    CREATE INDEX IF NOT EXISTS ai_chat_requests_status_idx ON ai_chat_requests(status);
    CREATE INDEX IF NOT EXISTS ai_chat_requests_sync_status_idx ON ai_chat_requests(sync_status);
  `);

  // ai_chat_requests.answer_source — источник серверного ответа (`engine` | `deepseek`).
  // Долгоживущие БД миновали drizzle-цепочку (ClientSchemaVersion), поэтому колонку
  // доводим здесь: PRAGMA-проверка + ALTER (SQLite не умеет ADD COLUMN IF NOT EXISTS,
  // повторный ALTER уронил бы транзакцию миграции).
  if (hasTable('ai_chat_requests')) {
    if (!columnNames('ai_chat_requests').has('answer_source')) {
      sqlite.exec(`ALTER TABLE ai_chat_requests ADD COLUMN answer_source text;`);
    }
  }

  // users / user_section_access — реплика аккаунтов и доступов по разделам (B3/R3).
  // Та же причина дубля, что у card_drafts и ai_chat_requests: свежая установка
  // базлайнит ClientSchemaVersion и идёт мимо версионной цепочки, а холодный
  // full-sync запросит таблицу и упадёт на «no such table». Реплика НЕ строже
  // сервера (0020_replica_not_stricter), unique логина — частичный, среди живых.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY NOT NULL,
      login text NOT NULL,
      system_role text NOT NULL,
      access_enabled integer NOT NULL DEFAULT false,
      delete_requested_at integer,
      delete_requested_by text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS users_login_live_uq ON users(login) WHERE deleted_at is null;
    CREATE INDEX IF NOT EXISTS users_role_idx ON users(system_role);

    CREATE TABLE IF NOT EXISTS user_section_access (
      id text PRIMARY KEY NOT NULL,
      user_id text NOT NULL,
      section_id text NOT NULL,
      level text NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS user_section_access_pair_uq ON user_section_access(user_id, section_id);
    CREATE INDEX IF NOT EXISTS user_section_access_user_idx ON user_section_access(user_id);
  `);

  // erp_engine_inventory_lines — реплика списка деталей двигателя построчно (план
  // engine-inventory-lines-2026-09, E2.1). Та же причина дубля, что у users выше: свежая
  // установка идёт мимо версионной цепочки, а холодный full-sync запросит таблицу.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS erp_engine_inventory_lines (
      id text PRIMARY KEY NOT NULL,
      operation_id text NOT NULL,
      engine_entity_id text NOT NULL,
      line_key text NOT NULL,
      sort_order integer NOT NULL,
      part_id text,
      brand_managed integer NOT NULL DEFAULT false,
      part_name text NOT NULL DEFAULT '',
      assembly_unit_number text NOT NULL DEFAULT '',
      part_number text NOT NULL DEFAULT '',
      stamped_number text NOT NULL DEFAULT '',
      bom_variant_group text,
      quantity integer NOT NULL DEFAULT 0,
      present integer NOT NULL DEFAULT false,
      actual_qty integer NOT NULL DEFAULT 0,
      repairable_qty integer NOT NULL DEFAULT 0,
      scrap_qty integer NOT NULL DEFAULT 0,
      replace_qty integer NOT NULL DEFAULT 0,
      replenishment_branch text,
      scrap_reason text NOT NULL DEFAULT '',
      in_completeness_act integer,
      in_defect_act integer,
      in_completeness_act_override integer,
      in_defect_act_override integer,
      has_own_number integer,
      has_own_number_override integer,
      selected integer NOT NULL DEFAULT false,
      photos_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_operation_order_idx ON erp_engine_inventory_lines(operation_id, sort_order);
    CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_engine_idx ON erp_engine_inventory_lines(engine_entity_id);
    CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_part_idx ON erp_engine_inventory_lines(part_id);
    CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_operation_version_idx ON erp_engine_inventory_lines(operation_id, deleted_at, updated_at);
    CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_flag_cover_idx ON erp_engine_inventory_lines(operation_id, deleted_at, present, scrap_qty, replace_qty);
  `);

  // has_own_number / has_own_number_override («свой номер», 22.09.2026) — добавлены в уже
  // существующую реплику клиентской миграцией 0026. Здесь тот же ALTER под проверкой наличия:
  // SQLite не знает ADD COLUMN IF NOT EXISTS, а повторный ALTER уронил бы транзакцию миграции.
  {
    const cols = columnNames('erp_engine_inventory_lines');
    if (!cols.has('has_own_number')) {
      sqlite.exec(`ALTER TABLE erp_engine_inventory_lines ADD COLUMN has_own_number integer;`);
    }
    if (!cols.has('has_own_number_override')) {
      sqlite.exec(`ALTER TABLE erp_engine_inventory_lines ADD COLUMN has_own_number_override integer;`);
    }
  }

  // warehouse_locations — реплика справочника складов и цехов (pull-only, 07.09.2026). Та же
  // причина дубля, что у таблиц выше: свежая установка идёт мимо версионной цепочки, а холодный
  // full-sync запросит таблицу. Реплика не строже сервера (0020): ни CHECK по type, ни unique
  // по code здесь не повторяем.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS warehouse_locations (
      id text PRIMARY KEY NOT NULL,
      type text NOT NULL,
      code text NOT NULL,
      name text NOT NULL,
      workshop_id text,
      is_active integer NOT NULL DEFAULT true,
      sort_order integer NOT NULL DEFAULT 0,
      metadata_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS warehouse_locations_type_idx ON warehouse_locations(type);
    CREATE INDEX IF NOT EXISTS warehouse_locations_code_idx ON warehouse_locations(code);
  `);

  // erp_counterparties / erp_contracts / directory_engine_brands — реплики словарных
  // зеркал (pull-only, план sync-mirror-dictionaries-2026-10). Та же причина дубля, что
  // у таблиц выше: свежая установка идёт мимо версионной цепочки, а холодный full-sync
  // запросит таблицы. Реплика не строже сервера (0020): повторяем ровно серверную
  // nullability, без добавок.
  //
  // Прототипная 0006 создавала одноимённые erp_counterparties/erp_contracts другой формы
  // (0021 их не сносила). Сносим только прототип (маркер — колонка `code`, которой нет
  // в каноне), живую реплику не трогаем: parity гоняется на каждом старте, и безусловный
  // DROP стирал бы справочник до первого pull'а. Данные терять нечего: прототипные таблицы
  // никогда не входили в sync-контракт и всегда пусты.
  {
    for (const table of ['erp_counterparties', 'erp_contracts'] as const) {
      if (hasTable(table) && columnNames(table).has('code')) {
        sqlite.exec(`DROP TABLE IF EXISTS ${table};`);
      }
    }
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS erp_counterparties (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      short_name text,
      inn text,
      kpp text,
      address text,
      email text,
      phone text,
      engine_kind text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_counterparties_name_idx ON erp_counterparties(name);

    CREATE TABLE IF NOT EXISTS erp_contracts (
      id text PRIMARY KEY NOT NULL,
      number text,
      internal_number text,
      goz_name text,
      goz_igk text,
      goz_separate_account_number text,
      goz_separate_account_bank text,
      goz_separate_account text,
      signed_at integer,
      due_at integer,
      customer_id text,
      comment text,
      sections_json text,
      execution_parts_json text,
      payments_json text,
      status text,
      engine_count_total integer,
      contract_amount_rub integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_contracts_number_idx ON erp_contracts(number);
    CREATE INDEX IF NOT EXISTS erp_contracts_customer_idx ON erp_contracts(customer_id);

    CREATE TABLE IF NOT EXISTS erp_contract_payment_slots (
      id text PRIMARY KEY NOT NULL,
      contract_id text NOT NULL,
      section_key text NOT NULL,
      engine_brand_id text,
      engine_id text,
      contract_price_kop integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_contract_payment_slots_contract_idx ON erp_contract_payment_slots(contract_id);
    CREATE INDEX IF NOT EXISTS erp_contract_payment_slots_engine_idx ON erp_contract_payment_slots(engine_id);

    CREATE TABLE IF NOT EXISTS erp_contract_payments (
      id text PRIMARY KEY NOT NULL,
      slot_id text NOT NULL,
      date text NOT NULL,
      amount_kop integer NOT NULL,
      kind text NOT NULL,
      note text,
      countdown_start integer NOT NULL DEFAULT 0,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_contract_payments_slot_idx ON erp_contract_payments(slot_id);

    CREATE TABLE IF NOT EXISTS directory_engine_brands (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_engine_brands_name_idx ON directory_engine_brands(name);

    CREATE TABLE IF NOT EXISTS directory_services (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      description text,
      unit text,
      price real,
      engine_brand_ids_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_services_name_idx ON directory_services(name);

    CREATE TABLE IF NOT EXISTS directory_nomenclature_groups (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      kind text,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_nomenclature_groups_name_idx ON directory_nomenclature_groups(name);

    CREATE TABLE IF NOT EXISTS directory_units (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      short_code text,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_units_name_idx ON directory_units(name);

    CREATE TABLE IF NOT EXISTS directory_stock_write_off_reasons (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      code text,
      reason_class text,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_stock_write_off_reasons_name_idx ON directory_stock_write_off_reasons(name);

    CREATE TABLE IF NOT EXISTS erp_tool_instances (
      id text PRIMARY KEY NOT NULL,
      name text,
      tool_number text,
      serial_number text,
      description text,
      nomenclature_id text,
      department_id text,
      received_at integer,
      retired_at integer,
      retire_reason text,
      properties_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_tool_instances_tool_number_idx ON erp_tool_instances(tool_number);
    CREATE INDEX IF NOT EXISTS erp_tool_instances_nomenclature_idx ON erp_tool_instances(nomenclature_id);

    CREATE TABLE IF NOT EXISTS directory_tool_properties (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      params text,
      is_active integer NOT NULL DEFAULT true,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_tool_properties_name_idx ON directory_tool_properties(name);

    CREATE TABLE IF NOT EXISTS directory_categories (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      parent_id text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_categories_name_idx ON directory_categories(name);
    CREATE INDEX IF NOT EXISTS directory_categories_parent_idx ON directory_categories(parent_id);

    CREATE TABLE IF NOT EXISTS directory_positions (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      category text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_positions_name_idx ON directory_positions(name);

    CREATE TABLE IF NOT EXISTS directory_departments (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      code text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS directory_departments_name_idx ON directory_departments(name);
    CREATE TABLE IF NOT EXISTS employees (
      id text PRIMARY KEY NOT NULL,
      last_name text,
      first_name text,
      middle_name text,
      full_name text,
      role text,
      employment_status text,
      birth_date integer,
      hire_date integer,
      termination_date integer,
      personnel_number text,
      workshop_id text,
      department_id text,
      category_id text,
      section_id text,
      ceh integer,
      attachments_json text,
      transfers_json text,
      ppe_size_clothes text,
      ppe_height text,
      ppe_size_shoes text,
      telegram_login text,
      max_login text,
      merged_into text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS employees_personnel_number_idx ON employees(personnel_number);
    CREATE INDEX IF NOT EXISTS employees_full_name_idx ON employees(full_name);
    CREATE INDEX IF NOT EXISTS employees_department_idx ON employees(department_id);
    CREATE INDEX IF NOT EXISTS employees_workshop_idx ON employees(workshop_id);
    CREATE TABLE IF NOT EXISTS ui_screens (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      section_id text NOT NULL,
      spec_json text NOT NULL DEFAULT '{}',
      created_by text NOT NULL DEFAULT '',
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ui_screens_section_idx ON ui_screens(section_id);
    CREATE INDEX IF NOT EXISTS ui_screens_name_idx ON ui_screens(name);

    CREATE TABLE IF NOT EXISTS erp_engine_cards (
      id text PRIMARY KEY NOT NULL,
      engine_number text,
      engine_internal_number text,
      engine_internal_number_year integer,
      engine_brand_id text,
      engine_brand text,
      arrival_date integer,
      customer_id text,
      contract_id text,
      contract_section_number text,
      workshop_id text,
      status_rework_sent integer NOT NULL DEFAULT 0,
      status_rework_sent_date integer,
      status_scrap_confirmed integer NOT NULL DEFAULT 0,
      status_scrap_confirmed_date integer,
      status_repair_started integer NOT NULL DEFAULT 0,
      status_repair_started_date integer,
      status_repaired integer NOT NULL DEFAULT 0,
      status_repaired_date integer,
      status_customer_sent integer NOT NULL DEFAULT 0,
      status_customer_sent_date integer,
      status_customer_accepted integer NOT NULL DEFAULT 0,
      status_customer_accepted_date integer,
      status_storage_received integer NOT NULL DEFAULT 0,
      status_storage_received_date integer,
      status_rejected integer NOT NULL DEFAULT 0,
      status_rejected_date integer,
      scrap_reason text,
      reclamation_flag integer NOT NULL DEFAULT 0,
      reclamation_accepted_date integer,
      reclamation_customer_reason text,
      reclamation_actual_defect text,
      reclamation_defect_nature text,
      reclamation_act_number text,
      reclamation_verdict_date integer,
      reclamation_shipped_date integer,
      reclamation_comment text,
      reclamation_verdict text,
      reclamation_repair_status text,
      repeat_arrival_flag integer NOT NULL DEFAULT 0,
      number_collision_flag integer NOT NULL DEFAULT 0,
      previous_arrival_id text,
      merged_into text,
      arrival_invoice text,
      shipment_invoice text,
      engine_note text,
      docs_state text,
      docs_aspvr_contractor_date integer,
      docs_vp_sent_date integer,
      docs_vp_returned_date integer,
      docs_aspvr_customer_scan_date integer,
      docs_aspvr_customer_original_date integer,
      docs_track_or_act text,
      docs_aspvr_signed_customer_date integer,
      docs_aspvr_customer_received integer NOT NULL DEFAULT 0,
      docs_return_scan_date integer,
      docs_return_original_date integer,
      docs_note text,
      engine_kind text,
      -- Карточка продукции (заказ владельца 17.12.2026, миграция сервера 0148):
      -- позиция номенклатуры экземпляра, вид экземпляра, вид работ.
      nomenclature_id text,
      product_type text,
      work_kind text,
      product_name text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_engine_cards_number_idx ON erp_engine_cards(engine_number);
    CREATE INDEX IF NOT EXISTS erp_engine_cards_contract_idx ON erp_engine_cards(contract_id);

    CREATE TABLE IF NOT EXISTS erp_engine_numbers (
      id text PRIMARY KEY NOT NULL,
      seq integer NOT NULL UNIQUE,
      status text NOT NULL DEFAULT 'active',
      created_by text,
      card_deleted_at integer,
      card_deleted_by text,
      delete_reason text,
      snapshot_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_engine_numbers_status_idx ON erp_engine_numbers(status);

    -- Карточки изделий (заказ владельца 09.12.2026, миграция сервера 0146).
    -- Реплика не строже сервера: повторяем ровно серверную nullability.
    -- Принадлежность «ремфонд или заказ» полем НЕ едет — она выводится из
    -- contract_id (null ⇒ на ремфонде).
    CREATE TABLE IF NOT EXISTS erp_product_cards (
      id text PRIMARY KEY NOT NULL,
      product_number text,
      product_name text,
      product_kind text,
      nomenclature_id text,
      contract_id text,
      contract_section_number text,
      customer_id text,
      workshop_id text,
      arrival_date integer,
      shipping_date integer,
      current_stage_code text,
      current_stage_at integer,
      product_note text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_product_cards_number_idx ON erp_product_cards(product_number);
    CREATE INDEX IF NOT EXISTS erp_product_cards_contract_idx ON erp_product_cards(contract_id);

    CREATE TABLE IF NOT EXISTS erp_product_card_numbers (
      id text PRIMARY KEY NOT NULL,
      product_number text NOT NULL,
      product_id text,
      issued_year integer,
      issued_by text,
      issued_at integer NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_product_card_numbers_number_idx ON erp_product_card_numbers(product_number);

    CREATE TABLE IF NOT EXISTS ppe_norm_sets (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      post_title text,
      department_id text,
      gender text,
      season text,
      is_duty integer NOT NULL DEFAULT 0,
      kind text NOT NULL DEFAULT 'workwear',
      valid_from integer NOT NULL,
      valid_to integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE IF NOT EXISTS ppe_norm_lines (
      id text PRIMARY KEY NOT NULL,
      norm_set_id text NOT NULL,
      nomenclature_id text NOT NULL,
      qty integer NOT NULL,
      wear_months integer NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE IF NOT EXISTS ppe_issue_cards (
      id text PRIMARY KEY NOT NULL,
      employee_id text NOT NULL,
      kind text NOT NULL DEFAULT 'workwear',
      opened_at integer NOT NULL,
      closed_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE IF NOT EXISTS ppe_card_norms (
      id text PRIMARY KEY NOT NULL,
      card_id text NOT NULL,
      norm_set_id text NOT NULL,
      assigned_at integer NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE IF NOT EXISTS ppe_issue_entries (
      id text PRIMARY KEY NOT NULL,
      card_id text NOT NULL,
      nomenclature_id text NOT NULL,
      qty integer NOT NULL,
      issued_at integer NOT NULL,
      document_id text,
      returned_at integer,
      returned_by text,
      wear_percent integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ppe_norm_sets_post_idx ON ppe_norm_sets(post_title, valid_from);
    CREATE INDEX IF NOT EXISTS ppe_norm_lines_set_idx ON ppe_norm_lines(norm_set_id);
    CREATE INDEX IF NOT EXISTS ppe_norm_lines_nomenclature_idx ON ppe_norm_lines(nomenclature_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ppe_norm_lines_set_nomenclature_uq ON ppe_norm_lines(norm_set_id, nomenclature_id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS ppe_issue_cards_employee_idx ON ppe_issue_cards(employee_id);
    -- Уникальный индекс открытой карточки уехал на пару (employee_id, kind):
    -- вид появился миграцией 0131, а колонки kind у долгоживущей БД ещё нет на этом
    -- шаге. Поэтому индекс создаётся в JS-доводке ниже — после ALTER, — а здесь
    -- только сносится прежний (employee_id), он запрещал вторую открытую карточку.
    CREATE INDEX IF NOT EXISTS ppe_card_norms_card_idx ON ppe_card_norms(card_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ppe_card_norms_card_set_uq ON ppe_card_norms(card_id, norm_set_id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS ppe_issue_entries_card_idx ON ppe_issue_entries(card_id, issued_at);
    CREATE INDEX IF NOT EXISTS ppe_issue_entries_nomenclature_idx ON ppe_issue_entries(nomenclature_id, issued_at);
    CREATE INDEX IF NOT EXISTS ppe_issue_entries_document_idx ON ppe_issue_entries(document_id);

    -- Кладовщик, фаза 2 (0110/0035): новые таблицы. Условия норм — колонками
    -- gender/season/is_duty прямо в CREATE TABLE ppe_norm_sets выше; долгоживущие
    -- БД доводятся условным JS-блоком после этого exec (ADD COLUMN под
    -- PRAGMA-проверкой, снос старого индекса наборов, пересборка entries под
    -- nullable document_id — SQLite не умеет снимать NOT NULL через ALTER).
    CREATE TABLE IF NOT EXISTS ppe_absences (
        id text PRIMARY KEY NOT NULL,
        employee_id text NOT NULL,
        from_ms integer NOT NULL,
        to_ms integer NOT NULL,
        kind text NOT NULL DEFAULT 'vacation',
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE INDEX IF NOT EXISTS ppe_absences_employee_from_idx ON ppe_absences(employee_id, from_ms);
      CREATE TABLE IF NOT EXISTS ppe_groups (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE TABLE IF NOT EXISTS ppe_group_members (
        id text PRIMARY KEY NOT NULL,
        group_id text NOT NULL,
        employee_id text NOT NULL,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ppe_group_members_group_employee_uq ON ppe_group_members(group_id, employee_id) WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS ppe_group_members_group_idx ON ppe_group_members(group_id);
      CREATE TABLE IF NOT EXISTS ppe_group_norms (
        id text PRIMARY KEY NOT NULL,
        group_id text NOT NULL,
        norm_set_id text NOT NULL,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ppe_group_norms_group_set_uq ON ppe_group_norms(group_id, norm_set_id) WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS ppe_group_norms_group_idx ON ppe_group_norms(group_id);
      CREATE TABLE IF NOT EXISTS ppe_collectives (
        id text PRIMARY KEY NOT NULL,
        department_id text NOT NULL,
        warehouse_id text NOT NULL,
        document_id text,
        distributed_at integer,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE INDEX IF NOT EXISTS ppe_collectives_department_idx ON ppe_collectives(department_id);
      CREATE TABLE IF NOT EXISTS ppe_collective_lines (
        id text PRIMARY KEY NOT NULL,
        collective_id text NOT NULL,
        employee_id text NOT NULL,
        nomenclature_id text NOT NULL,
        qty integer NOT NULL,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
      CREATE INDEX IF NOT EXISTS ppe_collective_lines_collective_idx ON ppe_collective_lines(collective_id);
    -- Конец блока фазы 2. Условная доводка долгоживущих БД (ADD COLUMN,
    -- снос старого индекса наборов, пересборка entries) — JS-блоком после
    -- закрытия этого exec: внутри литерала ей не место.

    CREATE TABLE IF NOT EXISTS signature_defaults (
      id text PRIMARY KEY NOT NULL,
      field_key text NOT NULL,
      employee_id text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS signature_defaults_field_key_uq ON signature_defaults(field_key) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS signature_defaults_employee_idx ON signature_defaults(employee_id);

    CREATE TABLE IF NOT EXISTS erp_production_programs (
      id text PRIMARY KEY NOT NULL,
      period_start integer NOT NULL,
      period_end integer NOT NULL,
      shop text NOT NULL,
      workshop_id text,
      title text NOT NULL,
      status text NOT NULL DEFAULT 'draft',
      signature_slots text,
      signature_template_id text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_production_programs_period_idx ON erp_production_programs(period_start);
    CREATE INDEX IF NOT EXISTS erp_production_programs_shop_idx ON erp_production_programs(shop);
    CREATE TABLE IF NOT EXISTS erp_production_program_rows (
      id text PRIMARY KEY NOT NULL,
      program_id text NOT NULL,
      order_no integer NOT NULL,
      contract_id text,
      group_label text NOT NULL,
      contract_kind text,
      engine_id text,
      engine_mark text NOT NULL,
      engine_number text NOT NULL,
      nomenclature_id text,
      nomenclature_name text NOT NULL DEFAULT '',
      product_id text,
      product_name text NOT NULL DEFAULT '',
      product_number text NOT NULL DEFAULT '',
      state text,
      shipping_plan_at integer,
      factors text NOT NULL,
      note text NOT NULL,
      operator_note text,
      carried_from text NOT NULL DEFAULT '',
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_production_program_rows_program_idx ON erp_production_program_rows(program_id);
    CREATE INDEX IF NOT EXISTS erp_production_program_rows_order_idx ON erp_production_program_rows(program_id, order_no);
    CREATE TABLE IF NOT EXISTS erp_engine_reclamations (
      id text PRIMARY KEY NOT NULL,
      engine_id text NOT NULL,
      queue_no integer NOT NULL,
      accepted_at integer,
      shipped_at integer,
      contract_id text,
      customer_id text,
      arrival_invoice text,
      shipment_invoice text,
      customer_reason text,
      actual_defect text,
      defect_nature text,
      act_number text,
      act_date integer,
      comment text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_engine_reclamations_engine_idx ON erp_engine_reclamations(engine_id);

    CREATE TABLE IF NOT EXISTS erp_engine_visits (
      id text PRIMARY KEY NOT NULL,
      engine_id text NOT NULL,
      kind text NOT NULL,
      seq integer NOT NULL DEFAULT 1,
      engine_number text,
      engine_brand text,
      arrival_date integer,
      shipping_date integer,
      contract_id text,
      customer_id text,
      arrival_invoice text,
      shipment_invoice text,
      source text NOT NULL DEFAULT 'engine_card',
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_engine_visits_engine_idx ON erp_engine_visits(engine_id);
    CREATE INDEX IF NOT EXISTS erp_engine_visits_engine_seq_idx ON erp_engine_visits(engine_id, seq);
    CREATE TABLE IF NOT EXISTS erp_part_instances (
      id text PRIMARY KEY NOT NULL,
      nomenclature_id text NOT NULL,
      serial_number text NOT NULL,
      part_id text,
      part_label text,
      source_visit_id text,
      source_engine_entity_id text,
      lot_id text,
      classification text,
      status text NOT NULL DEFAULT 'in_fund',
      location text NOT NULL DEFAULT 'repair_fund',
      created_by text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_part_instances_nomenclature_idx ON erp_part_instances(nomenclature_id);
    CREATE INDEX IF NOT EXISTS erp_part_instances_serial_idx ON erp_part_instances(serial_number);
    CREATE INDEX IF NOT EXISTS erp_part_instances_status_idx ON erp_part_instances(status);
    CREATE INDEX IF NOT EXISTS erp_part_instances_visit_idx ON erp_part_instances(source_visit_id);
    CREATE INDEX IF NOT EXISTS erp_part_instances_engine_idx ON erp_part_instances(source_engine_entity_id);

    CREATE TABLE IF NOT EXISTS erp_part_instance_events (
      id text PRIMARY KEY NOT NULL,
      instance_id text NOT NULL,
      event_type text NOT NULL,
      visit_id text,
      engine_entity_id text,
      note text,
      payload_json text,
      created_by text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_part_instance_events_instance_idx ON erp_part_instance_events(instance_id);
    CREATE INDEX IF NOT EXISTS erp_part_instance_events_visit_idx ON erp_part_instance_events(visit_id);


    CREATE TABLE IF NOT EXISTS erp_employee_children (
      id text PRIMARY KEY NOT NULL,
      employee_id text,
      full_name text NOT NULL,
      birth_date integer,
      gender text NOT NULL DEFAULT '',
      tags_json text,
      note text NOT NULL DEFAULT '',
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_employee_children_employee_idx ON erp_employee_children(employee_id);
    CREATE INDEX IF NOT EXISTS erp_employee_children_birth_idx ON erp_employee_children(birth_date);
    CREATE TABLE IF NOT EXISTS erp_org_events (
      id text PRIMARY KEY NOT NULL,
      title text NOT NULL,
      kind text NOT NULL DEFAULT 'other',
      event_date integer,
      description text NOT NULL DEFAULT '',
      selections_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_org_events_date_idx ON erp_org_events(event_date);
    CREATE TABLE IF NOT EXISTS erp_gift_records (
      id text PRIMARY KEY NOT NULL,
      event_id text,
      recipient_kind text NOT NULL DEFAULT 'child',
      recipient_employee_id text,
      recipient_child_id text,
      kind text NOT NULL DEFAULT 'gift',
      title text NOT NULL DEFAULT '',
      place text NOT NULL DEFAULT '',
      given_at integer,
      note text NOT NULL DEFAULT '',
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS erp_gift_records_event_idx ON erp_gift_records(event_id);
    CREATE INDEX IF NOT EXISTS erp_gift_records_child_idx ON erp_gift_records(recipient_child_id);
    CREATE INDEX IF NOT EXISTS erp_gift_records_employee_idx ON erp_gift_records(recipient_employee_id);

    -- Приказ о СИЗ (Минтруд 767н): справочник профессий с пунктами приложений,
    -- «приказные» строки норм, личная карточка СИЗ по форме приложения №3 и шаблоны
    -- печатных форм. Реплика — server-write / pull-only: сервер ведёт двери, клиент
    -- читает. Реплика НЕ строже сервера (nullable wear_months, spec_id, unit).
    -- Комментарии внутри CREATE не пишем: они попадают в sqlite_master.sql, а
    -- сторож паритета схем (android-app) сравнивает его буквально.
    CREATE TABLE IF NOT EXISTS ppe_occupation_ref (
      id text PRIMARY KEY NOT NULL,
      code text NOT NULL,
      post_title text NOT NULL,
      ton_kind text,
      ton_label text,
      ton_year integer,
      department_id text,
      is_active integer NOT NULL DEFAULT 1,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ppe_occupation_ref_post_idx ON ppe_occupation_ref(post_title);
    CREATE TABLE IF NOT EXISTS ppe_norm_line_specs (
      id text PRIMARY KEY NOT NULL,
      occupation_id text NOT NULL,
      name text NOT NULL,
      ppe_type text,
      qty integer NOT NULL,
      unit text,
      wear_kind text,
      wear_months integer,
      sort_order integer NOT NULL DEFAULT 0,
      source_ref text,
      source_kind text,
      source_label text,
      nomenclature_id text,
      trade_name text,
      certificate text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ppe_norm_line_specs_occupation_idx ON ppe_norm_line_specs(occupation_id);
    CREATE INDEX IF NOT EXISTS ppe_norm_line_specs_nomenclature_idx ON ppe_norm_line_specs(nomenclature_id);
    CREATE TABLE IF NOT EXISTS ppe_employee_cards (
      id text PRIMARY KEY NOT NULL,
      employee_id text NOT NULL,
      full_name text,
      last_name text,
      first_name text,
      middle_name text,
      personnel_no text,
      department_id text,
      department_name text,
      post_title text,
      occupation_id text,
      gender text,
      height text,
      size_clothes text,
      size_shoes text,
      size_gloves text,
      size_headgear text,
      size_respirator text,
      size_od text,
      size_hands text,
      hire_date integer,
      position_changed_date integer,
      occupation_notes text,
      issued_by text,
      prepared_by text,
      prepared_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ppe_employee_cards_occupation_idx ON ppe_employee_cards(occupation_id);
    CREATE TABLE IF NOT EXISTS ppe_print_templates (
      id text PRIMARY KEY NOT NULL,
      owner_id text NOT NULL DEFAULT 'shared',
      form_key text NOT NULL,
      name text NOT NULL,
      layout_json text NOT NULL,
      is_default integer NOT NULL DEFAULT 0,
      updated_at integer NOT NULL,
      updated_by text,
      created_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS ppe_print_templates_form_idx ON ppe_print_templates(form_key);
  `);

  // directory_services — поля карточки услуги (B5a-2 часть 1, серверная миграция 0166).
  // Долгоживущие БД уже имеют таблицу без этих колонок: SQLite не знает ADD COLUMN IF NOT
  // EXISTS, поэтому ALTER под проверкой наличия.
  if (hasTable('directory_services')) {
    const cols = columnNames('directory_services');
    if (!cols.has('description')) {
      sqlite.exec(`ALTER TABLE directory_services ADD COLUMN description text;`);
    }
    if (!cols.has('unit')) {
      sqlite.exec(`ALTER TABLE directory_services ADD COLUMN unit text;`);
    }
    if (!cols.has('price')) {
      sqlite.exec(`ALTER TABLE directory_services ADD COLUMN price real;`);
    }
    if (!cols.has('engine_brand_ids_json')) {
      sqlite.exec(`ALTER TABLE directory_services ADD COLUMN engine_brand_ids_json text;`);
    }
  }

  // Приказ о СИЗ (Минтруд 767н): доведение долгоживущих БД.
  //  1) ppe_norm_lines.wear_months стал nullable на сервере (норма «до износа» и
  //     «срок определяется документами изготовителя» срока не имеют). ALTER не умеет
  //     снять NOT NULL → пересборка таблицы тем же составом колонок (приём выше).
  //  2) Новые колонки наборов норм и строк — обычный ALTER под проверкой наличия.
  if (hasTable('ppe_norm_lines')) {
    const info = sqlite
      .prepare(`PRAGMA table_info(ppe_norm_lines)`)
      .all() as Array<{ name: string; notnull: number }>;
    const wearCol = info.find((c) => c.name === 'wear_months');
    if (wearCol && wearCol.notnull === 1) {
      sqlite.exec(`
        BEGIN;
        CREATE TABLE ppe_norm_lines_new (
          id text PRIMARY KEY NOT NULL,
          norm_set_id text NOT NULL,
          nomenclature_id text NOT NULL,
          qty integer NOT NULL,
          wear_months integer,
          spec_id text,
          unit text,
          wear_kind text,
          created_at integer NOT NULL,
          updated_at integer NOT NULL,
          last_server_seq integer,
          deleted_at integer,
          sync_status text NOT NULL DEFAULT 'synced'
        );
        INSERT INTO ppe_norm_lines_new (
          id, norm_set_id, nomenclature_id, qty, wear_months, created_at, updated_at,
          last_server_seq, deleted_at, sync_status
        )
        SELECT id, norm_set_id, nomenclature_id, qty, wear_months, created_at, updated_at,
               last_server_seq, deleted_at, sync_status
          FROM ppe_norm_lines;
        DROP TABLE ppe_norm_lines;
        ALTER TABLE ppe_norm_lines_new RENAME TO ppe_norm_lines;
        CREATE INDEX IF NOT EXISTS ppe_norm_lines_set_idx ON ppe_norm_lines(norm_set_id);
        CREATE INDEX IF NOT EXISTS ppe_norm_lines_nomenclature_idx ON ppe_norm_lines(nomenclature_id);
        CREATE UNIQUE INDEX IF NOT EXISTS ppe_norm_lines_set_nomenclature_uq
          ON ppe_norm_lines(norm_set_id, nomenclature_id) WHERE deleted_at IS NULL;
        COMMIT;
      `);
    } else {
      const cols = columnNames('ppe_norm_lines');
      if (!cols.has('spec_id')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN spec_id text;`);
      if (!cols.has('unit')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN unit text;`);
      if (!cols.has('wear_kind')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN wear_kind text;`);
    }
  }
  if (hasTable('ppe_norm_lines')) {
    const cols = columnNames('ppe_norm_lines');
    if (!cols.has('spec_id')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN spec_id text;`);
    if (!cols.has('unit')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN unit text;`);
    if (!cols.has('wear_kind')) sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN wear_kind text;`);
  }
  if (hasTable('ppe_norm_sets')) {
    const cols = columnNames('ppe_norm_sets');
    if (!cols.has('occupation_id')) sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN occupation_id text;`);
    if (!cols.has('source_kind')) sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN source_kind text;`);
    if (!cols.has('source_label')) sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN source_label text;`);
  }
  // Приказная строка СИЗ: торговое наименование и сертификат позиции набора
  // (сервер: миграция 0132; решение владельца 16.11.2026 — сертификат живёт у позиции,
  // а не у номенклатуры: один и тот же товар по профессиям имеет разные сертификаты).
  if (hasTable('ppe_norm_line_specs')) {
    const cols = columnNames('ppe_norm_line_specs');
    if (!cols.has('trade_name')) sqlite.exec(`ALTER TABLE ppe_norm_line_specs ADD COLUMN trade_name text;`);
    if (!cols.has('certificate')) sqlite.exec(`ALTER TABLE ppe_norm_line_specs ADD COLUMN certificate text;`);
  }
  // Личная карточка СИЗ: ФИО по частям (форма приложения №3 требует три поля).
  if (hasTable('ppe_employee_cards')) {
    const cols = columnNames('ppe_employee_cards');
    if (!cols.has('last_name')) sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN last_name text;`);
    if (!cols.has('first_name')) sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN first_name text;`);
    if (!cols.has('middle_name')) sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN middle_name text;`);
    if (!cols.has('department_name')) sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN department_name text;`);
    if (!cols.has('post_title')) sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN post_title text;`);
  }
  // Кладовщик, фаза 2 (0110/0035): условная доводка долгоживущих БД.
  // Свежие БД уже в норме (CREATE выше), поэтому каждая ветка под проверкой факта.
  if (hasTable('ppe_norm_sets')) {
    const cols = columnNames('ppe_norm_sets');
    if (!cols.has('gender')) {
      sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN gender text;`);
    }
    if (!cols.has('season')) {
      sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN season text;`);
    }
    if (!cols.has('is_duty')) {
      sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN is_duty integer NOT NULL DEFAULT 0;`);
    }
    // Составной индекс вытесняет старый (post_title, valid_from): снос через
    // sqlite_master — тот же приём, что у erp_engine_assembly_bom ниже
    // (голый DROP INDEX IF EXISTS на планшете бросает, см. комментарий там).
    const oldPostIdx = sqlite.prepare(
      `SELECT 1 FROM sqlite_master WHERE type='index' AND name='ppe_norm_sets_post_idx'`,
    ).get();
    if (oldPostIdx) {
      sqlite.exec(`DROP INDEX ppe_norm_sets_post_idx;`);
    }
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS ppe_norm_sets_post_gender_season_idx ON ppe_norm_sets(post_title, gender, season, valid_from);`,
    );
    // Вид набора (миграция 0131): 'workwear' — спецодежда, 'soap' — мыло.
    if (!cols.has('kind')) {
      sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN kind text NOT NULL DEFAULT 'workwear';`);
    }
  }
  // Вид карточки выдачи (миграция 0131): у сотрудника может быть две открытые
  // карточки — по спецодежде и по мылу, — поэтому уникальный индекс уезжает на
  // пару (employee_id, kind). Прежний индекс (employee_id) запрещал вторую карточку
  // вообще, и снос его — часть перехода: без сноса «карточка мыло» не открылась бы.
  if (hasTable('ppe_issue_cards')) {
    const cols = columnNames('ppe_issue_cards');
    if (!cols.has('kind')) {
      sqlite.exec(`ALTER TABLE ppe_issue_cards ADD COLUMN kind text NOT NULL DEFAULT 'workwear';`);
    }
    const oldOpenUq = sqlite
      .prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name='ppe_issue_cards_employee_open_uq'`)
      .get();
    if (oldOpenUq) {
      sqlite.exec(`DROP INDEX ppe_issue_cards_employee_open_uq;`);
    }
    sqlite.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ppe_issue_cards_employee_kind_open_uq ON ppe_issue_cards(employee_id, kind) WHERE closed_at IS NULL AND deleted_at IS NULL;`,
    );
  }
  // ppe_issue_entries.document_id — на сервере nullable с 0110 (доввод истории
  // без документа), а клиентский drizzle 0033 создал NOT NULL. Живые серверные
  // строки с NULL валили бы pull (SQLITE_CONSTRAINT_NOTNULL, класс M43).
  // ALTER не умеет снять NOT NULL → пересборка таблицы тем же составом колонок
  // (приём erp_engine_assembly_bom выше). Срабатывает один раз: после пересборки
  // PRAGMA видит nullable и блок пропускается.
  if (hasTable('ppe_issue_entries')) {
    const info = sqlite
      .prepare(`PRAGMA table_info(ppe_issue_entries)`)
      .all() as Array<{ name: string; notnull: number }>;
    const documentCol = info.find((c) => c.name === 'document_id');
    if (documentCol && documentCol.notnull === 1) {
      const cols = info.map((c) => c.name).join(', ');
      sqlite.exec(`
        BEGIN;
        CREATE TABLE ppe_issue_entries_new (
          id text PRIMARY KEY NOT NULL,
          card_id text NOT NULL,
          nomenclature_id text NOT NULL,
          qty integer NOT NULL,
          issued_at integer NOT NULL,
          document_id text,
          created_at integer NOT NULL,
          updated_at integer NOT NULL,
          last_server_seq integer,
          deleted_at integer,
          sync_status text NOT NULL DEFAULT 'synced'
        );
        INSERT INTO ppe_issue_entries_new (${cols}) SELECT ${cols} FROM ppe_issue_entries;
        DROP TABLE ppe_issue_entries;
        ALTER TABLE ppe_issue_entries_new RENAME TO ppe_issue_entries;
        CREATE INDEX IF NOT EXISTS ppe_issue_entries_card_idx ON ppe_issue_entries(card_id, issued_at);
        CREATE INDEX IF NOT EXISTS ppe_issue_entries_nomenclature_idx ON ppe_issue_entries(nomenclature_id, issued_at);
        CREATE INDEX IF NOT EXISTS ppe_issue_entries_document_idx ON ppe_issue_entries(document_id);
        COMMIT;
      `);
    }
  }

  // ppe_issue_entries: возврат СИЗ (миграция 0126) — «получил обратно», кто принял,
  // процент износа. Три nullable-колонки ALTER'ом.
  //
  // Именно ПОСЛЕ пересборки выше: пересборка копирует состав старой таблицы
  // (PRAGMA → INSERT ... SELECT по списку колонок), и колонки, добавленные до неё,
  // в новую таблицу не попали бы — а INSERT по отсутствующей колонке уронил бы всю
  // транзакцию. Сначала пересборка (старый состав), потом добавление новых колонок.
  //
  // Почему не через drizzle-цепочку: ALTER TABLE ADD COLUMN в SQLite не имеет
  // IF NOT EXISTS, а долгоживущие БД уже могли получить эти колонки из другой ветки
  // (alignSchemaWithServer / clientSchemaMigrations) — неэкранированный ALTER упал бы
  // с «duplicate column name» и откатил транзакцию миграции. Здесь — PRAGMA-проверка.
  if (hasTable('ppe_issue_entries')) {
    const cols = columnNames('ppe_issue_entries');
    if (!cols.has('returned_at')) {
      sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN returned_at integer;`);
    }
    if (!cols.has('returned_by')) {
      sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN returned_by text;`);
    }
    if (!cols.has('wear_percent')) {
      sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN wear_percent integer;`);
    }
  }

  // Сотрудники СИЗ (0111/PR-6): erp_employee_cards вошла в sync-контракт зеркалом
  // (server-write / pull-only). Таблица приходит из drizzle 0006, а sync-хвоста в ней
  // нет ни у свежих БД, ни у долгоживущих — доводим здесь (не drizzle-миграцией: ALTER
  // без IF NOT EXISTS упал бы на «duplicate column name», см. шапку функции).
  if (hasTable('erp_employee_cards')) {
    const cols = columnNames('erp_employee_cards');
    if (!cols.has('last_server_seq')) {
      sqlite.exec(`ALTER TABLE erp_employee_cards ADD COLUMN last_server_seq integer;`);
    }
    if (!cols.has('sync_status')) {
      sqlite.exec(`ALTER TABLE erp_employee_cards ADD COLUMN sync_status text NOT NULL DEFAULT 'synced';`);
    }
    // Табельный номер в реплике уникален среди ЖИВЫХ карточек — так же, как на
    // сервере (миграция 0123: индекс частичный, `WHERE deleted_at IS NULL`).
    // Обычный уникальный индекс (drizzle 0006) держал номер и у удалённых строк:
    // зеркало привозило удалённую карточку с номером и живую с тем же номером —
    // апсерт падал на «UNIQUE constraint failed», и модуль СИЗ на клиенте вставал.
    // Пересоздаём индекс частичным (идемпотентно, на каждом старте).
    const idx = sqlite
      .prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND name='erp_employee_cards_personnel_no_uq'`)
      .get() as { sql?: string | null } | undefined;
    const aliveOnly = !!idx?.sql && /where\s+deleted_at\s+is\s+null/i.test(idx.sql);
    if (!aliveOnly) {
      try {
        sqlite.exec(`DROP INDEX IF EXISTS erp_employee_cards_personnel_no_uq;`);
        sqlite.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS erp_employee_cards_personnel_no_uq ON erp_employee_cards(personnel_no) WHERE deleted_at IS NULL;`,
        );
      } catch {
        // Старт не роняем: если среди живых строк нашёлся дубль номера, оставляем
        // обычный (неуникальный) индекс — данные переживут, уникальность дотянется
        // после того, как кадровщик разберёт дубли.
        sqlite.exec(
          `CREATE INDEX IF NOT EXISTS erp_employee_cards_personnel_no_idx ON erp_employee_cards(personnel_no);`,
        );
      }
    }
  }

  // chat_rooms — комнаты чата (владелец 08.09.2026). Та же причина дубля, что у таблиц выше:
  // свежая установка идёт мимо версионной цепочки, а холодный full-sync запросит таблицу.
  // Горячий путь синка и списков: ежесекундная проба COUNT по sync_status и полный скан
  // списка двигателей. Базы, прошедшие старые цепочки миграций мимо этих индексов,
  // платили full-scan'ом на каждый тик — чиним ниже динамическим проходом по всем
  // таблицам с колонкой sync_status, идемпотентно. Колонку проверяем: таблица без
  // sync_status индекс не примет, а уронить старт клиента нельзя.
  // entity_types.code читается точечно по маленькой таблице — полный скан там не больно.
  // Уникальные не трогаем вовсе: в диких базах встречались дубли (entity, attr) —
  // CREATE UNIQUE уронил бы старт клиента, а для скорости важен только sync_status.
  if (hasTable('operations')) {
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS operations_type_deleted_updated_idx ON operations(operation_type, deleted_at, updated_at);`,
    );
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS operations_engine_type_idx ON operations(engine_entity_id, operation_type);`,
    );
  }
  // Заезд операции (этап A, миграция 0153): колонка аддитивная; старые реплики получают
  // её пустой, а visit_id проставит клиентский помощник перед push / серверный триггер.
  if (hasTable('operations') && !columnNames('operations').has('visit_id')) {
    sqlite.exec(`ALTER TABLE operations ADD COLUMN visit_id text;`);
  }
  if (hasTable('operations')) {
    sqlite.exec(`CREATE INDEX IF NOT EXISTS operations_visit_idx ON operations(visit_id);`);
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS chat_rooms (
      id text PRIMARY KEY NOT NULL,
      owner_user_id text NOT NULL,
      title text NOT NULL,
      members_json text,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE INDEX IF NOT EXISTS chat_rooms_sync_status_idx ON chat_rooms(sync_status);
  `);

  // chat_messages.room_id — адрес комнаты. SQLite не знает ADD COLUMN IF NOT EXISTS, поэтому
  // проверяем наличие сами: повторный ALTER уронил бы всю транзакцию миграции.
  if (hasTable('chat_messages')) {
    if (!columnNames('chat_messages').has('room_id')) {
      sqlite.exec(`ALTER TABLE chat_messages ADD COLUMN room_id text;`);
    }
    sqlite.exec(`CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages(room_id);`);
  }

  // erp_document_lines.nomenclature_id — добавлен через clientSchemaMigrations 3->4.
  if (hasTable('erp_document_lines')) {
    if (!columnNames('erp_document_lines').has('nomenclature_id')) {
      sqlite.exec(`ALTER TABLE erp_document_lines ADD COLUMN nomenclature_id text;`);
    }
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_document_lines_nomenclature_idx ON erp_document_lines(nomenclature_id);`,
    );
  }

  // erp_engine_assembly_bom.engine_nomenclature_id — на сервере колонка nullable
  // (BOM может быть привязан только к маркам через brand_links, без конкретной
  // номенклатуры двигателя), но клиентский drizzle 0009 создал её NOT NULL.
  // Живые серверные BOM с NULL валили pull у всех клиентов
  // (SQLITE_CONSTRAINT_NOTNULL, critical-events 2026-07). ALTER не умеет снять
  // NOT NULL → пересборка таблицы тем же составом колонок.
  if (hasTable('erp_engine_assembly_bom')) {
    const info = sqlite
      .prepare(`PRAGMA table_info(erp_engine_assembly_bom)`)
      .all() as Array<{ name: string; notnull: number }>;
    const engineCol = info.find((c) => c.name === 'engine_nomenclature_id');
    if (engineCol && engineCol.notnull === 1) {
      const cols = info.map((c) => c.name).join(', ');
      sqlite.exec(`
        BEGIN;
        CREATE TABLE erp_engine_assembly_bom_new (
          id text PRIMARY KEY NOT NULL,
          name text NOT NULL,
          engine_nomenclature_id text,
          version integer NOT NULL DEFAULT 1,
          status text NOT NULL DEFAULT 'draft',
          is_default integer NOT NULL DEFAULT 0,
          notes text,
          created_at integer NOT NULL,
          updated_at integer NOT NULL,
          deleted_at integer,
          sync_status text NOT NULL DEFAULT 'synced',
          last_server_seq integer,
          default_variant_key text,
          execution_profile_json text
        );
        INSERT INTO erp_engine_assembly_bom_new (${cols}) SELECT ${cols} FROM erp_engine_assembly_bom;
        DROP TABLE erp_engine_assembly_bom;
        ALTER TABLE erp_engine_assembly_bom_new RENAME TO erp_engine_assembly_bom;
        CREATE INDEX IF NOT EXISTS erp_engine_assembly_bom_engine_idx
          ON erp_engine_assembly_bom(engine_nomenclature_id);
        CREATE INDEX IF NOT EXISTS erp_engine_assembly_bom_status_idx
          ON erp_engine_assembly_bom(status);
        COMMIT;
      `);
    }

    // Пары (engine_nomenclature_id, version) на сервере НЕ уникальны: колонка устарела
    // (марки BOM переехали в erp_engine_assembly_bom_brand_links), и в PG такого
    // ограничения нет ВООБЩЕ. Клиентский UNIQUE делал пару строк, законных на сервере,
    // физически непринимаемой — и любой pull, который их вёз, падал целиком:
    // `UNIQUE constraint failed: erp_engine_assembly_bom.engine_nomenclature_id, .version`.
    //
    // Индекс уже снимают версионные миграции (clientSchemaMigrations 4->5 и 8->9), но
    // пересборка выше создавала его заново, а свежая установка базлайнит версию и цепочку
    // пропускает. Поэтому снос здесь — безусловный и идемпотентный: он и есть то место,
    // где чинится долгоживущая БД, до sync и до логина.
    //
    // Это ВТОРОЙ инцидент того же вида на этой же таблице: в июле 2026 клиентский NOT NULL
    // на той же колонке так же валил pull у всего парка (см. комментарий к пересборке выше).
    // Общее правило — ограничение на клиенте не может быть строже серверного: сервер решает,
    // какие строки законны, клиент обязан суметь их принять (GOTCHAS M142).
    // Android: DROP INDEX IF EXISTS через execSQL бросает SQLiteException, если индекс
    // не существует — проверяем через sqlite_master перед удалением.
    const indexExists = sqlite.prepare(
      `SELECT 1 FROM sqlite_master WHERE type='index' AND name='erp_engine_assembly_bom_engine_version_uq'`,
    ).get();
    if (indexExists) {
      sqlite.exec(`DROP INDEX erp_engine_assembly_bom_engine_version_uq;`);
    }
  }

  // erp_engine_cards.engine_kind / erp_counterparties.engine_kind — ручной вид двигателя
  // (миграция сервера 0133): 'military' | 'civil' | '' (вид был и его сняли оператором) |
  // null (вида не было). Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит
  // pull.
  //
  // Почему ALTER, а не только CREATE TABLE выше: эти таблицы создаёт drizzle-цепочка
  // (0027/0032), а CREATE TABLE IF NOT EXISTS на уже существующей таблице ничего не меняет.
  // Свежая установка идёт мимо версионной цепочки (ClientSchemaVersion базлайнится сразу),
  // поэтому колонку доводим здесь — под проверкой наличия: ALTER TABLE ADD COLUMN в SQLite
  // не умеет IF NOT EXISTS, а повторный ALTER уронил бы транзакцию миграции.
  for (const table of ['erp_engine_cards', 'erp_counterparties'] as const) {
    if (!hasTable(table)) continue;
    if (!columnNames(table).has('engine_kind')) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN engine_kind text;`);
    }
  }

  // erp_engine_cards.nomenclature_id / product_type / work_kind — карточка продукции
  // (заказ владельца 17.12.2026, миграция сервера 0148): позиция номенклатуры
  // экземпляра (марка/деталь/изделие), вид экземпляра
  // ('engine'|'product'|'part') и вид работ ('repair'|'manufacturing').
  // Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
  //
  // ALTER, а не только CREATE TABLE выше: таблицу создаёт drizzle-цепочка
  // (0032), а CREATE TABLE IF NOT EXISTS на уже существующей таблице ничего не
  // меняет. ALTER TABLE ADD COLUMN в SQLite не умеет IF NOT EXISTS, поэтому
  // колонки добиваем под проверкой наличия.
  if (hasTable('erp_engine_cards')) {
    const cols = columnNames('erp_engine_cards');
    if (!cols.has('nomenclature_id')) {
      sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN nomenclature_id text;`);
    }
    if (!cols.has('product_type')) {
      sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN product_type text;`);
    }
    if (!cols.has('work_kind')) {
      sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN work_kind text;`);
    }
    if (!cols.has('product_name')) {
      sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN product_name text;`);
    }
    // B6.2-1b: вложения карточки (миграция сервера 0179) — JSON-текст списков FileRef.
    for (const column of ['attachments_json', 'passport_attachments_json', 'reclamation_attachments_json']) {
      if (!cols.has(column)) {
        sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN ${column} text;`);
      }
    }
  }

  // B6.2-1b-iii: строгие колонки договора (миграция сервера 0180, бэкфилл из EAV).
  // ALTER, а не только CREATE TABLE выше: у живых реплик таблица уже существует.
  if (hasTable('erp_contracts')) {
    const cols = columnNames('erp_contracts');
    if (!cols.has('status')) {
      sqlite.exec(`ALTER TABLE erp_contracts ADD COLUMN status text;`);
    }
    if (!cols.has('engine_count_total')) {
      sqlite.exec(`ALTER TABLE erp_contracts ADD COLUMN engine_count_total integer;`);
    }
    if (!cols.has('contract_amount_rub')) {
      sqlite.exec(`ALTER TABLE erp_contracts ADD COLUMN contract_amount_rub integer;`);
    }
  }

  // erp_part_instances.lot_id — ярлык номерного экземпляра внутри партии
  // (решение владельца 25.12.2026, миграция сервера 0160). Колонка nullable.
  if (hasTable('erp_part_instances')) {
    if (!columnNames('erp_part_instances').has('lot_id')) {
      sqlite.exec(`ALTER TABLE erp_part_instances ADD COLUMN lot_id text;`);
    }
    sqlite.exec(`CREATE INDEX IF NOT EXISTS erp_part_instances_lot_idx ON erp_part_instances(lot_id);`);
  }

  // erp_production_program_rows.operator_note — ручная отметка оператора на строке
  // плана (миграция сервера 0135, промты КАРМАНА #48/#49): признак 'attention',
  // null — отметки нет. Nullable — ровно как на сервере, иначе checkReplicaStrictness
  // уронит pull.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана
  // без этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего
  // не меняет. Шаг 15→16 версионной цепочки (clientSchemaMigrations) догоняет
  // живых клиентов; здесь — страховка для тех, кто идёт мимо цепочки.
  if (hasTable('erp_production_program_rows') && !columnNames('erp_production_program_rows').has('operator_note')) {
    sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN operator_note text;`);
  }

  // erp_production_program_rows.nomenclature_id / nomenclature_name — позиция
  // номенклатуры (деталь) в строке плана (миграция сервера 0143, промт КАРМАНА
  // #876, п.13). null — строка про двигателя, как у всех старых строк.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана
  // без этих колонок, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего
  // не меняет. Шаг 17→18 версионной цепочки (clientSchemaMigrations) догоняет
  // живых клиентов; здесь — страховка для тех, кто идёт мимо цепочки.
  if (hasTable('erp_production_program_rows')) {
    const columns = columnNames('erp_production_program_rows');
    if (!columns.has('nomenclature_id')) {
      sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_id text;`);
    }
    if (!columns.has('nomenclature_name')) {
      sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_name text NOT NULL DEFAULT '';`);
    }
  }

  // erp_production_program_rows.product_id / product_name / product_number — карточка
  // изделия в строке плана (миграция сервера 0146, заказ владельца 09.12.2026):
  // третий вид позиции готовой продукции. null — строка про двигателя или
  // деталь, как у всех старых строк.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана
  // без этих колонок, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего
  // не меняет. Здесь — страховка для тех, кто идёт мимо версионной цепочки.
  if (hasTable('erp_production_program_rows')) {
    const columns = columnNames('erp_production_program_rows');
    if (!columns.has('product_id')) {
      sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN product_id text;`);
    }
    if (!columns.has('product_name')) {
      sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN product_name text NOT NULL DEFAULT '';`);
    }
    if (!columns.has('product_number')) {
      sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN product_number text NOT NULL DEFAULT '';`);
    }
  }

  // erp_production_program_rows.carried_from — пометка переноса строки на
  // следующую половину месяца (миграция сервера 0165): подпись периода, из
  // которого строку перенесли; пусто — строка не переносилась.
  if (hasTable('erp_production_program_rows') && !columnNames('erp_production_program_rows').has('carried_from')) {
    sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN carried_from text NOT NULL DEFAULT '';`);
  }

  // erp_production_programs.workshop_id — связь программы с цехом по id справочника
  // `directory_workshops` (миграция сервера 0140, владелец 24.11.2026: «цех должен
  // выбираться из базы»). Nullable — ровно как на сервере, иначе checkReplicaStrictness
  // уронит pull.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана без
  // этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 16→17 версионной цепочки (clientSchemaMigrations) догоняет живых
  // клиентов; здесь — страховка для тех, кто идёт мимо цепочки.
  if (hasTable('erp_production_programs') && !columnNames('erp_production_programs').has('workshop_id')) {
    sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN workshop_id text;`);
  }

  // erp_production_programs.signature_template_id — ссылка на шаблон подписей ПП,
  // из которого взят состав (промт КАРМАНА #120). Nullable — ровно как на сервере,
  // иначе checkReplicaStrictness уронит pull.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана без
  // этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 17→18 версионной цепочки (clientSchemaMigrations) догоняет живых
  // клиентов; здесь — страховка для тех, кто идёт мимо цепочки.
  if (hasTable('erp_production_programs') && !columnNames('erp_production_programs').has('signature_template_id')) {
    sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN signature_template_id text;`);
  }

  // erp_production_programs.attachments — фото и документы программы (заказ
  // владельца 04.12.2026): перечень файлов JSON-текстом. Nullable — ровно как на
  // сервере, иначе checkReplicaStrictness уронит pull.
  //
  // Почему ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана без
  // этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 19→20 версионной цепочки (clientSchemaMigrations) догоняет живых
  // клиентов; здесь — страховка для тех, кто идёт мимо цепочки.
  if (hasTable('erp_production_programs') && !columnNames('erp_production_programs').has('attachments')) {
    sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN attachments text;`);
  }

  // erp_engine_reclamations.contract_id / customer_id — свой договор и контрагент у
  // каждого заезда по рекламации (миграция сервера 0136, промты КАРМАНА #42/#43).
  // Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
  // ALTER, а не только CREATE TABLE выше: долгоживущая БД парка создана без этих
  // колонок, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не меняет.
  if (hasTable('erp_engine_reclamations')) {
    const cols = columnNames('erp_engine_reclamations');
    if (!cols.has('contract_id')) sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN contract_id text;`);
    if (!cols.has('customer_id')) sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN customer_id text;`);
    // Накладные заезда (миграция сервера 0137): номер накладной прихода и отгрузки —
    // по заезду, а не по карточке.
    if (!cols.has('arrival_invoice')) sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN arrival_invoice text;`);
    if (!cols.has('shipment_invoice')) sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN shipment_invoice text;`);
  }

  // erp_nomenclature.directory_kind / directory_ref_id — добавлены через clientSchemaMigrations 7->8.
  if (hasTable('erp_nomenclature')) {
    const cols = columnNames('erp_nomenclature');
    if (!cols.has('directory_kind')) {
      sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN directory_kind text;`);
    }
    if (!cols.has('directory_ref_id')) {
      sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN directory_ref_id text;`);
    }
    // parent_nomenclature_id — обобщённая позиция (шаг 12→13); здесь дубль для баз, минующих цепочку.
    if (!cols.has('parent_nomenclature_id')) {
      sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN parent_nomenclature_id text;`);
    }
    // certificate — сертификат позиции (миграция сервера 0127): «свой сертификат», вид СИЗ.
    if (!cols.has('certificate')) {
      sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN certificate text;`);
    }
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_nomenclature_directory_kind_idx ON erp_nomenclature(directory_kind);`,
    );
    // Индекс родителя шаг 12→13 ставит, а свежая установка идёт мимо цепочки — дубль здесь.
    sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_nomenclature_parent_idx ON erp_nomenclature(parent_nomenclature_id);`,
    );
  }

  // Ежесекундная проба COUNT по sync_status (SyncManager.localWatchTick) full-scan'ила
  // таблицы реплики без индекса — поймано живьём 02.10.2026: erp_engine_inventory_lines
  // давал 400+мс на каждый тик у всего парка, а better-sqlite3 синхронный, то есть main
  // стоял. Перечислением не покрыть — новые таблицы снова приедут без индекса; идём по
  // факту: всем таблицам с колонкой sync_status. Имена те же, что давались вручную
  // раньше, — существующие индексы переиспользуются, а не дублируются. Стоит последним:
  // выше есть пересборки таблиц (erp_engine_assembly_bom), которые сносят индексы.
  const syncStatusTables = (
    sqlite.prepare(
      `SELECT m.name AS name FROM sqlite_master m WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name='sync_status') ORDER BY m.name`,
    ).all() as Array<{ name: string }>
  ).map((r) => String(r.name));
  for (const table of syncStatusTables) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) continue;
    sqlite.exec(`CREATE INDEX IF NOT EXISTS ${table}_sync_status_idx ON ${table}(sync_status);`);
  }
}
