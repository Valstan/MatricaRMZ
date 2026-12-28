# Трек B — инвентаризация оставшихся писателей EAV (заморозки C5 / E5 / шаг 5 платежей)

**Дата:** 2026-12-27 · **Основание:** письмо brain `2026-12-24-mandate-resume-track-b-freezes` (D-281);
планы `contract-cutover-2026-10.md` (C5), `engine-cards-strict-2026-10.md` (E5),
`contract-payments-strict-2026-10.md` (шаг 5).

**Зачем.** Перед заморозкой записи в EAV надо назвать **все** пути, которыми она ещё идёт:
триггеры БД, сервер, клиент, скрипты. Иначе заморозка либо не закроет дверь, либо закроет
её молча для рабочего пути.

## 0. Замер парка (27.12.2026, прод `client_settings`, read-only)

- 109 строк; видели за 7 дней — **14** машин, за 30 — **31**, за 90 — **67**.
- За 7 дней: `3.171.0` ×10, `3.170.0` ×2, `3.172.0` ×2.
- За 30 дней все версии ≥ `3.101.0`; двери появились в `v3.64.0` ⇒ **у активного парка двери есть**.
- Старые версии в таблице — в основном машины с `last_seen` месяцы назад.
- Вывод для предусловий C5/E5: парк на сборке с дверями — **да** (активные машины; старые строки — отдельный вопрос политики).

## 1. Общая картина: четыре слоя писателей

1. **Триггеры БД** (EAV → strict-зеркало): `trg_mirror_customer_contract_*`, `trg_mirror_engine_card_*`, `trg_mirror_contract_payments_attr`.
2. **Сервер:** generic `setEntityAttribute` (дверь `/admin/masterdata/entities/:id/set-attr` + скрипты),
   EAV-след дверей (`writeEavTrail`, `writeEngineCardEavTrail`), push-apply
   (`applyPushBatch`: generic EAV + EAV-след карточек), `syncWriteService` (след после push).
3. **Клиент:** локальный `setEntityAttribute` (`entityService.ts:376`, IPC `admin:entities:setAttr`),
   `setEngineAttribute` (`engineService.ts:2230`, IPC `engine:setAttr`) — пишут локальную реплику и
   уходят push'ем в `attribute_values`/`entities`; плюс отдельные UI-места.
4. **Скрипты** (`backend-api/src/scripts/*`), пишущие через `setEntityAttribute`.

Заморозка = гейт по **(тип сущности, код)** в обоих `setEntityAttribute` (сервер и клиент) + backstop
в `applyPushBatch` на `attribute_values`/`entities` + снос триггеров + перепись/вывод из EAV
оставшихся скриптов и клиентских мест. **Гейт только по коду не годится:** `customer_id`,
`number`, `comment` есть у разных типов.

## 2. C5 — договоры и контрагенты

**Статус (28.12.2026):** C5 выполнено в коде PR #2616 — гейт по паре (тип, код), push-backstop,
миграция 0161, EAV-след двери убран, клиентские писатели переведены на двери.

### 2.1 Триггеры (сносит заморозка)

- `0084`: `trg_mirror_customer_contract_entity` (на `entities`), `trg_mirror_customer_contract_attr`
  (на `attribute_values`) → `rebuild_erp_contract` / `rebuild_erp_counterparty` (переопределены в `0102`).

### 2.2 Сервер

| Писатель | Где | Что пишет | На заморозке |
|---|---|---|---|
| EAV-след двери | `services/contractStrictService.ts` (`writeEavTrail`, вызовы 330/411/498/558) | `number`, `internal_number`, `goz_*`, `date`, `due_date`, `customer_id`, `comment`, `contract_sections`, `contract_execution_parts` | убрать/выключить |
| Generic `setEntityAttribute` | `services/adminMasterdataService.ts:1403`; роут `routes/adminMasterdata.ts:231` | любой код контракта/контрагента | гейт (тип + код) |
| Generic push EAV | `services/sync/applyPushBatch.ts` (ветка `attribute_values`; также `entities`) | старые клиенты | backstop |
| `syncWriteService` | `services/sync/syncWriteService.ts` | идёт через `setEntityAttribute`/`recordSyncChanges` | закроется гейтом |

