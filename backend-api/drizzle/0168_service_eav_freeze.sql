-- B5a-2 2c: EAV-тип `service` заморожен; источник правды — строгая `directory_services`.
-- Снимаем остатки зеркала EAV → строгая таблица (0164/0166), поимённо и без CASCADE.
DROP TRIGGER IF EXISTS trg_mirror_directory_service_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_service_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_service_name_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_service_name_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_service_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_service_entity();
--> statement-breakpoint
