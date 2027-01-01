import { z } from 'zod';
import { SyncTableName } from './tables.js';
import { PRODUCT_CARD_TYPES, PRODUCT_WORK_KINDS } from '../domain/productCard.js';
import {
  erpEngineInstanceRowSchema,
  erpEngineAssemblyBomLineRowSchema,
  erpEngineAssemblyBomRowSchema,
  erpEngineAssemblyBomBrandLinkRowSchema,
  erpNomenclatureRowSchema,
  erpRegisterStockBalanceRowSchema,
  erpRegisterStockMovementRowSchema,
  erpEngineInventoryLineRowSchema,
} from './erpDto.js';
import { OperationTypeCode } from '../domain/enums.js';
import { ENGINE_RMZ_NUMBER_STATUSES } from '../domain/engineRmzNumber.js';
import { SYSTEM_ROLE_CATALOG } from '../domain/permissions.js';
import { PPE_KINDS, PPE_SOURCE_KINDS, PPE_WEAR_KINDS } from '../domain/ppe.js';

// Базовые поля синхронизации для всех таблиц.
export const baseRowFields = {
  id: z.string().uuid(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  last_server_seq: z.number().int().nullable().optional(),
  deleted_at: z.number().int().nullable().optional(),
  sync_status: z.enum(['synced', 'pending', 'error']).optional(),
} as const;

export const entityTypeRowSchema = z.object({
  ...baseRowFields,
  code: z.string().min(1),
  name: z.string().min(1),
});

export const entityRowSchema = z.object({
  ...baseRowFields,
  type_id: z.string().uuid(),
});

export const attributeDefRowSchema = z.object({
  ...baseRowFields,
  entity_type_id: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  data_type: z.enum(['text', 'number', 'boolean', 'date', 'json', 'link']),
  is_required: z.boolean(),
  sort_order: z.number().int(),
  meta_json: z.string().nullable().optional(), // JSON-строка, чтобы одинаково жить в SQLite/PG
});

export const attributeValueRowSchema = z.object({
  ...baseRowFields,
  entity_id: z.string().uuid(),
  attribute_def_id: z.string().uuid(),
  value_json: z.string().nullable().optional(), // значение в JSON-строке
});

export const operationRowSchema = z.object({
  ...baseRowFields,
  engine_entity_id: z.string().uuid(),
  operation_type: z.union([z.nativeEnum(OperationTypeCode), z.string().min(1)]),
  status: z.string().min(1),
  note: z.string().nullable().optional(),
  performed_at: z.number().int().nullable().optional(),
  performed_by: z.string().nullable().optional(),
  meta_json: z.string().nullable().optional(),
  // Заезд операции (этап A): акт/история принадлежат заезду; null — ещё не привязана.
  visit_id: z.string().uuid().nullable().optional(),
});

export const auditLogRowSchema = z.object({
  ...baseRowFields,
  actor: z.string().min(1),
  action: z.string().min(1),
  entity_id: z.string().uuid().nullable().optional(),
  table_name: z.nativeEnum(SyncTableName).nullable().optional(),
  payload_json: z.string().nullable().optional(),
});

export const chatMessageRowSchema = z.object({
  ...baseRowFields,
  sender_user_id: z.string().uuid(),
  sender_username: z.string().min(1),
  recipient_user_id: z.string().uuid().nullable().optional(), // null => общий чат ИЛИ комната
  // Комната, если сообщение адресовано ей. Общий чат = обе ссылки пусты.
  room_id: z.string().uuid().nullable().optional(),
  message_type: z.enum(['text', 'file', 'deep_link', 'text_notify']),
  body_text: z.string().nullable().optional(),
  payload_json: z.string().nullable().optional(), // JSON-строка (FileRef / deep-link payload)
});

export const chatReadRowSchema = z.object({
  ...baseRowFields,
  message_id: z.string().uuid(),
  user_id: z.string().uuid(),
  read_at: z.number().int(),
});

/**
 * Комната чата. Участники — массивом идентификаторов в JSON-строке: приглашение правит одну
 * строку, и «кто видит комнату» читается одним полем, без второй таблицы и её гонок.
 */
export const chatRoomRowSchema = z.object({
  ...baseRowFields,
  owner_user_id: z.string().uuid(),
  title: z.string().min(1),
  members_json: z.string().nullable().optional(),
});

export const noteRowSchema = z.object({
  ...baseRowFields,
  owner_user_id: z.string().uuid(),
  title: z.string().min(1),
  body_json: z.string().nullable().optional(),
  importance: z.enum(['normal', 'important', 'burning', 'later']),
  due_at: z.number().int().nullable().optional(),
  // Точки напоминания — JSON-массивом. null = «поле не задано» (строка заведена до
  // появления множественных точек: действует старый due_at как одна точка);
  // '[]' = напоминаний нет; '[ts,…]' = сами точки. Различение нужно, чтобы старый
  // клиент (null) не затёр набор точек, выставленный новым.
  reminders_json: z.string().nullable().optional(),
  sort_order: z.number().int().optional(),
});

export const noteShareRowSchema = z.object({
  ...baseRowFields,
  note_id: z.string().uuid(),
  recipient_user_id: z.string().uuid(),
  hidden: z.boolean(),
  sort_order: z.number().int().optional(),
});

export const userPresenceRowSchema = z.object({
  ...baseRowFields,
  user_id: z.string().uuid(),
  last_activity_at: z.number().int(),
});

// Черновик/recovery-снимок карточки в работе (owner-private). card_id — id целевого
// документа (может ещё не существовать: черновик новой, не сохранённой карточки).
export const cardDraftRowSchema = z.object({
  ...baseRowFields,
  owner_user_id: z.string().uuid(),
  card_type: z.string().min(1),
  card_id: z.string().uuid(),
  kind: z.enum(['recovery', 'explicit']),
  title: z.string().nullable().optional(),
  payload_json: z.string().nullable().optional(),
  base_updated_at: z.number().int().nullable().optional(),
});

// Асинхронный AI-чат: одна строка = пара «вопрос → ответ». Вопрос пишет клиент
// (owner-private), ответ/статусы пишет серверная рутина через recordSyncChanges.
export const aiChatRequestRowSchema = z.object({
  ...baseRowFields,
  user_id: z.string().uuid(),
  username: z.string().min(1),
  question_text: z.string().min(1),
  question_file_json: z.string().nullable().optional(), // JSON FileRef прикреплённого к вопросу файла
  status: z.enum(['pending', 'processing', 'answered', 'escalated', 'rejected']),
  answer_text: z.string().nullable().optional(),
  answer_files_json: z.string().nullable().optional(), // JSON массив FileRef ответных файлов
  answered_at: z.number().int().nullable().optional(),
  escalation_note: z.string().nullable().optional(),
  verdict_text: z.string().nullable().optional(), // вердикт суперадмина по эскалации
  // Какое звено цепочки посчитало ответ: `engine` — движок завода на проде,
  // `deepseek` — платный DeepSeek на проде, `local_minimax` — локальный MiniMax
  // на машине оператора, `deepseek_client` — DeepSeek с машины оператора.
  // Серверные значения клиент не пишет (push-гейт затирает); клиентские пишет
  // только автор своего вопроса — гейт допускает их отдельной веткой.
  answer_source: z.enum(['engine', 'deepseek', 'local_minimax', 'deepseek_client']).nullable().optional(),
});

// B3/R3 — аккаунты и доступы по разделам.
//
// Строгость этих схем ограничена сверху формой БД, а не желанием: та же схема
// фильтрует ИСХОДЯЩИЕ строки в /ledger/state/changes (routes/ledger.ts), и
// строка, не прошедшая zod, исчезает из pull МОЛЧА. Поэтому каждое поле здесь
// повторяет ровно CHECK миграции 0086 — не строже. Набор ролей берётся из
// SYSTEM_ROLE_CATALOG (он же зеркалится в CHECK миграции); совпадение списков
// стережёт usersSystemRoleCatalog.guard.test.ts, иначе дрейф вырезал бы
// аккаунты из синка без единой ошибки в логе.
//
// password_hash здесь нет и быть не может: секрет живёт в server-only
// user_credentials, которой нет в контракте.
const systemRoleValues = SYSTEM_ROLE_CATALOG.map((r) => r.key) as [string, ...string[]];

export const userRowSchema = z.object({
  ...baseRowFields,
  login: z.string().min(1),
  system_role: z.enum(systemRoleValues),
  access_enabled: z.boolean(),
  delete_requested_at: z.number().int().nullable().optional(),
  delete_requested_by: z.string().uuid().nullable().optional(),
});

export const userSectionAccessRowSchema = z.object({
  ...baseRowFields,
  user_id: z.string().uuid(),
  section_id: z.string().min(1),
  level: z.enum(['viewer', 'editor']),
});

// Справочник складов и цехов — pull-only реплика. Клиент читает её офлайн (тип локации решает,
// цех это или склад), писать её может только сервер: см. SERVER_MANAGED_SYNC_TABLES.
export const warehouseLocationRowSchema = z.object({
  ...baseRowFields,
  type: z.enum(['system', 'workshop', 'regular']),
  code: z.string().min(1),
  name: z.string().min(1),
  workshop_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean(),
  sort_order: z.number().int(),
  metadata_json: z.string().nullable().optional(),
});

// Словарные зеркала pull-only (план sync-mirror-dictionaries-2026-10).
//
// Строгость — как у остальных схем: повторяет ровно форму БД, не строже, иначе строка,
// не прошедшая zod в /ledger/state/changes, исчезнет из pull молча. Поэтому имена —
// plain string без min(1) (в БД нет CHECK на непустоту; зеркало подставляет
// 'Без названия', но схема дублировать эту гарантию не должна).
export const erpCounterpartyRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  short_name: z.string().nullable().optional(),
  inn: z.string().nullable().optional(),
  kpp: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  // Ручной вид двигателя по умолчанию для заказчика ('military' | 'civil' | '' | null).
  // null — вид не задан; '' — вид снят оператором (значение было, и его убрали). Различать
  // их нужно только ради COALESCE на сервере: клиент без этой колонки (старая версия) не
  // должен затирать вид, поставленный оператором.
  engine_kind: z.string().nullable().optional(),
});