**Открытый вопрос:** создание/удаление сущности типа `contract`/`customer` через push `entities`
старым клиентом. После сноса триггеров строгая строка не появится, а EAV-сущность останется.
Нужно решить: гейт на `entities` по типу или политика «старый клиент получает громкий отказ».

### 2.3 Клиент

| Место | Что пишет | Статус |
|---|---|---|
| `ContractDetailsPage.tsx` (`setContractAttr`, ~1756) | ядро — дверью (`saveContractFields`), fallback — `admin.entities.setAttr` для вложений/произвольных дефов | вне заморозки (вложения); проверить, что `doorFieldFor` покрывает все ядерные коды |
| `CounterpartyDetailsPage.tsx` (`copy_to_new`, ~645) | `admin.entities.create` + `setAttr` для `name`, `inn`, `kpp`, `address`, `phone`, `email` | **EAV, ядро C5** → перевести на `contracts.counterparty.create` |
| `EngineDetailsPage.tsx` (`createMasterDataItem`, ~2159) | создание контракта: `admin.entities.create` + `setAttr('number')`; `~2662` — `setAttr('customer_id')` | **EAV, ядро C5** → дверь договора |
| `CounterpartyDetailsPage.tsx` (`saveAllAndClose`, ~379) | ядро — дверью (`COUNTERPARTY_CORE_CODES`), fallback — EAV | fallback вне заморозки |
| `AdminPage.tsx` (`admin.entities.setAttr`, ~189/749/776) | ручная правка атрибутов любых типов | закроется гейтом (осознанно) |

### 2.4 Скрипты

- `importContractsGoz.ts` — ядро уже дверями (`patchContractStrict`), `has_files` остаётся в EAV (вне заморозки).
- `mergeCounterparties.ts` — работает с EAV (`setEntityAttribute`/атрибуты контрагента) → переписать или вывести.
- `canonicalizeContractSectionKeys.ts` — пишет `contract_payments` и `contract_section_number` через EAV → переписать/вывести (C5 + платежи + E5).
- `fixContractCustomerDrift20261004.ts` — разовый, пишет `customer_id` через EAV → после применения вывести.
- `seedPortfolioDemo.ts` — dev/demo-сев на EAV (контракты/двигатели/платежи) → осознанно dev-only, на заморозке сломается.
- `backfillContractSectionTokens.ts` — пишет `contract_section_number` на двигателях (E5, см. ниже).

## 3. E5 — двигатели

