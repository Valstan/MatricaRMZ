-- B5c-2 (план track-b-b5-b6-design-2026-12): флип инструмента и свойств на строгие таблицы.
-- Клиент пишет прямо в `erp_tool_instances` / `directory_tool_properties` и пушит их
-- (владелец строки — permission, masterdata.edit); EAV-коды tool/tool_property заморожены
-- в `shared/src/domain/eavFreeze.ts`. Зеркало-триггеры 0171 снимаются по имени; EAV-строки
-- остаются архивом. Фото и вложения (`photos`, `attachments`) остаются в EAV.

DROP TRIGGER IF EXISTS trg_mirror_erp_tool_instance_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_erp_tool_instance_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_erp_tool_instance_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_erp_tool_instance_attr();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_tool_property_entity ON entities;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_tool_property_entity();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_mirror_directory_tool_property_attr ON attribute_values;
--> statement-breakpoint
DROP FUNCTION IF EXISTS mirror_directory_tool_property_attr();