export const erpContractRowSchema = z.object({
  ...baseRowFields,
  number: z.string().nullable().optional(),
  internal_number: z.string().nullable().optional(),
  goz_name: z.string().nullable().optional(),
  goz_igk: z.string().nullable().optional(),
  goz_separate_account_number: z.string().nullable().optional(),
  goz_separate_account_bank: z.string().nullable().optional(),
  goz_separate_account: z.string().nullable().optional(),
  signed_at: z.number().int().nullable().optional(),
  due_at: z.number().int().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  comment: z.string().nullable().optional(),
  sections_json: z.string().nullable().optional(),
  execution_parts_json: z.string().nullable().optional(),
  payments_json: z.string().nullable().optional(),
  // B6.2-1b-iii: строгие колонки договора, которые раньше жили только в EAV.
  // Мягкие: старый клиент этих полей не знает, его push не затирает колонки
  // (COALESCE в applyPushBatch), а pull без полей оставляет реплику как есть.
  status: z.string().nullable().optional(),
  engine_count_total: z.number().int().nullable().optional(),
  contract_amount_rub: z.number().int().nullable().optional(),
});

export const directoryEngineBrandRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
});

export const directoryServiceRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
  description: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  price: z.number().nullable().optional(),
  engine_brand_ids_json: z.string().nullable().optional(),
});

export const directoryNomenclatureGroupRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  kind: z.string().nullable().optional(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
});

export const directoryUnitRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  short_code: z.string().nullable().optional(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
});

export const directoryStockWriteOffReasonRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  code: z.string().nullable().optional(),
  reason_class: z.string().nullable().optional(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
});

export const directoryCategoryRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  parent_id: z.string().uuid().nullable().optional(),
});

export const directoryPositionRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  category: z.string().nullable().optional(),
});

export const directoryDepartmentRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  code: z.string().nullable().optional(),
});

export const uiScreenRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  section_id: z.string(),
  spec_json: z.string(),
  created_by: z.string(),
});