**Статус (28.12.2026):** E5 выполнено, в `main` (PR #2617, squash `9a2c2ddd`) — гейт по паре (тип, код),
push-backstop, миграция `0162`, EAV-след убран, клиентские писатели переведены на strict-путь.

### 3.1 Триггеры

- `0105`/`0112`: `trg_mirror_engine_card_entity`, `trg_mirror_engine_card_attr` → `rebuild_erp_engine_card`.
  (Комментарии в 0133/0147/0148/0149 о колонках — сама функция переопределена в 0112; при заморозке снести.)

### 3.2 Сервер

| Писатель | Где | Что пишет | На заморозке |
|---|---|---|---|
| EAV-след двери карточки | `services/engineStrictService.ts:337` (`writeEngineCardEavTrail`), вызов `:567` | коды из `ENGINE_CARD_TRAIL_ORDER` (номер, клеймо+год, марка, даты, `customer_id`, `contract_id`, `contract_section_number`, цех, рекламации, флаги) | убрать |
| EAV-след push карточки | `applyPushBatch.ts:2100` (`diffEngineCardPushTrail`) + `syncWriteService.ts:734` (`writeEngineCardEavTrail`) | те же коды для старых клиентов | убрать |
| Generic `setEntityAttribute` | `adminMasterdataService.ts` / роут / скрипты | коды двигателя | гейт (тип + код) |
| Generic push EAV | `applyPushBatch.ts` (`attribute_values`, `entities`) | старые клиенты | backstop |
| Merge/dedupe | `services/engineDedupeService.ts` (401/414/778/793) | EAV-атрибуты, `merged_into` | переписать или оставить осознанным исключением |

### 3.3 Клиент

- `engineService.setEngineAttribute` (`electron-app/src/main/services/engineService.ts:2230`) — EAV-писатель; `engine:setAttr` IPC.
  Живые вызовы:
  - `EngineDetailsPage.saveAttr` — `attachments`, `passport_attachments`, `reclamation_attachments` (вне заморозки);
  - `engineReclamationMirror.ts` — 9 кодов `reclamation_*` (зеркало текущей рекламации для старых клиентов) → на E5 убрать/перевести;
  - `RepairChecklistPanel.tsx:1963` — `arrival_date` через `engines.setAttr` → **EAV, поле карточки** → перевести на push карточки;
  - `fileSearch.ts:968` — `attachments` (вне заморозки).
- Создание двигателя: `engines.create()` — deferred-id без EAV; карточка пишется push'ем `erp_engine_cards` (E3b).
- `EngineBulkIntakeDialog.tsx:416` (марка), `RepairChecklistPanel.tsx:1561` (узел/деталь) — не двигатель, вне цели.
- `AdminPage.tsx` — generic `admin.entities.setAttr` (закроется гейтом).

### 3.4 Скрипты

- `importEngineLedger.ts` — `setEntityAttribute` (`name` и др.) → переписать/вывести.
- `importEnginesFromCompletenessCsv.ts` — есть дверь `patchEngineCardStrict` (974), но остаётся fallback на `setEntityAttribute` (992/1006) → решить: на проде с strict — дверь, fallback убрать.
- `importEngineUnitsVMatrix.ts` — `setEntityAttribute('name')`.
- `importEngineBrandPartMatrix.ts` — `name` (марка; не карточка двигателя).
- `backfillContractSectionTokens.ts`, `canonicalizeContractSectionKeys.ts` — пишут `contract_section_number` (поле карточки двигателя) через EAV.
- `seedPortfolioDemo.ts` — dev/demo (двигатели на EAV).

## 4. Шаг 5 — платежи (`contract_payments`)

**Статус (28.12.2026):** шаг 5 в коде (ветка `fix/step5-payments-eav-freeze`) — `contract_payments`
закрыт гейтом на всех слоях, миграция `0163` сносит триггер/функции зеркала; `canonicalizeContractSectionKeys`
переписан на strict-слоты и строгие карточки; `backfillContractSectionTokens` читает strict;
`EnginePaymentsTab` читает `contractPaymentsStore`. `payments_json` остаётся замороженным
зеркалом эпохи cutover (C5 снял `rebuild_erp_contract`); `seedPortfolioDemo` (dev/demo) сломается громко.

### 4.1 Триггеры

- `0104`: `trg_mirror_contract_payments_attr` → `sync_contract_payments` (EAV → strict).
- `rebuild_erp_contract` (`0102:142`) читает `eav_attr_text(p_id, 'contract_payments')` → `payments_json`:
  при сносе триггера `payments_json` перестанет обновляться; по плану — перестаёт брать из EAV
  (источник — strict или null), это правка функции в той же миграции.

### 4.2 Сервер / скрипты

- Generic `setEntityAttribute` + `applyPushBatch` generic EAV для кода `contract_payments` — гейт/backstop.
- `contractStrictService.trailOf` платежи **не** пишет (проверено: в trail только поля патча договора).
- `resyncContractSlots.ts` — уже на strict (`writeSyncChanges` по слотам/платежам), EAV не пишет.
- `canonicalizeContractSectionKeys.ts:112` — всё ещё пишет EAV `contract_payments` → переписать/вывести.
- `seedPortfolioDemo.ts` — dev/demo (пишет `contract_payments`).
- `checkPaymentsParity.ts` — только чтение.

### 4.3 Клиент

- `contractPaymentsStore` / `contractPaymentsReplica` пишут строгие `erp_contract_payment_slots`/`erp_contract_payments` push'ем (шаг 4) — не EAV.
- Старые клиенты могут пушить `contract_payments` через `attribute_values` → backstop.
- `ContractDetailsPage` читает платежи из стора; `entityService.ts` упоминает `contract_payments` (проверить, что это чтение/гейт удаления, а не запись).

## 5. Предлагаемый порядок заморозки

1. **C5** (договоры/контрагенты): гейт `setEntityAttribute` (сервер + клиент) по паре (тип, код),
   backstop push, снос триггеров `trg_mirror_customer_contract_*`, убрать `writeEavTrail`,
   починить клиентские писатели (copy контрагента, создание договора из карточки двигателя).
2. **E5** (двигатели): то же + убрать EAV-след двери/push, рекламационное зеркало, `arrival_date`,
   `engineDedupeService`, скрипты-импортёры.
3. **Шаг 5 платежей**: гейт `contract_payments`, снос `trg_mirror_contract_payments_attr` и
   `sync_contract_payments`, правка `rebuild_erp_contract` (не читать EAV-платежи),
   `canonicalizeContractSectionKeys` → strict/вывод.

## 6. Открытые вопросы (решить до старта)

1. **`entities`-push старых клиентов** для типов contract/customer/engine: гейтить или полагаться на
   backstop/громкий отказ? После сноса триггеров строгая строка не появится.
2. **Политика старых версий:** 7д активных — 14 машин, все ≥3.170.0; 30д — 31, все ≥3.101.0;
   старые строки в `client_settings` — «не вернувшиеся» машины. Что делаем, если старая машина вернётся:
   громкий отказ (как R4b) — и на каком слое?
3. **Скрипты, которые сломаются на заморозке:** `mergeCounterparties`, `canonicalizeContractSectionKeys`,
   `importEngineLedger`, `importEngineUnitsVMatrix`, `backfillContractSectionTokens`,
   `importEnginesFromCompletenessCsv` (fallback), `seedPortfolioDemo`, `engineDedupeService` —
   переписать/вывести/разрешить поимённо.
4. **Клиентские EAV-писатели ядра:** copy контрагента, создание договора из карточки двигателя,
   `arrival_date` в чек-листе — чинить в том же релизе, что и заморозка.
5. **EAV-след дверей** — после заморозки старые клиенты перестают видеть правки новых; это и есть цель
   (парк на дверях), но надо решить, удалять след сразу или оставить «последний раз» на переходный период.

## 7. Что уже проверено по коду

- Триггеры/функции — `backend-api/drizzle/0084`, `0102`, `0104`, `0105`, `0112`.
- EAV-следы — `contractStrictService.ts`, `engineStrictService.ts`, `applyPushBatch.ts:2100`, `syncWriteService.ts:734`.
- Клиент — `CounterpartyDetailsPage.tsx`, `ContractDetailsPage.tsx`, `EngineDetailsPage.tsx`,
  `engineReclamationMirror.ts`, `RepairChecklistPanel.tsx`, `EngineBulkIntakeDialog.tsx`, `entityService.ts:376`.
- Скрипты — `importContractsGoz.ts`, `mergeCounterparties.ts`, `canonicalizeContractSectionKeys.ts`,
  `fixContractCustomerDrift20261004.ts`, `backfillContractSectionTokens.ts`, `importEngine*.ts`,
  `resyncContractSlots.ts`, `seedPortfolioDemo.ts`, `engineDedupeService.ts`.
