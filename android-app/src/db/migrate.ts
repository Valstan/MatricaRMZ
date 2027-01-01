// Async-порт безусловного шага миграции клиента
// (electron-app/src/main/database/migrate.ts) поверх AsyncSqlite.
// Логика и комментарии — источник в electron-app; при правках там не забыть сюда
// (и наоборот). Порт 1:1, отличается только await-стилем обращений к БД.

import type { AsyncSqlite } from './asyncSqlite.js';
import { applyDrizzleChain } from './migrations/drizzleChain.js';

export async function migrateSqliteAsync(sqlite: AsyncSqlite): Promise<void> {
  await applyDrizzleChain(sqlite);
  await ensureClientSchemaParity(sqlite);
  await purgeLeakedCredentialAttributes(sqlite);
  // VACUUM не запускаем автоматически — это дорого. Только при обслуживании.
  await sqlite.exec('PRAGMA optimize;');
}

async function hasTable(sqlite: AsyncSqlite, name: string): Promise<boolean> {
  const row = await sqlite.get(`SELECT 1 AS one FROM sqlite_master WHERE type='table' AND name=?`, [name]);
  return !!row;
}

// security-hardening-2026-06 H1-B*: чистка утёкших employee `password_hash`
// (см. оригинал в electron-app — идемпотентно, гоняется на каждом старте).
export async function purgeLeakedCredentialAttributes(sqlite: AsyncSqlite): Promise<void> {
  if (!(await hasTable(sqlite, 'attribute_values')) || !(await hasTable(sqlite, 'attribute_defs'))) return;
  await sqlite.exec(
    `DELETE FROM attribute_values WHERE attribute_def_id IN (SELECT id FROM attribute_defs WHERE code = 'password_hash');`,
  );
}

