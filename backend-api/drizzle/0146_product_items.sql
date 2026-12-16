-- Новая доменная сущность «Изделие» (продукция) — заказ владельца 09.12.2026.
--
-- Проблема, которую закрывает миграция: редукторы, каркасы и прочая продукция,
-- которые заводят на ремонт или изготовление по заказу, сейчас заводятся как
-- ДВИГАТЕЛИ. Из-за этого они попадают в отчёты по двигателям, в сводки «готовая
-- продукция» и в прогноз сборки, и оператор не может отличить «двигатель ДМ-37 в
-- ремонте» от «редуктор Р-100 по договору 239».
--
-- Почему НЕ «ещё одна колонка в erp_engine_cards»:
--   Отчёты по двигателям отбирают карточки ПО ТИПУ СУЩНОСТИ
--   (`electron-app/src/main/services/reports/presets/engines.ts`: `entity.typeId !==
--   engineTypeId` → continue). Карточка другого типа в них не попадает ПО
--   ПОСТРОЕНИЮ — без единой правки в каждом отчёте. Сливать таблицы значило бы
--   переписать фильтры во всех отчётах, и каждый забытый фильтр означал бы ровно
--   ту ошибку, которую владелец и хочет убрать.
--
-- Миграция чисто АДДИТИВНАЯ:
--   - три новые таблицы (карточка изделия, реестр номеров, линейка этапов);
--   - одна новая nullable-колонка в строках производственной программы.
--   Существующие строки не трогаются: у них `product_id` = NULL, и вид позиции
--   плана по-прежнему выводится как раньше (двигатель/деталь).
--
-- Отдельного поля «вид позиции» в плане не появляется — вид ВЫВОДИТСЯ из данных
-- (`shared/src/domain/productionProgram.ts`, `productionProgramItemKind`): есть
-- `product_id` — изделие, иначе есть `nomenclature_id` — деталь, иначе двигатель.
-- Два указателя на одном виде дали бы два источника правды и рассинхрон.

