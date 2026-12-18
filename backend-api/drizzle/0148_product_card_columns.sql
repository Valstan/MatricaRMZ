-- Карточка продукции: номенклатурная позиция и вид экземпляра (заказ владельца
-- 17.12.2026).
--
-- ЗАДАЧА. «У нас есть сущность двигателя, по сути это и есть наша продукция
-- завода, просто там не только двигатели будут но и изделия… в карточке
-- двигателя выбирать не только марку двигателя но и другие типы номенклатуры».
--
-- ЧТО ДЕЛАЕМ. К карточке (той же `erp_engine_cards`) добавляем:
--   * `nomenclature_id` — позиция номенклатуры экземпляра: марка двигателя,
--     деталь или изделие. Одна ссылка: отдельных «марка + деталь» не заводим —
--     две двери к одному справочнику разъедутся;
--   * `product_type` — вид экземпляра: 'engine' | 'product' | 'part';
--   * `work_kind` — вид работ по изделию: 'repair' | 'manufacturing'
--     (переносится из `erp_product_cards.product_kind` при переезде карточек
--     изделий, Э2.2).
--
-- ПОЧЕМУ КОД ТИПА СУЩНОСТИ НЕ МЕНЯЕМ. Отчёты отбирают карточки ПО ТИПУ
-- (`electron-app/src/main/services/reports/presets/engines.ts:231,314,404,440`),
-- а права привязаны к типам (`shared/src/domain/ledgerAuthz.ts`). Переименование
-- кода типа сломало бы отчёты и права; карточка продукции остаётся карточкой
-- типа `engine`, различие ведёт поле `product_type`.
--
-- ЗЕРКАЛО EAV НЕ ТРОГАЕМ. Строгая карточка — зеркало EAV: триггер
-- `trg_mirror_engine_card_attr` пересобирает строку из живых атрибутов
-- (`rebuild_erp_engine_card`), и колонки вне его SET-списка он не трогает —
-- ровно как `engine_kind` (миграция 0133). Новые колонки живут ВНЕ этого
-- списка: их пишут серверная дверь и (в Э3) клиент, а пересборка зеркала их
-- не затирает.
--
-- Миграция аддитивная и идемпотентная: старые строки читаются как прежде
-- (`product_type` null ⇒ двигатель), старый клиент (3.169.0 на парке) новых
-- колонок не знает — в merge через COALESCE он их не затирает
-- (`applyPushBatch`, как для `engine_kind`).
--
-- СНЯТИЕ ЗНАЧЕНИЯ — только серверной дверью карточки (`patchEngineCardStrict`):
-- клиент присылает null, а COALESCE null не затирает ⇒ пуш не может «снять»
-- позицию. Это осознанно: значение ставит приём/правка на сервере.

ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS nomenclature_id uuid;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS product_type text;
--> statement-breakpoint
ALTER TABLE erp_engine_cards ADD COLUMN IF NOT EXISTS work_kind text;
--> statement-breakpoint

-- Границы значений: вид экземпляра и вид работ — закрытые списки.
-- NULL (старые карточки) — разрешён.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'erp_engine_cards_product_type_ck'
  ) THEN
    ALTER TABLE erp_engine_cards
      ADD CONSTRAINT erp_engine_cards_product_type_ck
      CHECK (product_type IS NULL OR product_type IN ('engine', 'product', 'part'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'erp_engine_cards_work_kind_ck'
  ) THEN
    ALTER TABLE erp_engine_cards
      ADD CONSTRAINT erp_engine_cards_work_kind_ck
      CHECK (work_kind IS NULL OR work_kind IN ('repair', 'manufacturing'));
  END IF;
END $$;