export const erpToolInstanceRowSchema = z.object({
  ...baseRowFields,
  name: z.string().nullable().optional(),
  tool_number: z.string().nullable().optional(),
  serial_number: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  nomenclature_id: z.string().uuid().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  received_at: z.number().int().nullable().optional(),
  retired_at: z.number().int().nullable().optional(),
  retire_reason: z.string().nullable().optional(),
  properties_json: z.string().nullable().optional(),
});

export const directoryToolPropertyRowSchema = z.object({
  ...baseRowFields,
  name: z.string(),
  params: z.string().nullable().optional(),
  is_active: z.boolean(),
  metadata_json: z.string().nullable().optional(),
  deprecated_at: z.number().int().nullable().optional(),
});

export const erpContractPaymentSlotRowSchema = z.object({
  ...baseRowFields,
  contract_id: z.string().uuid(),
  section_key: z.string().min(1),
  engine_brand_id: z.string().uuid().nullable().optional(),
  engine_id: z.string().uuid().nullable().optional(),
  contract_price_kop: z.number().int().nullable().optional(),
});

export const erpContractPaymentRowSchema = z.object({
  ...baseRowFields,
  slot_id: z.string().uuid(),
  date: z.string(),
  amount_kop: z.number().int(),
  kind: z.enum(['contract_price', 'advance', 'extra_advance', 'final']),
  note: z.string().nullable().optional(),
  countdown_start: z.boolean().nullable().optional(),
});

// Карточки двигателей (план engine-cards-strict-2026-10, E3). Мягкая намеренно:
// не прошедшая zod строка исчезает из pull молча — повторяет ровно форму БД.
export const erpEngineCardRowSchema = z.object({
  ...baseRowFields,
  engine_number: z.string().nullable().optional(),
  engine_internal_number: z.string().nullable().optional(),
  engine_internal_number_year: z.number().int().nullable().optional(),
  engine_brand_id: z.string().uuid().nullable().optional(),
  engine_brand: z.string().nullable().optional(),
  // Карточка продукции (заказ владельца 17.12.2026): позиция номенклатуры
  // экземпляра, вид экземпляра и вид работ. Мягкие: клиент старой версии
  // этих полей не знает, и merge через COALESCE их не затирает.
  // Перечисления — ИЗ ДОМЕНА (`domain/productCard.ts`), а не литералы здесь:
  // иначе список разъедется с доменом при первой правке.
  nomenclature_id: z.string().uuid().nullable().optional(),
  product_type: z.enum(PRODUCT_CARD_TYPES).nullable().optional(),
  work_kind: z.enum(PRODUCT_WORK_KINDS).nullable().optional(),
  // Наименование изделия (миграция 0149): у карточки двигателя поля name нет —
  // двигатель называется маркой; изделию нужно своё имя.
  //
  // '' — «имя снято оператором» (как у ручного вида двигателя), null — «имени не
  // было» либо строка пришла без поля от клиента старой версии. Различать надо
  // только ради COALESCE в merge: '' затирает имя, null — не должен.
  product_name: z.string().nullable().optional(),
  arrival_date: z.number().int().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  contract_id: z.string().uuid().nullable().optional(),
  contract_section_number: z.string().nullable().optional(),
  workshop_id: z.string().uuid().nullable().optional(),
  status_rework_sent: z.boolean().nullable().optional(),
  status_rework_sent_date: z.number().int().nullable().optional(),
  status_scrap_confirmed: z.boolean().nullable().optional(),
  status_scrap_confirmed_date: z.number().int().nullable().optional(),
  status_repair_started: z.boolean().nullable().optional(),
  status_repair_started_date: z.number().int().nullable().optional(),
  status_repaired: z.boolean().nullable().optional(),
  status_repaired_date: z.number().int().nullable().optional(),
  status_customer_sent: z.boolean().nullable().optional(),
  status_customer_sent_date: z.number().int().nullable().optional(),
  status_customer_accepted: z.boolean().nullable().optional(),
  status_customer_accepted_date: z.number().int().nullable().optional(),
  status_storage_received: z.boolean().nullable().optional(),
  status_storage_received_date: z.number().int().nullable().optional(),
  status_rejected: z.boolean().nullable().optional(),
  status_rejected_date: z.number().int().nullable().optional(),
  scrap_reason: z.string().nullable().optional(),
  reclamation_flag: z.boolean().nullable().optional(),
  reclamation_accepted_date: z.number().int().nullable().optional(),
  reclamation_customer_reason: z.string().nullable().optional(),
  reclamation_actual_defect: z.string().nullable().optional(),
  reclamation_defect_nature: z.string().nullable().optional(),
  reclamation_act_number: z.string().nullable().optional(),
  reclamation_verdict_date: z.number().int().nullable().optional(),
  reclamation_shipped_date: z.number().int().nullable().optional(),
  reclamation_comment: z.string().nullable().optional(),
  reclamation_verdict: z.string().nullable().optional(),
  reclamation_repair_status: z.string().nullable().optional(),
  repeat_arrival_flag: z.boolean().nullable().optional(),
  number_collision_flag: z.boolean().nullable().optional(),
  previous_arrival_id: z.string().uuid().nullable().optional(),
  merged_into: z.string().uuid().nullable().optional(),
  arrival_invoice: z.string().nullable().optional(),
  shipment_invoice: z.string().nullable().optional(),
  engine_note: z.string().nullable().optional(),
  docs_state: z.string().nullable().optional(),
  docs_aspvr_contractor_date: z.number().int().nullable().optional(),
  docs_vp_sent_date: z.number().int().nullable().optional(),
  docs_vp_returned_date: z.number().int().nullable().optional(),
  docs_aspvr_customer_scan_date: z.number().int().nullable().optional(),
  docs_aspvr_customer_original_date: z.number().int().nullable().optional(),
  docs_track_or_act: z.string().nullable().optional(),
  docs_aspvr_signed_customer_date: z.number().int().nullable().optional(),
  docs_aspvr_customer_received: z.boolean().nullable().optional(),
  docs_return_scan_date: z.number().int().nullable().optional(),
  docs_return_original_date: z.number().int().nullable().optional(),
  docs_note: z.string().nullable().optional(),
  // Ручной вид двигателя ('military' | 'civil' | '' | null) — см. комментарий у
  // `erpCounterpartyRowSchema`: null — не задан, '' — снят оператором.
  engine_kind: z.string().nullable().optional(),
  // B6.2-1b: вложения карточки двигателя (JSON-текст списков FileRef). Мягкие:
  // клиент старой версии этих полей не знает, его push их не затирает (COALESCE
  // в applyPushBatch), а pull без полей оставляет колонки реплики как есть.
  attachments_json: z.string().nullable().optional(),
  passport_attachments_json: z.string().nullable().optional(),
  reclamation_attachments_json: z.string().nullable().optional(),
});

