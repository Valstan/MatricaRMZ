# 05 — Первая линза: глобальные обработчики

**Вопрос.** Есть ли уже готовый модуль, который делает «карточку продукции»?

## Что нашлось (источник факта — код)

| Что искали | Где | Что нашли |
|---|---|---|
| Карточка | `backend-api/src/database/schema.ts:949-991` | `erp_engine_cards` — зеркало карточки двигателя (id = `entities.id`) |
| Карточка | `backend-api/src/database/schema.ts:2859-2910` | `erp_product_cards` — карточка изделия (миграция `0146`, 09.12.2026) |
| Номенклатура ↔ справочник | `backend-api/src/database/schema.ts:1505-1560` | `erp_nomenclature`: `item_type`, `directory_kind`, `directory_ref_id`, `group_id` — мост «позиция номенклатуры → карточка справочника» уже есть |
| Зеркало справочника в номенклатуре | `backend-api/src/services/warehouseService.ts:831-859` | `ensurePartNomenclatureMirror`: `itemType: 'product'`, `directoryKind: 'part'`, `directoryRefId` — готовый образец для марок |
| Виды номенклатуры, требующие справочника | `backend-api/src/services/warehouseService.ts:1586-1599` | `KINDS_REQUIRING_DIRECTORY_REF` уже включает `engine_brand` |
| Марка двигателя | `backend-api/src/database/schema.ts:1096-1102`, `:956-957` | справочник `directory_engine_brands`; карточка двигателя хранит `engine_brand_id` + текстовую копию `engine_brand` |
| Журнал движения | `backend-api/drizzle/0146_product_items.sql:29-32` | `operations.engine_entity_id` → FK на `entities.id`: этапы любой карточки живут в общем журнале |
| Даты приёмки/отгрузки | `shared/src/domain/engineReclamation.ts` (`resolveEngineTruthDates`), `shared/src/domain/repairStages.ts` | у двигателя даты уже выводятся (приоритет рекламации над основным циклом) |
| Синх | `shared/src/sync/registry.ts:1114,1136` | `ErpEngineCards` и `ErpProductCards` — оба в контракте синка, оба пишутся клиентом (push) |

## Вердикт линзы

Глобальная линза: карточка — `erp_engine_cards` + `erp_product_cards` ·
дубль: **есть (дубль сущности, не копия кода)** · действие: **доработать
существующий модуль карточки — свести две карточки в одну «карточку
продукции», а не заводить третью**; мост «номенклатура ↔ справочник» уже
готов (`directory_kind` / `directory_ref_id`), новое ничего не нужно.

**Находка, меняющая план (не вчерашняя):** комментарий в
`electron-app/src/main/services/productItemsService.ts` о «pull-only» таблице
`erp_product_cards` — **неверный**: таблица в контракте синка
(`shared/src/sync/registry.ts:1136`), в реплике клиента несёт sync-колонки
(`electron-app/src/main/database/schema.ts:499-522`), владелец записи —
`permission` (`shared/src/domain/ledgerAuthz.ts:145-152`). Значит карточку
изделия можно завести **офлайн на планшете и отправить push'ем**, ровно как
карточку двигателя. Любая архитектура приёма «через сервер» была лишней.

**Непокрытое измерение:** есть ли уже готовое правило «даты приёмки и отгрузки
из этапов» — по найденному, нет: у двигателя правило другое (приоритет
источников, `resolveEngineTruthDates`), у изделия — не было вовсе. Общее
правило для обеих линеек — новый маленький домен (`stageDates.ts`), и оно
должно заменить/свестись с `resolveEngineTruthDates`, а не жить рядом.