-- ── Карточка изделия ───────────────────────────────────────────────────────
-- `id` = `entities.id` карточки типа `product_item` (как у `erp_engine_cards`),
-- чтобы журнал `operations` (этапы, наряды) работал с изделием без правок
-- протокола синка: `operations.engine_entity_id` — это FK на `entities.id`,
-- то есть на любую карточку, а не только на двигатель.
--
-- Принадлежность «ремфонд или заказ» ХРАНИТЬ НЕЛЬЗЯ — она выводится из
-- `contract_id`: договора нет ⇒ изделие на ремфонде, договор есть ⇒ по заказу.
-- Хранимый флаг разошёлся бы с договором при первом же переносе изделия из
-- фонда в заказ.
--
-- FK намеренно нет (как у `contract_id` в движениях и у ссылок карточки
-- двигателя): это зеркала и мягкое удаление — удаление строки не должно ломать
-- карточку и её историю.
CREATE TABLE IF NOT EXISTS "erp_product_cards" (
  "id" uuid PRIMARY KEY,
  "product_number" text,
  "product_name" text,
  -- `repair` (ремонт по заказу) | `manufacturing` (изготовление): те же два
  -- слова, что у видов нарядов.
  "product_kind" text,
  "nomenclature_id" uuid,
  -- NULL — изделие числится на ремфонде (складской фонд); задан — по заказу.
  "contract_id" uuid,
  "contract_section_number" text,
  "customer_id" uuid,
  "workshop_id" uuid,
  "arrival_date" bigint,
  "shipping_date" bigint,
  -- Денормализованное текущее место изделия; источник истины — этапы в журнале.
  "current_stage_code" text,
  "current_stage_at" bigint,
  "product_note" text,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  "deleted_at" bigint,
  "sync_status" text NOT NULL DEFAULT 'synced',
  "last_server_seq" bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "erp_product_cards_number_idx"
  ON "erp_product_cards" ("product_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "erp_product_cards_contract_idx"
  ON "erp_product_cards" ("contract_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "erp_product_cards_nomenclature_idx"
  ON "erp_product_cards" ("nomenclature_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "erp_product_cards_seq_idx"
  ON "erp_product_cards" ("last_server_seq");

-- ── Реестр выданных номеров изделий ───────────────────────────────────────
-- По образцу `erp_engine_numbers`: строка = один выданный номер, не удаляется
-- никогда. Это и история, и гарантия, что номер не выдадут второй раз.
CREATE TABLE IF NOT EXISTS "erp_product_card_numbers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "product_number" text NOT NULL,
  "product_id" uuid,
  "issued_year" integer,
  "issued_by" text,
  "issued_at" bigint NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  "deleted_at" bigint,
  "sync_status" text NOT NULL DEFAULT 'synced',
  "last_server_seq" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "erp_product_card_numbers_number_year_uq"
  ON "erp_product_card_numbers" ("product_number", "issued_year")
  WHERE "deleted_at" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "erp_product_card_numbers_seq_idx"
  ON "erp_product_card_numbers" ("last_server_seq");

-- ── Линейка этапов изделия ────────────────────────────────────────────────
-- ОТДЕЛЬНЫЙ справочник, а не строки в `repair_stage_templates`: линейка изделия
-- другая (у изделия нет разборки и обкатки двигателя), и смешивать их нельзя —
-- отчёт по двигателям читает этапы по коду операции.
--
-- Вне контракта синхронизации, как `repair_stage_templates` и `work_sheet_types`:
-- ведёт сервер, клиент ходит по REST.
CREATE TABLE IF NOT EXISTS "product_stage_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code" text NOT NULL,
  "name" text NOT NULL,
  "sort_order" integer NOT NULL DEFAULT 0,
  "side_branch" boolean NOT NULL DEFAULT false,
  "updated_at" bigint NOT NULL,
  "updated_by" text,
  "archived_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "product_stage_templates_code_uq"
  ON "product_stage_templates" ("code")
  WHERE "archived_at" is null;

-- ── Изделие в производственной программе ──────────────────────────────────
-- Третий вид позиции готовой продукции. Nullable: у всех существующих строк
-- (двигателей и деталей) `product_id` = NULL, и вид позиции выводится как
-- прежде — старые планы читаются ровно так же.
--
-- Наименование и номер изделия — снимки на момент добавления в план (как
-- `nomenclature_name` у деталей): карточка изделия может прийти не сразу, а
-- пустая позиция на листе хуже, чем снимок.
ALTER TABLE erp_production_program_rows
  ADD COLUMN IF NOT EXISTS product_id uuid;
--> statement-breakpoint
ALTER TABLE erp_production_program_rows
  ADD COLUMN IF NOT EXISTS product_name text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE erp_production_program_rows
  ADD COLUMN IF NOT EXISTS product_number text NOT NULL DEFAULT '';

-- ── Тип карточки изделия ───────────────────────────────────────────────────
-- Код `product` уже занят номенклатурой/товарами (`entity_types.code`), поэтому
-- у изделия СВОЙ код — `product_item`. Переиспользование `product` сломало бы
-- правило link-полей и запись номенклатуры (`shared/src/domain/linkFieldRules.ts`).
--
-- Регистрация типа на сервере: карточки создаёт клиент (цех с планшета, офлайн),
-- а тип нужен обеим сторонам. Клиент регистрирует типы сам при первом открытии
-- раздела (`ensureAttributeDefs`), поэтому строка добавляется идемпотентно.
INSERT INTO "entity_types" ("id", "code", "name", "created_at", "updated_at", "sync_status")
VALUES (
  gen_random_uuid(),
  'product_item',
  'Изделие',
  (extract(epoch from now()) * 1000)::bigint,
  (extract(epoch from now()) * 1000)::bigint,
  'synced'
)
ON CONFLICT ("code") DO NOTHING;