// Карточки изделий (заказ владельца 09.12.2026). Мягкие намеренно, как
// `erpEngineCardRowSchema` выше: повторяют ровно форму БД (миграция 0146).
//
// Принадлежности «ремфонд или заказ» полем НЕ едет: она выводится из
// `contract_id` — null ⇒ изделие на ремфонде, задан ⇒ по заказу.
export const erpProductCardRowSchema = z.object({
  ...baseRowFields,
  product_number: z.string().nullable().optional(),
  product_name: z.string().nullable().optional(),
  // 'repair' (ремонт по заказу) | 'manufacturing' (изготовление).
  product_kind: z.string().nullable().optional(),
  nomenclature_id: z.string().uuid().nullable().optional(),
  contract_id: z.string().uuid().nullable().optional(),
  contract_section_number: z.string().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  workshop_id: z.string().uuid().nullable().optional(),
  arrival_date: z.number().int().nullable().optional(),
  shipping_date: z.number().int().nullable().optional(),
  current_stage_code: z.string().nullable().optional(),
  current_stage_at: z.number().int().nullable().optional(),
  product_note: z.string().nullable().optional(),
});

// Реестр выданных номеров изделий: строка = один выданный номер.
export const erpProductCardNumberRowSchema = z.object({
  ...baseRowFields,
  product_number: z.string(),
  product_id: z.string().uuid().nullable().optional(),
  issued_year: z.number().int().nullable().optional(),
  issued_by: z.string().nullable().optional(),
  issued_at: z.number().int(),
});

// Сквозной программный номер карточки двигателя (план engine-rmz-numbers-2026-10).
// Строгая намеренно: строки пишет только сервер целиком (номер + актор + причина),
// так что неполная строка — это сломанная выдача, и тихо её применять нельзя.
export const erpEngineNumberRowSchema = z.object({
  ...baseRowFields,
  seq: z.number().int().positive(),
  status: z.enum(ENGINE_RMZ_NUMBER_STATUSES),
  created_by: z.string().nullable().optional(),
  card_deleted_at: z.number().int().nullable().optional(),
  card_deleted_by: z.string().nullable().optional(),
  delete_reason: z.string().nullable().optional(),
  snapshot_json: z.string().nullable().optional(),
});

// Кладовщик (СИЗ), MVP: мягкие намеренно, как erpEngineCardRowSchema выше, —
// повторяют ровно форму БД (миграция 0107). Строгость здесь роняла бы строки из pull молча.
export const ppeNormSetRowSchema = z.object({
  ...baseRowFields,
  name: z.string().min(1),
  post_title: z.string().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  gender: z.enum(['M', 'F']).nullable().optional(),
  season: z.enum(['winter', 'summer']).nullable().optional(),
  // is_duty мягко-опционален: строки журнала, записанные до фазы 2, его не несут —
  // строгость роняла бы их из pull молча. Отсутствие читается как «не дежурная».
  is_duty: z.boolean().nullable().optional(),
  // Приказ о СИЗ: привязка набора к профессии приказа и подпись источника.
  occupation_id: z.string().uuid().nullable().optional(),
  source_kind: z.enum(PPE_SOURCE_KINDS).nullable().optional(),
  source_label: z.string().nullable().optional(),
  // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
  // Мягко-опционально: строка, заведённая до миграции 0131, вида не несёт — читается
  // как 'workwear'.
  kind: z.enum(PPE_KINDS).nullable().optional(),
  valid_from: z.number().int(),
  valid_to: z.number().int().nullable().optional(),
});

export const ppeNormLineRowSchema = z.object({
  ...baseRowFields,
  norm_set_id: z.string().uuid(),
  nomenclature_id: z.string().uuid(),
  qty: z.number().int(),
  // wear_months стал nullable: приказ знает нормы без срока («до износа», «срок
  // определяется документами изготовителя»). Такая позиция не «пора выдавать».
  wear_months: z.number().int().nullable().optional(),
  // Приказ о СИЗ: «приказная» строка и форма срока.
  spec_id: z.string().uuid().nullable().optional(),
  unit: z.string().nullable().optional(),
  wear_kind: z.enum(PPE_WEAR_KINDS).nullable().optional(),
});

/** Справочник профессий приказа: код пункта приложения → наименование профессии. */
export const ppeOccupationRefRowSchema = z.object({
  ...baseRowFields,
  code: z.string().min(1),
  post_title: z.string().min(1),
  ton_kind: z.enum(['ton', 'local']).nullable().optional(),
  ton_label: z.string().nullable().optional(),
  ton_year: z.number().int().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean().nullable().optional(),
});

/** «Приказная» строка нормы: что написано в приказе (до разбора нормы). */
export const ppeNormLineSpecRowSchema = z.object({
  ...baseRowFields,
  occupation_id: z.string().uuid(),
  name: z.string().min(1),
  ppe_type: z.string().nullable().optional(),
  qty: z.number().int(),
  unit: z.string().nullable().optional(),
  wear_kind: z.enum(PPE_WEAR_KINDS).nullable().optional(),
  wear_months: z.number().int().nullable().optional(),
  sort_order: z.number().int(),
  source_ref: z.string().nullable().optional(),
  source_kind: z.enum(PPE_SOURCE_KINDS).nullable().optional(),
  source_label: z.string().nullable().optional(),
  nomenclature_id: z.string().uuid().nullable().optional(),
  /**
   * Торговое наименование позиции («Костюм МОТОР» из должностной карточки выдачи).
   * Внутри набора — своё у позиции; между наборами может совпадать: вещь одна и та же.
   */
  trade_name: z.string().nullable().optional(),
  /**
   * Сертификат позиции набора: свой у позиции, внутри набора — разный. Решение
   * владельца 16.11.2026: сертификат живёт у позиции набора, а не у номенклатуры —
   * один и тот же товар по разным профессиям имеет разные сертификаты.
   */
  certificate: z.string().nullable().optional(),
});

