-- Номенклатура (деталь) в строке производственной программы (промт КАРМАНА #876, п.13–15).
--
-- Владелец: «В план можно добавлять номенклатуру, а не только двигатели… Сейчас строка
-- плана — это двигатель (три колонки: идентификатор двигателя, марка, номер), деталей
-- в плане нет вовсе».
--
-- Что за колонки:
--   - `erp_production_program_rows.nomenclature_id` — id позиции номенклатуры
--     (детали). NULL — строка про двигателя, как у всех строк, заведённых до
--     миграции; старые программы читаются, печатаются и выгружаются как раньше
--     (инвариант, а не «переделка по ходу»);
--   - `erp_production_program_rows.nomenclature_name` — наименование детали
--     (снимок на момент добавления в план). NOT NULL DEFAULT '' — чтобы у
--     существующих строк было значение, а не NULL.
--
-- Отдельной колонки «вид позиции» нет: вид строки выводится из наличия
-- `nomenclature_id` (домен `productionProgramItemKind` в shared). Две колонки вместо
-- трёх — меньше места для рассинхрона между видом и данными.
--
-- Nullable у `nomenclature_id` — ровно как на клиенте (реплика Electron и Android):
-- иначе checkReplicaStrictness уронит pull.

ALTER TABLE erp_production_program_rows
  ADD COLUMN IF NOT EXISTS nomenclature_id uuid;

ALTER TABLE erp_production_program_rows
  ADD COLUMN IF NOT EXISTS nomenclature_name text NOT NULL DEFAULT '';