// Идемпотентная доводка схемы, продублированная из version-chained
// clientSchemaMigrations в безусловный путь (историю см. в electron-app/migrate.ts).
export async function ensureClientSchemaParity(sqlite: AsyncSqlite): Promise<void> {
  const columnNames = async (table: string): Promise<Set<string>> => {
    const rows = await sqlite.all<{ name: string }>(`PRAGMA table_info(${JSON.stringify(table)})`);
    return new Set(rows.map((c) => c.name));
  };

  // notes.reminders_json — точки напоминания заметки (их может быть несколько).
  // Зеркало блока из electron-app/migrate.ts: таблица приходит из drizzle 0004, а
  // колонка добавлена позже, и свежая БД базлайнит ClientSchemaVersion мимо
  // version-chained мигратора — колонку доводим здесь.
  if ((await hasTable(sqlite, 'notes')) && !(await columnNames('notes')).has('reminders_json')) {
    await sqlite.exec(`ALTER TABLE notes ADD COLUMN reminders_json text;`);
  }

  // operations.visit_id — заезд операции (этап A, миграция 0153): аддитивная колонка;
  // старые реплики получают её пустой, visit_id проставит клиентский помощник / сервер.
  if ((await hasTable(sqlite, 'operations')) && !(await columnNames('operations')).has('visit_id')) {
    await sqlite.exec(`ALTER TABLE operations ADD COLUMN visit_id text;`);
  }
  if (await hasTable(sqlite, 'operations')) {
    await sqlite.exec(`CREATE INDEX IF NOT EXISTS operations_visit_idx ON operations(visit_id);`);
  }

  // warehouse_command_outbox — локальный outbox, добавлен через clientSchemaMigrations 6->7.
  await sqlite.exec(`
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

  // card_drafts — синкаемая таблица черновиков/recovery (Phase 3).
  await sqlite.exec(`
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

  // ai_chat_requests — синкаемая таблица асинхронного AI-чата.
  await sqlite.exec(`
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
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущие БД миновали
  // drizzle-цепочку, колонку доводит PRAGMA-проверка + ALTER.
  if ((await columnNames('ai_chat_requests')).has('answer_source') === false) {
    await sqlite.exec(`ALTER TABLE ai_chat_requests ADD COLUMN answer_source text;`);
  }

  // users / user_section_access — реплика аккаунтов и доступов по разделам (B3/R3).
  // Зеркало electron-app/src/main/database/migrate.ts: дампы sqlite_master свежей
  // БД по обоим путям сверяет drizzleChain.test.ts.
  await sqlite.exec(`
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

  // erp_counterparties / erp_contracts / directory_engine_brands — реплики словарных
  // зеркал (pull-only, план sync-mirror-dictionaries-2026-10).
  // Зеркало electron-app/src/main/database/migrate.ts: дампы sqlite_master свежей
  // БД по обоим путям сверяет drizzleChain.test.ts.
  //
  // Прототипная 0006 создавала одноимённые erp_counterparties/erp_contracts другой формы
  // (0021 их не сносила). Сносим только прототип (маркер — колонка `code`, которой нет
  // в каноне), живую реплику не трогаем: parity гоняется на каждом старте.
  for (const table of ['erp_counterparties', 'erp_contracts'] as const) {
    if ((await hasTable(sqlite, table)) && (await columnNames(table)).has('code')) {
      await sqlite.exec(`DROP TABLE IF EXISTS ${table};`);
    }
  }
  await sqlite.exec(`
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
    -- Принадлежность «ремфонд или заказ» выводится из contract_id (null ⇒ ремфонд).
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

    -- Кладовщик, фаза 2 (0110/0035): новые таблицы (зеркало electron-app/migrate.ts).
    -- Условная доводка долгоживущих БД — JS-блоком после закрытия этого exec.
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
    -- Конец блока фазы 2. Условная доводка (ADD COLUMN, снос старого индекса,
    -- пересборка entries) — JS-блоком после закрытия этого exec.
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
  `);

  // directory_services — поля карточки услуги (B5a-2 часть 1, серверная миграция 0166).
  // Зеркало блока из electron-app/migrate.ts: долгоживущие БД получают колонки ALTER'ом
  // под проверкой наличия (SQLite не знает ADD COLUMN IF NOT EXISTS).
  if (await hasTable(sqlite, 'directory_services')) {
    const serviceCols = await columnNames('directory_services');
    if (!serviceCols.has('description')) {
      await sqlite.exec(`ALTER TABLE directory_services ADD COLUMN description text;`);
    }
    if (!serviceCols.has('unit')) {
      await sqlite.exec(`ALTER TABLE directory_services ADD COLUMN unit text;`);
    }
    if (!serviceCols.has('price')) {
      await sqlite.exec(`ALTER TABLE directory_services ADD COLUMN price real;`);
    }
    if (!serviceCols.has('engine_brand_ids_json')) {
      await sqlite.exec(`ALTER TABLE directory_services ADD COLUMN engine_brand_ids_json text;`);
    }
  }

  // Кладовщик, фаза 2 (0110/0035): условная доводка долгоживущих БД
  // (зеркало electron-app/src/main/database/migrate.ts).
  if (await hasTable(sqlite, 'ppe_norm_sets')) {
    const ppeCols = await columnNames('ppe_norm_sets');
    if (!ppeCols.has('gender')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN gender text;`);
    }
    if (!ppeCols.has('season')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN season text;`);
    }
    if (!ppeCols.has('is_duty')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN is_duty integer NOT NULL DEFAULT 0;`);
    }
    // DROP INDEX IF EXISTS через execSQL бросает, если индекса нет, — проверяем
    // через sqlite_master (тот же приём, что ниже у engine_version_uq).
    const oldPostIdx = await sqlite.get(
      `SELECT 1 AS one FROM sqlite_master WHERE type='index' AND name='ppe_norm_sets_post_idx'`,
    );
    if (oldPostIdx) {
      await sqlite.exec(`DROP INDEX ppe_norm_sets_post_idx;`);
    }
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS ppe_norm_sets_post_gender_season_idx ON ppe_norm_sets(post_title, gender, season, valid_from);`,
    );
    // Приказ о СИЗ: привязка набора к профессии приказа и подпись источника.
    if (!ppeCols.has('occupation_id')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN occupation_id text;`);
    }
    if (!ppeCols.has('source_kind')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN source_kind text;`);
    }
    if (!ppeCols.has('source_label')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN source_label text;`);
    }
    // Вид набора (миграция 0131): 'workwear' — спецодежда, 'soap' — мыло.
    if (!ppeCols.has('kind')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_sets ADD COLUMN kind text NOT NULL DEFAULT 'workwear';`);
    }
  }
  // Торговое наименование и сертификат позиции набора (миграция 0132) — те же
  // колонки, что в Electron-клиенте: сторож сверяет схемы двух реплик.
  if (await hasTable(sqlite, 'ppe_norm_line_specs')) {
    const specCols = await columnNames('ppe_norm_line_specs');
    if (!specCols.has('trade_name')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_line_specs ADD COLUMN trade_name text;`);
    }
    if (!specCols.has('certificate')) {
      await sqlite.exec(`ALTER TABLE ppe_norm_line_specs ADD COLUMN certificate text;`);
    }
  }
  // Вид карточки выдачи (миграция 0131): у сотрудника может быть две открытые
  // карточки — по спецодежде и по мылу, — поэтому уникальный индекс уезжает на
  // пару (employee_id, kind). Прежний индекс (employee_id) запрещал вторую карточку
  // вообще, и снос его — часть перехода: без сноса «карточка мыла» не открылась бы.
  if (await hasTable(sqlite, 'ppe_issue_cards')) {
    const cardCols = await columnNames('ppe_issue_cards');
    if (!cardCols.has('kind')) {
      await sqlite.exec(`ALTER TABLE ppe_issue_cards ADD COLUMN kind text NOT NULL DEFAULT 'workwear';`);
    }
    const oldOpenUq = await sqlite.get(
      `SELECT 1 AS one FROM sqlite_master WHERE type='index' AND name='ppe_issue_cards_employee_open_uq'`,
    );
    if (oldOpenUq) {
      await sqlite.exec(`DROP INDEX ppe_issue_cards_employee_open_uq;`);
    }
    await sqlite.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ppe_issue_cards_employee_kind_open_uq ON ppe_issue_cards(employee_id, kind) WHERE closed_at IS NULL AND deleted_at IS NULL;`,
    );
  }
  // Приказ о СИЗ: wear_months стал nullable (норма «до износа» срока не имеет), а у
  // строки появились «приказная» ссылка, единица измерения и форма срока.
  // ALTER не умеет снять NOT NULL → пересборка таблицы тем же составом колонок
  // (срабатывает один раз: после пересборки PRAGMA видит nullable).
  if (await hasTable(sqlite, 'ppe_norm_lines')) {
    const lineInfo = await sqlite.all<{ name: string; notnull: number }>(`PRAGMA table_info(ppe_norm_lines)`);
    const wearCol = lineInfo.find((c) => c.name === 'wear_months');
    if (wearCol && Number(wearCol.notnull) === 1) {
      await sqlite.exec(`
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
      const lineCols = await columnNames('ppe_norm_lines');
      if (!lineCols.has('spec_id')) {
        await sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN spec_id text;`);
      }
      if (!lineCols.has('unit')) {
        await sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN unit text;`);
      }
      if (!lineCols.has('wear_kind')) {
        await sqlite.exec(`ALTER TABLE ppe_norm_lines ADD COLUMN wear_kind text;`);
      }
    }
  }
  // Личная карточка СИЗ: ФИО по частям, подразделение и должность (форма приложения №3).
  if (await hasTable(sqlite, 'ppe_employee_cards')) {
    const cardCols = await columnNames('ppe_employee_cards');
    if (!cardCols.has('last_name')) {
      await sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN last_name text;`);
    }
    if (!cardCols.has('first_name')) {
      await sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN first_name text;`);
    }
    if (!cardCols.has('middle_name')) {
      await sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN middle_name text;`);
    }
    if (!cardCols.has('department_name')) {
      await sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN department_name text;`);
    }
    if (!cardCols.has('post_title')) {
      await sqlite.exec(`ALTER TABLE ppe_employee_cards ADD COLUMN post_title text;`);
    }
  }
  // ppe_issue_entries.document_id nullable с 0110 — пересборка тем же составом
  // колонок (зеркало десктопа; срабатывает один раз).
  if (await hasTable(sqlite, 'ppe_issue_entries')) {
    const entryInfo = await sqlite.all<{ name: string; notnull: number }>(`PRAGMA table_info(ppe_issue_entries)`);
    const entryDocumentCol = entryInfo.find((c) => c.name === 'document_id');
    if (entryDocumentCol && Number(entryDocumentCol.notnull) === 1) {
      const entryCols = entryInfo.map((c) => c.name).join(', ');
      await sqlite.exec(`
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
      INSERT INTO ppe_issue_entries_new (${entryCols}) SELECT ${entryCols} FROM ppe_issue_entries;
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
  // процент износа. Зеркало electron-app/src/main/database/migrate.ts: те же три
  // nullable-колонки ALTER'ом, ПОСЛЕ пересборки выше (пересборка копирует состав
  // старой таблицы, и колонка, добавленная до неё, в новую таблицу не попала бы).
  if (await hasTable(sqlite, 'ppe_issue_entries')) {
    const entryCols = await columnNames('ppe_issue_entries');
    if (!entryCols.has('returned_at')) {
      await sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN returned_at integer;`);
    }
    if (!entryCols.has('returned_by')) {
      await sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN returned_by text;`);
    }
    if (!entryCols.has('wear_percent')) {
      await sqlite.exec(`ALTER TABLE ppe_issue_entries ADD COLUMN wear_percent integer;`);
    }
  }

  // Сотрудники СИЗ (0111/PR-6): erp_employee_cards вошла в sync-контракт зеркалом
  // (server-write / pull-only). Таблица приходит из drizzle-цепочки, а sync-хвоста в ней
  // нет — доводим здесь (зеркало десктопа; парити свежей схемы держит drizzleChain.test).
  if (await hasTable(sqlite, 'erp_employee_cards')) {
    const empCols = await columnNames('erp_employee_cards');
    if (!empCols.has('last_server_seq')) {
      await sqlite.exec(`ALTER TABLE erp_employee_cards ADD COLUMN last_server_seq integer;`);
    }
    if (!empCols.has('sync_status')) {
      await sqlite.exec(`ALTER TABLE erp_employee_cards ADD COLUMN sync_status text NOT NULL DEFAULT 'synced';`);
    }
    // Табельный номер в реплике уникален среди ЖИВЫХ карточек — так же, как на
    // сервере (миграция 0123: индекс частичный, `WHERE deleted_at IS NULL`).
    // Обычный уникальный индекс (drizzle 0006) держал номер и у удалённых строк:
    // зеркало привозило удалённую карточку с номером и живую с тем же номером —
    // апсерт падал на «UNIQUE constraint failed». Асинхронный порт шапки
    // electron-app/src/main/database/migrate.ts (правки — туда и сюда).
    const idx = await sqlite.get<{ sql?: string | null }>(
      `SELECT sql FROM sqlite_master WHERE type='index' AND name='erp_employee_cards_personnel_no_uq'`,
    );
    const aliveOnly = !!idx?.sql && /where\s+deleted_at\s+is\s+null/i.test(idx.sql);
    if (!aliveOnly) {
      try {
        await sqlite.exec(`DROP INDEX IF EXISTS erp_employee_cards_personnel_no_uq;`);
        await sqlite.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS erp_employee_cards_personnel_no_uq ON erp_employee_cards(personnel_no) WHERE deleted_at IS NULL;`,
        );
      } catch {
        // Старт не роняем: дубль номера среди живых строк — обычный индекс.
        await sqlite.exec(
          `CREATE INDEX IF NOT EXISTS erp_employee_cards_personnel_no_idx ON erp_employee_cards(personnel_no);`,
        );
      }
    }
  }

  // erp_engine_cards.engine_kind / erp_counterparties.engine_kind — ручной вид двигателя
  // (миграция сервера 0133): 'military' | 'civil' | '' (вид был и его сняли оператором) |
  // null (вида не было). Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит
  // pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: эти таблицы создаёт drizzle-цепочка
  // (0027/0032), а CREATE TABLE IF NOT EXISTS на уже существующей таблице ничего не меняет.
  // Свежая установка идёт мимо версионной цепочки (ClientSchemaVersion базлайнится сразу),
  // поэтому колонку доводим здесь — под проверкой наличия: ALTER TABLE ADD COLUMN в SQLite
  // не умеет IF NOT EXISTS, а повторный ALTER уронил бы транзакцию миграции.
  for (const table of ['erp_engine_cards', 'erp_counterparties'] as const) {
    if (!(await hasTable(sqlite, table))) continue;
    if (!(await columnNames(table)).has('engine_kind')) {
      await sqlite.exec(`ALTER TABLE ${table} ADD COLUMN engine_kind text;`);
    }
  }

  // erp_engine_cards.nomenclature_id / product_type / work_kind — карточка продукции
  // (заказ владельца 17.12.2026, миграция сервера 0148): позиция номенклатуры
  // экземпляра (марка/деталь/изделие), вид экземпляра
  // ('engine'|'product'|'part') и вид работ ('repair'|'manufacturing').
  // Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: ALTER под проверкой
  // наличия (в SQLite нет IF NOT EXISTS).
  if (await hasTable(sqlite, 'erp_engine_cards')) {
    const cols = await columnNames('erp_engine_cards');
    if (!cols.has('nomenclature_id')) {
      await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN nomenclature_id text;`);
    }
    if (!cols.has('product_type')) {
      await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN product_type text;`);
    }
    if (!cols.has('work_kind')) {
      await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN work_kind text;`);
    }
    if (!cols.has('product_name')) {
      await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN product_name text;`);
    }
    // B6.2-1b: вложения карточки (миграция сервера 0179) — JSON-текст списков FileRef.
    for (const column of ['attachments_json', 'passport_attachments_json', 'reclamation_attachments_json']) {
      if (!cols.has(column)) {
        await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN ${column} text;`);
      }
    }
  }

  // B6.2-1b-iii: строгие колонки договора (миграция сервера 0180, бэкфилл из EAV).
  if (await hasTable(sqlite, 'erp_contracts')) {
    const cols = await columnNames('erp_contracts');
    for (const [column, type] of [
      ['status', 'text'],
      ['engine_count_total', 'integer'],
      ['contract_amount_rub', 'integer'],
    ] as const) {
      if (!cols.has(column)) {
        await sqlite.exec(`ALTER TABLE erp_contracts ADD COLUMN ${column} ${type};`);
      }
    }
  }

  // erp_part_instances.lot_id — ярлык номерного экземпляра внутри партии
  // (решение владельца 25.12.2026, миграция сервера 0160). Колонка nullable.
  if (await hasTable(sqlite, 'erp_part_instances')) {
    if (!(await columnNames('erp_part_instances')).has('lot_id')) {
      await sqlite.exec(`ALTER TABLE erp_part_instances ADD COLUMN lot_id text;`);
    }
    await sqlite.exec(`CREATE INDEX IF NOT EXISTS erp_part_instances_lot_idx ON erp_part_instances(lot_id);`);
  }

  // erp_production_program_rows.operator_note — ручная отметка оператора на строке
  // плана (миграция сервера 0135, промты КАРМАНА #48/#49): признак 'attention',
  // null — отметки нет. Nullable — ровно как на сервере, иначе checkReplicaStrictness
  // уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета
  // создана без этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице
  // ничего не меняет. Шаг 15→16 версионной цепочки догоняет живых клиентов;
  // здесь — страховка для тех, кто идёт мимо цепочки.
  if (await hasTable(sqlite, 'erp_production_program_rows')) {
    if (!(await columnNames('erp_production_program_rows')).has('operator_note')) {
      await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN operator_note text;`);
    }
  }

  // erp_production_program_rows.nomenclature_id / nomenclature_name — позиция
  // номенклатуры (деталь) в строке плана (миграция сервера 0143, промт КАРМАНА
  // #876, п.13). null — строка про двигателя, как у всех старых строк.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета
  // создана без этих колонок, а CREATE TABLE IF NOT EXISTS на существующей таблице
  // ничего не меняет. Шаг 17→18 версионной цепочки догоняет живых клиентов;
  // здесь — страховка для тех, кто идёт мимо цепочки.
  if (await hasTable(sqlite, 'erp_production_program_rows')) {
    const columns = await columnNames('erp_production_program_rows');
    if (!columns.has('nomenclature_id')) {
      await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_id text;`);
    }
    if (!columns.has('nomenclature_name')) {
      await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_name text NOT NULL DEFAULT '';`);
    }
  }

  // erp_production_program_rows.carried_from — пометка переноса строки на
  // следующую половину месяца (миграция сервера 0165): подпись периода, из
  // которого строку перенесли; пусто — строка не переносилась.
  if (await hasTable(sqlite, 'erp_production_program_rows')) {
    if (!(await columnNames('erp_production_program_rows')).has('carried_from')) {
      await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN carried_from text NOT NULL DEFAULT '';`);
    }
  }

  // erp_production_programs.workshop_id — связь программы с цехом по id справочника
  // `directory_workshops` (миграция сервера 0140, владелец 24.11.2026: «цех должен
  // выбираться из базы»). Nullable — ровно как на сервере, иначе checkReplicaStrictness
  // уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета создана
  // без этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 16→17 версионной цепочки догоняет живых клиентов; здесь — страховка
  // для тех, кто идёт мимо цепочки.
  if (await hasTable(sqlite, 'erp_production_programs')) {
    if (!(await columnNames('erp_production_programs')).has('workshop_id')) {
      await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN workshop_id text;`);
    }
  }

  // erp_production_programs.signature_template_id — ссылка на шаблон подписей ПП,
  // из которого взят состав (промт КАРМАНА #120). Nullable — ровно как на сервере,
  // иначе checkReplicaStrictness уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета создана
  // без этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 17→18 версионной цепочки догоняет живых клиентов; здесь — страховка
  // для тех, кто идёт мимо цепочки.
  if (await hasTable(sqlite, 'erp_production_programs')) {
    if (!(await columnNames('erp_production_programs')).has('signature_template_id')) {
      await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN signature_template_id text;`);
    }
  }

  // erp_production_programs.attachments — фото и документы программы (заказ
  // владельца 04.12.2026): перечень файлов JSON-текстом. Nullable — ровно как на
  // сервере, иначе checkReplicaStrictness уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета создана
  // без этой колонки, а CREATE TABLE IF NOT EXISTS на существующей таблице ничего не
  // меняет. Шаг 19→20 версионной цепочки догоняет живых клиентов; здесь — страховка
  // для тех, кто идёт мимо цепочки.
  if (await hasTable(sqlite, 'erp_production_programs')) {
    if (!(await columnNames('erp_production_programs')).has('attachments')) {
      await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN attachments text;`);
    }
  }

  // erp_engine_reclamations.contract_id / customer_id — свой договор и контрагент у
  // каждого заезда по рекламации (миграция сервера 0136, промты КАРМАНА #42/#43).
  // Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
  //
  // Зеркало electron-app/src/main/database/migrate.ts: долгоживущая БД планшета
  // создана без этих колонок, а CREATE TABLE IF NOT EXISTS на существующей таблице
  // ничего не меняет.
  if (await hasTable(sqlite, 'erp_engine_reclamations')) {
    const cols = await columnNames('erp_engine_reclamations');
    if (!cols.has('contract_id')) {
      await sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN contract_id text;`);
    }
    if (!cols.has('customer_id')) {
      await sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN customer_id text;`);
    }
    // Накладные заезда (миграция сервера 0137): номер накладной прихода и отгрузки —
    // по заезду, а не по карточке.
    if (!cols.has('arrival_invoice')) {
      await sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN arrival_invoice text;`);
    }
    if (!cols.has('shipment_invoice')) {
      await sqlite.exec(`ALTER TABLE erp_engine_reclamations ADD COLUMN shipment_invoice text;`);
    }
  }

  // erp_document_lines.nomenclature_id — добавлен через clientSchemaMigrations 3->4.
  if (await hasTable(sqlite, 'erp_document_lines')) {
    if (!(await columnNames('erp_document_lines')).has('nomenclature_id')) {
      await sqlite.exec(`ALTER TABLE erp_document_lines ADD COLUMN nomenclature_id text;`);
    }
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_document_lines_nomenclature_idx ON erp_document_lines(nomenclature_id);`,
    );
  }

  // Версии строк списка деталей (какие акты пересобирать в списке двигателей): покрывающий
  // индекс снимает чтение строки целиком на каждый акт (замер 30.10.2026: 827 → 98 мс).
  if (await hasTable(sqlite, 'erp_engine_inventory_lines')) {
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_operation_version_idx ON erp_engine_inventory_lines(operation_id, deleted_at, updated_at);`,
    );
    // Агрегат флагов акта (акт начат / есть вердикт) — index-only по покрывающему индексу
    // (замер 30.10.2026, 382 тыс. строк: 1.0 с построчно → 0.06–0.08 с).
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_engine_inventory_lines_flag_cover_idx ON erp_engine_inventory_lines(operation_id, deleted_at, present, scrap_qty, replace_qty);`,
    );
  }

  // erp_engine_assembly_bom.engine_nomenclature_id — снятие ошибочного NOT NULL
  // пересборкой таблицы (историю см. в electron-app/migrate.ts).
  if (await hasTable(sqlite, 'erp_engine_assembly_bom')) {
    const info = await sqlite.all<{ name: string; notnull: number }>(`PRAGMA table_info(erp_engine_assembly_bom)`);
    const engineCol = info.find((c) => c.name === 'engine_nomenclature_id');
    if (engineCol && Number(engineCol.notnull) === 1) {
      const cols = info.map((c) => c.name).join(', ');
      await sqlite.exec(`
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

    // Зеркало правки десктопа (electron-app/src/main/database/migrate.ts): пары
    // (engine_nomenclature_id, version) на сервере НЕ уникальны — в PG такого ограничения
    // нет вообще, колонка устарела. Клиентский UNIQUE делал законные серверные строки
    // непринимаемыми, и pull падал целиком у всего парка (инцидент 18.09.2026, GOTCHAS M142).
    // Android: DROP INDEX IF EXISTS через execSQL бросает SQLiteException, если индекс
    // не существует — проверяем через sqlite_master перед удалением.
    const indexExists = await sqlite.get(
      `SELECT 1 AS one FROM sqlite_master WHERE type='index' AND name='erp_engine_assembly_bom_engine_version_uq'`,
    );
    if (indexExists) {
      await sqlite.exec(`DROP INDEX erp_engine_assembly_bom_engine_version_uq;`);
    }
  }

  // erp_nomenclature.directory_kind / directory_ref_id — clientSchemaMigrations 7->8.
  if (await hasTable(sqlite, 'erp_nomenclature')) {
    const cols = await columnNames('erp_nomenclature');
    if (!cols.has('directory_kind')) {
      await sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN directory_kind text;`);
    }
    if (!cols.has('directory_ref_id')) {
      await sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN directory_ref_id text;`);
    }
    // parent_nomenclature_id — обобщённая позиция (шаг 12→13); здесь дубль для баз, минующих цепочку.
    if (!cols.has('parent_nomenclature_id')) {
      await sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN parent_nomenclature_id text;`);
    }
    // certificate — сертификат позиции (миграция сервера 0127): «свой сертификат», вид СИЗ.
    if (!cols.has('certificate')) {
      await sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN certificate text;`);
    }
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_nomenclature_directory_kind_idx ON erp_nomenclature(directory_kind);`,
    );
    // Индекс родителя шаг 12→13 ставит, а свежая установка идёт мимо цепочки — дубль здесь.
    await sqlite.exec(
      `CREATE INDEX IF NOT EXISTS erp_nomenclature_parent_idx ON erp_nomenclature(parent_nomenclature_id);`,
    );
  }

  // Зеркало electron-app/src/main/database/migrate.ts: ежесекундная проба COUNT по
  // sync_status full-scan'ила таблицы реплики без индекса (живой прод 02.10.2026:
  // erp_engine_inventory_lines — 400+мс на каждый тик). Проход по факту — всем таблицам
  // с колонкой sync_status, а не перечислением вручную.
  const syncTables = await sqlite.all<{ name: string }>(
    `SELECT m.name AS name FROM sqlite_master m WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name='sync_status') ORDER BY m.name`,
  );
  for (const row of syncTables) {
    const table = String(row?.name ?? '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) continue;
    await sqlite.exec(`CREATE INDEX IF NOT EXISTS ${table}_sync_status_idx ON ${table}(sync_status);`);
  }
}