/** Личная карточка СИЗ по форме приложения №3. */
export const ppeEmployeeCardRowSchema = z.object({
  ...baseRowFields,
  employee_id: z.string().uuid(),
  full_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
  middle_name: z.string().nullable().optional(),
  personnel_no: z.string().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  department_name: z.string().nullable().optional(),
  post_title: z.string().nullable().optional(),
  occupation_id: z.string().uuid().nullable().optional(),
  gender: z.enum(['M', 'F']).nullable().optional(),
  height: z.string().nullable().optional(),
  size_clothes: z.string().nullable().optional(),
  size_shoes: z.string().nullable().optional(),
  size_gloves: z.string().nullable().optional(),
  size_headgear: z.string().nullable().optional(),
  size_respirator: z.string().nullable().optional(),
  size_od: z.string().nullable().optional(),
  size_hands: z.string().nullable().optional(),
  hire_date: z.number().int().nullable().optional(),
  position_changed_date: z.number().int().nullable().optional(),
  occupation_notes: z.string().nullable().optional(),
  issued_by: z.string().nullable().optional(),
  prepared_by: z.string().nullable().optional(),
  prepared_at: z.number().int().nullable().optional(),
});

/** Шаблон печатной формы СИЗ: включённые секции и колонки + подписи. */
export const ppePrintTemplateRowSchema = z.object({
  ...baseRowFields,
  owner_id: z.string().min(1),
  form_key: z.string().min(1),
  name: z.string().min(1),
  layout_json: z.string().min(1),
  is_default: z.boolean().nullable().optional(),
  updated_at: z.number().int(),
  updated_by: z.string().nullable().optional(),
});

export const ppeIssueCardRowSchema = z.object({
  ...baseRowFields,
  employee_id: z.string().uuid(),
  // Вид карточки выдачи: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131).
  // Мягко-опционально: старые карточки вида не несут — читаются как 'workwear'.
  kind: z.enum(PPE_KINDS).nullable().optional(),
  opened_at: z.number().int(),
  closed_at: z.number().int().nullable().optional(),
});

export const ppeCardNormRowSchema = z.object({
  ...baseRowFields,
  card_id: z.string().uuid(),
  norm_set_id: z.string().uuid(),
  assigned_at: z.number().int(),
});

export const ppeIssueEntryRowSchema = z.object({
  ...baseRowFields,
  card_id: z.string().uuid(),
  nomenclature_id: z.string().uuid(),
  qty: z.number().int(),
  issued_at: z.number().int(),
  document_id: z.string().uuid().nullable().optional(),
  // Возврат СИЗ (миграция 0126): nullable/optional — строки, записанные до 0126,
  // этих полей не несут, и роверная схема отвергла бы их как sync_invalid_row.
  returned_at: z.number().int().nullable().optional(),
  returned_by: z.string().nullable().optional(),
  wear_percent: z.number().int().nullable().optional(),
});

// Кладовщик (СИЗ), фаза 2: повторяют ровно форму БД (миграция 0110).
export const ppeAbsenceRowSchema = z.object({
  ...baseRowFields,
  employee_id: z.string().uuid(),
  from_ms: z.number().int(),
  to_ms: z.number().int(),
  kind: z.string().min(1),
});

export const ppeGroupRowSchema = z.object({
  ...baseRowFields,
  name: z.string().min(1),
});

export const ppeGroupMemberRowSchema = z.object({
  ...baseRowFields,
  group_id: z.string().uuid(),
  employee_id: z.string().uuid(),
});

export const ppeGroupNormRowSchema = z.object({
  ...baseRowFields,
  group_id: z.string().uuid(),
  norm_set_id: z.string().uuid(),
});

export const ppeCollectiveRowSchema = z.object({
  ...baseRowFields,
  department_id: z.string().uuid(),
  warehouse_id: z.string().uuid(),
  document_id: z.string().uuid().nullable().optional(),
  distributed_at: z.number().int().nullable().optional(),
});

export const ppeCollectiveLineRowSchema = z.object({
  ...baseRowFields,
  collective_id: z.string().uuid(),
  employee_id: z.string().uuid(),
  nomenclature_id: z.string().uuid(),
  qty: z.number().int(),
});

// Умолчания подписей (PR-5): ключ поля подписи (id пункта акта, напр.
// 'defect_signed_by') → сотрудник. Храним id, ФИО резолвится на чтении.
export const signatureDefaultRowSchema = z.object({
  ...baseRowFields,
  field_key: z.string().min(1),
  employee_id: z.string().uuid().nullable().optional(),
});

// Сотрудники СИЗ (PR-6): строгая карточка erp_employee_cards, её заводит импорт ЗУП.
// Мягкие nullables повторяют форму БД: personnel_no/role_code в выгрузке бывают
// пустыми, строгость роняла бы такие строки из pull молча.
export const erpEmployeeCardRowSchema = z.object({
  ...baseRowFields,
  full_name: z.string().min(1),
  personnel_no: z.string().nullable().optional(),
  role_code: z.string().nullable().optional(),
  is_active: z.boolean().nullable().optional(),
});

