-- Чистые названия этапов ремонта: без слова «двигателя» (заказ владельца 22.12.2026).
-- Меняем только строки, где имя ещё совпадает с прежним каноном: если владелец
-- переименовал этап сам, его название не трогаем. Коды, порядок и архивы не меняются.
UPDATE "repair_stage_templates" SET "name" = 'Создание карточки', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'card_created' AND "name" = 'Создание карточки двигателя';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Приемка на завод', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'arrival' AND "name" = 'Приемка двигателя на завод';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Приемка на завод по рекламации', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'arrival_reclamation' AND "name" = 'Приемка двигателя на завод по рекламации';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Сборка', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'sborka' AND "name" = 'Сборка двигателя';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Обкатка', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'obkatka' AND "name" = 'Обкатка двигателя';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Отгрузка заказчику', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'shipped' AND "name" = 'Отгрузка двигателя заказчику';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Отгрузка заказчику по рекламации', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'shipped_reclamation' AND "name" = 'Отгрузка двигателя заказчику по рекламации';
--> statement-breakpoint
UPDATE "repair_stage_templates" SET "name" = 'Приемка заказчиком', "updated_at" = (extract(epoch from now()) * 1000)::bigint WHERE "code" = 'accepted' AND "name" = 'Приемка двигателя заказчиком';