// B6.1a: HR-карточка сотрудника — строгая employees (id = entities.id), EAV employee
// зеркалится триггерами. Поля повторяют клиентские HR-атрибуты; auth/настройки
// (login, system_role, password_hash, section_access, ui_profile/ui_settings и т.п.)
// живут в своих строгих таблицах (users/user_credentials/user_section_access/user_settings).
export const employeeRowSchema = z.object({
  ...baseRowFields,
  last_name: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
  middle_name: z.string().nullable().optional(),
  full_name: z.string().nullable().optional(),
  role: z.string().nullable().optional(),
  employment_status: z.string().nullable().optional(),
  birth_date: z.number().int().nullable().optional(),
  hire_date: z.number().int().nullable().optional(),
  termination_date: z.number().int().nullable().optional(),
  personnel_number: z.string().nullable().optional(),
  workshop_id: z.string().uuid().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  category_id: z.string().uuid().nullable().optional(),
  section_id: z.string().uuid().nullable().optional(),
  ceh: z.number().int().nullable().optional(),
  attachments_json: z.string().nullable().optional(),
  transfers_json: z.string().nullable().optional(),
  ppe_size_clothes: z.string().nullable().optional(),
  ppe_height: z.string().nullable().optional(),
  ppe_size_shoes: z.string().nullable().optional(),
  telegram_login: z.string().nullable().optional(),
  max_login: z.string().nullable().optional(),
  merged_into: z.string().uuid().nullable().optional(),
});

// Производственная программа (ПП) — шапка программы.
// signature_slots — JSON-строка со слотами подписей (текст, как sections_json у
// договора: DTO-контракт синка текстовый, и SQLite-реплика такой же).
export const erpProductionProgramRowSchema = z.object({
  ...baseRowFields,
  period_start: z.number().int(),
  period_end: z.number().int(),
  /** Снимок имени цеха — ради печати (в образце «Цех № 1»). */
  shop: z.string(),
  /** Цех из справочника `directory_workshops`: связь по id. Мягкий nullable — у программ, заведённых до связи, её нет. */
  workshop_id: z.string().nullable().optional(),
  title: z.string(),
  status: z.enum(['draft', 'approved']),
  signature_slots: z.string().nullable().optional(),
  /** Шаблон подписей, из которого взят состав; null — шаблон не применялся. */
  signature_template_id: z.string().nullable().optional(),
  /** Фото и документы программы: перечень файлов (JSON-текст); null — файлов нет. */
  attachments: z.string().nullable().optional(),
});

// Строка плана ПП. contract_kind — снимок вида договора на момент добавления
// ('military' | 'civil' | ''), state — состояние строки плана (новые значения
// модуля, в статусы двигателей они не пишутся). Оба мягкие: лишняя строка в
// pull молча исчезла бы, а разбор значения живёт в домене (productionProgram.ts).
export const erpProductionProgramLineRowSchema = z.object({
  ...baseRowFields,
  program_id: z.string().uuid(),
  order_no: z.number().int(),
  contract_id: z.string().nullable().optional(),
  group_label: z.string(),
  contract_kind: z.string().nullable().optional(),
  engine_id: z.string().nullable().optional(),
  engine_mark: z.string(),
  engine_number: z.string(),
  // Позиция номенклатуры (деталь) в строке плана — промт КАРМАНА #876, п.13.
  // Мягкие: строка, заведённая до миграции 0143, приезжает как строка-двигатель.
  nomenclature_id: z.string().nullable().optional(),
  nomenclature_name: z.string().optional(),
  // Карточка изделия в строке плана — заказ владельца 09.12.2026: третий вид
  // позиции готовой продукции. Мягкие: строка, заведённая до миграции 0146,
  // приезжает как строка-двигатель или строка-деталь.
  product_id: z.string().nullable().optional(),
  product_name: z.string().optional(),
  product_number: z.string().optional(),
  state: z.string().nullable().optional(),
  shipping_plan_at: z.number().int().nullable().optional(),
  factors: z.string(),
  note: z.string(),
  // Ручная отметка оператора ('attention') — свой фон строки. Мягкая: строка,
  // заведённая до миграции, приезжает без отметки, и лишняя строка в pull
  // молча исчезла бы, а разбор значения живёт в домене (productionProgram.ts).
  operator_note: z.string().nullable().optional(),
  // Из какого периода строка перенесена при переносе на следующую половину
  // месяца. Мягкая: старые строки приезжают без неё.
  carried_from: z.string().optional(),
});

// Рекламация двигателя: одна строка — один заезд по рекламации.
// queue_no — порядок в очереди (1, 2, 3 …): основной цикл — заезд №1, рекламация
// №1 — заезд №2 и так далее. Даты приёма и отправки — заезд целиком.
export const erpEngineReclamationRowSchema = z.object({
  ...baseRowFields,
  engine_id: z.string().uuid(),
  queue_no: z.number().int(),
  accepted_at: z.number().int().nullable().optional(),
  shipped_at: z.number().int().nullable().optional(),
  // Свой договор и контрагент заезда (владелец 19.11.2026): движок мог вернуться по
  // рекламации уже по другому договору. Мягкие: строка, заведённая до миграции,
  // приезжает без них.
  contract_id: z.string().uuid().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  // Накладные заезда (владелец 20.11.2026): «какой номер накладных был» — по заезду,
  // а не по карточке (у основного цикла накладные в карточке, у рекламации — свои).
  arrival_invoice: z.string().nullable().optional(),
  shipment_invoice: z.string().nullable().optional(),
  customer_reason: z.string().nullable().optional(),
  actual_defect: z.string().nullable().optional(),
  defect_nature: z.string().nullable().optional(),
  act_number: z.string().nullable().optional(),
  act_date: z.number().int().nullable().optional(),
  comment: z.string().nullable().optional(),
});

// Реестр заездов двигателя: один заезд — одна карточка (обычный / повторный / по
// рекламации). Общий конверт заезда; подробности рекламации живут в своей таблице
// под тем же id. engine_number/engine_brand — снимок с карточки двигателя.
export const erpEngineVisitRowSchema = z.object({
  ...baseRowFields,
  engine_id: z.string().uuid(),
  kind: z.enum(['main', 'repeat', 'reclamation']),
  seq: z.number().int(),
  engine_number: z.string().nullable().optional(),
  engine_brand: z.string().nullable().optional(),
  arrival_date: z.number().int().nullable().optional(),
  shipping_date: z.number().int().nullable().optional(),
  contract_id: z.string().uuid().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  arrival_invoice: z.string().nullable().optional(),
  shipment_invoice: z.string().nullable().optional(),
  source: z.enum(['engine_card', 'reclamation']),
});

// Реестр экземпляров деталей (этап B): номерной физический экземпляр и события его жизни.
export const erpPartInstanceRowSchema = z.object({
  ...baseRowFields,
  nomenclature_id: z.string().uuid(),
  serial_number: z.string().min(1),
  part_id: z.string().nullable().optional(),
  part_label: z.string().nullable().optional(),
  source_visit_id: z.string().uuid().nullable().optional(),
  source_engine_entity_id: z.string().uuid().nullable().optional(),
  lot_id: z.string().uuid().nullable().optional(),
  classification: z.string().nullable().optional(),
  status: z.string().min(1),
  location: z.string().min(1),
  created_by: z.string().nullable().optional(),
});

export const erpPartInstanceEventRowSchema = z.object({
  ...baseRowFields,
  instance_id: z.string().uuid(),
  event_type: z.string().min(1),
  visit_id: z.string().uuid().nullable().optional(),
  engine_entity_id: z.string().uuid().nullable().optional(),
  note: z.string().nullable().optional(),
  payload_json: z.string().nullable().optional(),
  created_by: z.string().nullable().optional(),
});


// Карточка ребёнка сотрудника. employee_id — id сотрудника (EAV-сущность), без жёсткой
// FK, как и остальные ссылки в контракте. birth_date — мс: возраст СЧИТАЕТСЯ в домене,
// в строке его нет. tags_json — признаки отбора (дети СВО, на лечении) текстом:
// контракт синка текстовый, и SQLite-реплика такая же.
export const erpEmployeeChildRowSchema = z.object({
  ...baseRowFields,
  employee_id: z.string().nullable().optional(),
  full_name: z.string(),
  birth_date: z.number().int().nullable().optional(),
  gender: z.string().nullable().optional(),
  tags_json: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
});

// Мероприятие организационного модуля. selections_json — решения оператора по отбору
// ([{ childId, invited, reason }]): результат фильтра не хранится (он зависит от состава),
// хранится только решение.
export const erpOrgEventRowSchema = z.object({
  ...baseRowFields,
  title: z.string(),
  kind: z.string(),
  event_date: z.number().int().nullable().optional(),
  description: z.string().nullable().optional(),
  selections_json: z.string().nullable().optional(),
});

// Журнал выдачи подарков, призов и грамот. Получатель — ссылка (сотрудник или ребёнок),
// а не свободный текст с ФИО: иначе в журнале заводятся дубли.
export const erpGiftRecordRowSchema = z.object({
  ...baseRowFields,
  event_id: z.string().nullable().optional(),
  recipient_kind: z.string(),
  recipient_employee_id: z.string().nullable().optional(),
  recipient_child_id: z.string().nullable().optional(),
  kind: z.string(),
  title: z.string(),
  place: z.string().nullable().optional(),
  given_at: z.number().int().nullable().optional(),
  note: z.string().nullable().optional(),
});

export const syncRowSchemaByTable = {
  [SyncTableName.EntityTypes]: entityTypeRowSchema,
  [SyncTableName.Entities]: entityRowSchema,
  [SyncTableName.AttributeDefs]: attributeDefRowSchema,
  [SyncTableName.AttributeValues]: attributeValueRowSchema,
  [SyncTableName.Operations]: operationRowSchema,
  [SyncTableName.AuditLog]: auditLogRowSchema,
  [SyncTableName.ChatMessages]: chatMessageRowSchema,
  [SyncTableName.ChatReads]: chatReadRowSchema,
  [SyncTableName.ChatRooms]: chatRoomRowSchema,
  [SyncTableName.UserPresence]: userPresenceRowSchema,
  [SyncTableName.Notes]: noteRowSchema,
  [SyncTableName.NoteShares]: noteShareRowSchema,
  [SyncTableName.CardDrafts]: cardDraftRowSchema,
  [SyncTableName.AiChatRequests]: aiChatRequestRowSchema,
  [SyncTableName.ErpNomenclature]: erpNomenclatureRowSchema,
  [SyncTableName.ErpEngineAssemblyBom]: erpEngineAssemblyBomRowSchema,
  [SyncTableName.ErpEngineAssemblyBomLines]: erpEngineAssemblyBomLineRowSchema,
  [SyncTableName.ErpEngineAssemblyBomBrandLinks]: erpEngineAssemblyBomBrandLinkRowSchema,
  [SyncTableName.ErpEngineInstances]: erpEngineInstanceRowSchema,
  [SyncTableName.ErpRegStockBalance]: erpRegisterStockBalanceRowSchema,
  [SyncTableName.ErpRegStockMovements]: erpRegisterStockMovementRowSchema,
  [SyncTableName.ErpEngineInventoryLines]: erpEngineInventoryLineRowSchema,
  [SyncTableName.WarehouseLocations]: warehouseLocationRowSchema,
  [SyncTableName.ErpCounterparties]: erpCounterpartyRowSchema,
  [SyncTableName.ErpContracts]: erpContractRowSchema,
  [SyncTableName.DirectoryEngineBrands]: directoryEngineBrandRowSchema,
  [SyncTableName.DirectoryServices]: directoryServiceRowSchema,
  [SyncTableName.DirectoryNomenclatureGroups]: directoryNomenclatureGroupRowSchema,
  [SyncTableName.DirectoryUnits]: directoryUnitRowSchema,
  [SyncTableName.DirectoryStockWriteOffReasons]: directoryStockWriteOffReasonRowSchema,
  [SyncTableName.DirectoryCategories]: directoryCategoryRowSchema,
  [SyncTableName.DirectoryPositions]: directoryPositionRowSchema,
  [SyncTableName.DirectoryDepartments]: directoryDepartmentRowSchema,
  [SyncTableName.UiScreens]: uiScreenRowSchema,
  [SyncTableName.ErpToolInstances]: erpToolInstanceRowSchema,
  [SyncTableName.DirectoryToolProperties]: directoryToolPropertyRowSchema,
  [SyncTableName.Users]: userRowSchema,
  [SyncTableName.UserSectionAccess]: userSectionAccessRowSchema,
  [SyncTableName.ErpContractPaymentSlots]: erpContractPaymentSlotRowSchema,
  [SyncTableName.ErpContractPaymentPayments]: erpContractPaymentRowSchema,
  [SyncTableName.ErpEngineCards]: erpEngineCardRowSchema,
  [SyncTableName.ErpEngineNumbers]: erpEngineNumberRowSchema,
  [SyncTableName.ErpProductCards]: erpProductCardRowSchema,
  [SyncTableName.ErpProductCardNumbers]: erpProductCardNumberRowSchema,
  [SyncTableName.PpeNormSets]: ppeNormSetRowSchema,
  [SyncTableName.PpeNormLines]: ppeNormLineRowSchema,
  [SyncTableName.PpeIssueCards]: ppeIssueCardRowSchema,
  [SyncTableName.PpeCardNorms]: ppeCardNormRowSchema,
  [SyncTableName.PpeIssueEntries]: ppeIssueEntryRowSchema,
  [SyncTableName.PpeAbsences]: ppeAbsenceRowSchema,
  [SyncTableName.PpeGroups]: ppeGroupRowSchema,
  [SyncTableName.PpeGroupMembers]: ppeGroupMemberRowSchema,
  [SyncTableName.PpeGroupNorms]: ppeGroupNormRowSchema,
  [SyncTableName.PpeCollectives]: ppeCollectiveRowSchema,
  [SyncTableName.PpeCollectiveLines]: ppeCollectiveLineRowSchema,
  [SyncTableName.ErpEmployeeCards]: erpEmployeeCardRowSchema,
  [SyncTableName.Employees]: employeeRowSchema,
  [SyncTableName.PpeOccupationRef]: ppeOccupationRefRowSchema,
  [SyncTableName.PpeNormLineSpecs]: ppeNormLineSpecRowSchema,
  [SyncTableName.PpeEmployeeCards]: ppeEmployeeCardRowSchema,
  [SyncTableName.PpePrintTemplates]: ppePrintTemplateRowSchema,
  [SyncTableName.SignatureDefaults]: signatureDefaultRowSchema,
  [SyncTableName.ErpProductionPrograms]: erpProductionProgramRowSchema,
  [SyncTableName.ErpProductionProgramRows]: erpProductionProgramLineRowSchema,
  [SyncTableName.ErpEngineReclamations]: erpEngineReclamationRowSchema,
  [SyncTableName.ErpEngineVisits]: erpEngineVisitRowSchema,
  [SyncTableName.ErpPartInstances]: erpPartInstanceRowSchema,
  [SyncTableName.ErpPartInstanceEvents]: erpPartInstanceEventRowSchema,
  [SyncTableName.ErpEmployeeChildren]: erpEmployeeChildRowSchema,
  [SyncTableName.ErpOrgEvents]: erpOrgEventRowSchema,
  [SyncTableName.ErpGiftRecords]: erpGiftRecordRowSchema,
} as const;

export const syncTableUpsertSchema = z.object({
  table: z.nativeEnum(SyncTableName),
  rows: z.array(z.unknown()),
});

export const syncPushRequestSchema = z.object({
  // Клиентский курсор (для диагностики) и идентификатор рабочего места
  client_id: z.string().min(1),
  // Список upsert пачек по таблицам
  upserts: z.array(syncTableUpsertSchema),
  // Отпечаток schema snapshot (entity_types + attribute_defs) клиента.
  schema_fingerprint: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
});

export type SyncPushRequest = z.infer<typeof syncPushRequestSchema>;

export const syncIdRemapsSchema = z.object({
  entity_types: z.record(z.string(), z.string()),
  attribute_defs: z.record(z.string(), z.string()),
});

export const syncSkippedRowSchema = z.object({
  table: z.nativeEnum(SyncTableName),
  row_id: z.string().uuid(),
  reason: z.string().min(1),
  dependency: z.string().optional(),
  missing_id: z.string().optional(),
  // Постоянный отказ: ретрай не поможет (нет прав / ссылка на удалённое).
  // Клиент такие строки больше не шлёт, а показывает однократно. Отсутствие = временный.
  permanent: z.boolean().optional(),
});

export const syncPushSubmitResponseSchema = z.object({
  ok: z.boolean(),
  applied: z.number().int().nonnegative().optional(),
  db_applied: z.number().int().nonnegative().optional(),
  last_seq: z.number().int().nonnegative().optional(),
  block_height: z.number().int().nonnegative().optional(),
  applied_rows: z
    .array(
      z.object({
        table: z.nativeEnum(SyncTableName),
        rowId: z.string().uuid().optional(),
        row_id: z.string().uuid().optional(),
        /**
         * Номер журнала, под которым строка лежит на сервере.
         *
         * Клиенту он нужен, чтобы знать версию своей строки: база правки — это
         * `last_server_seq` строки (версия, которую клиент видел, когда правил).
         * Без номера клиент узнаёт свою версию только по pull'у, а до pull'а база
         * протухает (сервер принял правку и поставил строке свежий номер журнала)
         * ⇒ следующая правка той же строки уходит в отказ «серверная копия
         * новее», и клиент роняет её с очереди — правка оператора теряется.
         *
         * Поле необязательное: сервер без него (старая выкатка) — клиент просто
         * ждёт pull'а, как и раньше.
         */
        serverSeq: z.number().int().nonnegative().optional(),
        server_seq: z.number().int().nonnegative().optional(),
      }),
    )
    .optional(),
  id_remaps: syncIdRemapsSchema.optional(),
  skipped: z.array(syncSkippedRowSchema).optional(),
  error: z.string().optional(),
  action: z.string().optional(),
  server_fingerprint: z.string().optional(),
});

export type SyncPushSubmitResponse = z.infer<typeof syncPushSubmitResponseSchema>;

export const syncPullResponseSchema = z.object({
  sync_protocol_version: z.number().int().min(1).default(2),
  sync_mode: z.enum(['incremental', 'force_full_pull']).default('incremental'),
  server_cursor: z.number().int(), // server_seq
  server_last_seq: z.number().int().default(0), // целевой watermark на момент ответа
  has_more: z.boolean(),
  changes: z.array(
    z.object({
      table: z.nativeEnum(SyncTableName),
      row_id: z.string().uuid(),
      op: z.enum(['upsert', 'delete']),
      payload_json: z.string(), // JSON строки для унификации
      server_seq: z.number().int(),
    }),
  ),
});

export type SyncPullResponse = z.infer<typeof syncPullResponseSchema>;
