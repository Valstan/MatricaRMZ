# B6.2-1 — снятие EAV-базы карточки и списка, новые строгие колонки, вложения и part_ids

**Статус:** ACTIVE — B6.2-1a снял EAV-базу чтения карточки и списка; B6.2-1b-i (колонки и бэкфилл,
PR #2683), B6.2-1b-ii (запись вложений дверью, синх-контракт и клиентские реплики, PR #2685) и
B6.2-1b-iii (контрактные колонки договора, PR #2686) сделаны. Дальше — заморозка кодов вложений
и снятие EAV-подложки (решение владельца 02.01.2027: замер парка пропущен).
**Мандат:** слово владельца 01.01.2027 — «Начать B6.2-1: снять EAV-базу карточки и списка, добавить
строгие колонки, вложения и part_ids».
**Основа:** план трека [`b6-eav-sync-cutover-2026-12.md`](b6-eav-sync-cutover-2026-12.md) §5; совет B6.2
([`council/2027-01-01-b6-2-readers/99-verdict.md`](../council/2027-01-01-b6-2-readers/99-verdict.md),
«Не делается сейчас»); решения владельца 31.12.2026 и 01.01.2027.

## 1. Замер по проду (read-only, 01.01.2027)

| Вопрос | Ответ |
|---|---|
| живых двигателей / строгих карточек | 2663 / 2662 |
| двигателей без живой строгой карточки | **1** — и он ПУСТОЙ (в EAV по нему тоже ничего нет) |
| `engine_number` лежит только в EAV | **0** двигателей |
| статусный флаг «истина только в EAV» | **0** по всем восьми флагам (в EAV 2333 истинных значений — все зеркалятся в строгой строке) |
| пробелы строгой строки | `arrival_date` — 638 двигателей, `contract_id` — 10 ⇒ их пока закрывает EAV-подложка |
| вложения/части в EAV | `attachments` — 792 строки (из них по двигателям 220), `part_ids` — 361, `passport_attachments` — 7, `reclamation_attachments` — 16, `photos` — 5 |
| строгих колонок под новые коды | `erp_engine_cards` без `engine_phase`, `engine_reservation`, `acceptance_at`, `counterparty_id`; `erp_contracts` без `status`, `engine_count_total`, `contract_amount_rub` |

Вывод вердикта («передумаем, если замер покажет движки без строки `erp_engine_cards`») — условие
выполнено: такой движок один и пустой, данных в нём нет ни в EAV, ни в строгой строке.

## 2. Линзы

```
Глобальная линза: готовый модуль есть — строгая реплика `erp_engine_cards` и её клиентская
копия; новый слой не заводим, переносим источник правды внутрь существующего. Дубль: нет.
Заводская линза: участок — карточка и список двигателей · кормит ли затор — нет (затор в
подборе деталей из обезличенного фонда) · не ломает ли инвариант потока — нет: утиль, отгрузка
и приёмка в списке теперь читаются из строки, которую пишет дверь, а не из мёртвого EAV-следа.
```

## 3. B6.2-1a — снятие EAV-базы чтения (сделано в этом PR)

1. **Список двигателей** (`electron-app/src/main/services/engineService.ts`) — EAV был БАЗОЙ, а строгая
   реплика накрывала девять кодов и только если была «свежее». Статусные флаги и даты статусов
   (утиль, отгрузка, принятие) список брал **из EAV**, где после заморозки (`0162`) значения нет:
   дверь пишет только строгую строку. Теперь база — реплика по **всем** замороженным кодам
   (`ENGINE_CARD_EAV_CODES`), EAV закрывает только пробелы.
2. **Помощник** `electron-app/src/main/services/engineStrictBase.ts` — правило одно на карточку и
   список: значение из реплики главнее; `null` в реплике — «не задано», и тогда пробел закрывает EAV;
   флаг из реплики главнее даже когда он снят (EAV-след после заморозки не пишется, старый `true`
   в EAV — устаревший след, а не состояние карточки).
3. **Карточка** (`engineCardWrite.ts`) уже читалась «строгая реплика поверх EAV» — правило совпало с
   новым, отдельной правки не потребовалось.

Что НЕ снято в этом PR (и почему): renderer-фолбэк `engines:card:get` (без строки реплики renderer
берёт EAV-атрибуты) — его снимаем **после** серверного бэкфилла, иначе легаси-карточка без строки
реплики покажет пустую карточку.

## 4. B6.2-1b — новые строгие колонки, вложения и part_ids

**B6.2-1b-i (сделано):** серверная строгая сторона — колонки, бэкфилл и доступ к файлам.

- **Миграция `0179_engine_cards_strict_columns.sql`** (последняя запись журнала, `when` строго больше
  предыдущей — грабля M258):
  - `erp_engine_cards`: `engine_phase`, `engine_reservation`, `acceptance_at`, `counterparty_id`,
    `attachments_json`, `passport_attachments_json`, `reclamation_attachments_json`;
  - `directory_services`: `part_ids_json` (список деталей услуги — в EAV код `part_ids`, 361 строка;
    по замеру в EAV `part_ids` лежит только у типа `service`, у двигателя его нет);
  - **бэкфилл из EAV**: новые колонки наполняются безусловно (значение есть только в EAV);
    пробелы существующих колонок (`arrival_date` — 638 движков, `contract_id` — 10) — только у строк,
    которых дверь ещё не касалась (строка старше заморозки EAV, миграция `0162`): у них NULL значит
    «не задано», а у строк после заморозки NULL — «оператор снял», и воскресить его нельзя;
  - стенд: миграция накатывается, «схема сверена — расхождений нет»; перенос значения из EAV в
    строгую колонку проверен фикстурой (значение уехало в `attachments_json`, фикстура убрана).
- **Доступ к файлам** (`fileAccessService`): ветка 10 — вложения двигателя из строгой карточки
  (`attachments_json`, `passport_attachments_json`, `reclamation_attachments_json`) по праву
  `engines.view`; тесты — 6 проверок (доступ с правом, без права, подстрока id не выдаёт,
  отсутствующие колонки не роняют проверку).

**B6.2-1b-ii (сделано, PR #2685) — перевод записи вложений на дверь:**

Рендер (`EngineDetailsPage`) и фоновый автодобор (`fileSearch`) пишут вложения через
`engines:card:save` / `saveEngineCardGated`; строгие JSON-колонки клиентской реплики —
миграция `0047` и шаг схемы `23→24` (desktop, android, web); поля в синх-контракте
(`erpEngineCardRowSchema`, `ERP_ENGINE_CARD_FIELDS`), `applyPushBatch`, публикаторе и pull.
Сторож — `engineCardAttachments.guard.test.ts`. Осталось (пункт 3 ниже) — заморозка кодов и
снятие renderer-фолбэка после перехода парка на новую сборку.

1. **Путь записи.** Сейчас вложения карточки пишутся через общий EAV-путь
   (`EngineDetailsPage.saveAttr` → `engines.setAttr`), а читаются из `props.engine.attributes`.
   Пока так, добавленные строгие колонки устаревают ⇒ переводим запись на дверь карточки
   (`engines:card:save` с полем `attachments`), а чтение — на строгую колонку.
2. **Синх-контракт.** Только после этого — DTO (`shared/src/sync/dto.ts`) и реестр
   (`shared/src/sync/registry.ts`): поля реестра и ключи zod-схемы обязаны совпадать
   (сторож `shared/src/sync/engineCardsRegistry.test.ts`), плюс клиентские колонки
   (`electron-app/src/main/database/schema.ts`, миграция `0047`, и её копии в
   `electron-app/src/main/database/migrate.ts`, `android-app/src/db/migrate.ts`,
   `client-core/src/db/migrations/clientSchemaCompatible.ts`) и `CODE_TO_COL` реплики.
3. **Заморозка кодов** `attachments`/`passport_attachments`/`reclamation_attachments` для типа
   `engine` — после того, как парк перейдёт на новую сборку; тогда EAV-подложка вложений
   снимается, и renderer-фолбэк `engines:card:get` больше не нужен.
4. **Контрактные колонки договора** (`status`, `engine_count_total`, `contract_amount_rub`) —
   сделано (PR #2686): миграция `0180` с бэкфиллом из EAV, дверь договора, синх-контракт и
   клиентские реплики (миграция `0048`, шаг схемы 24→25).

## 4.1 Разведка: кто какие вложения хранит (замер по проде, read-only)

| Тип | Код | Живых строк |
|---|---|---|
| engine | `attachments` | 220 |
| engine | `passport_attachments` | 7 |
| engine | `reclamation_attachments` | 16 |
| contract | `attachments` | 85 |
| employee | `attachments` | 415 |
| service | `part_ids` | 361 |
| product / tool | `photos` | 2 / 2 |

`photos` к двигателю не относятся (товар и инструмент) — в карточку двигателя они не идут.

Порядок — expand/contract (так решил совет-«schema»: «нужны миграции, бэкфилл и расширение
`fileAccessService` — по `schema`, expand/contract с окном флипа»).

### 4.1 Expand (миграции `0179`+ — только последней записью журнала, грабля M258)

1. **`0179_engine_cards_backfill_from_eav.sql`** — заполнить ПУСТЫЕ колонки строгой карточки из живых
   EAV-значений (`arrival_date` — 638, `contract_id` — 10 и далее по всем кодам). Механика — тем же
   набором вспомогательных функций `eav_attr_text / eav_attr_ms / eav_attr_uuid / eav_attr_bool`,
   что пользовало зеркало `0105`/`0112` (функции живы, а зеркало снято миграцией `0162`).
   Перезаписывать НЕЛЬЗЯ: колонка, заполненная дверью, новее EAV-следа.
2. **`0180_engine_cards_new_columns.sql`** — в `erp_engine_cards`:
   `engine_phase text`, `engine_reservation text`, `acceptance_at bigint`, `counterparty_id uuid`,
   `attachments_json text`, `passport_attachments_json text`, `reclamation_attachments_json text`,
   `photos_json text`, `part_ids_json text` — по образцу `employees.attachments_json` (B6.1a).
3. **`0181_contracts_new_columns.sql`** — в `erp_contracts`: `status text`,
   `engine_count_total integer`, `contract_amount_rub bigint` + бэкфилл из EAV договора.

### 4.2 Проводники (по коду на 01.01.2027)

- **Дверь двигателя** — `backend-api/src/services/engineStrictService.ts`: схема патча
  (`engineCardPatchSchema`, строки 47–132) и запись (`patchEngineCardStrict`) — новые поля в
  `ENGINE_CARD_PATCH_KEYS`, иначе `rejectUnknown` отобьёт «неизвестные поля карточки двигателя».
- **Дверь договора** — `backend-api/src/services/contractStrictService.ts` — те же поля договора.
- **Синх-контракт** — `shared/src/sync/dto.ts` (`erpEngineCardRowSchema`, `erpContractRowSchema`) и
  `shared/src/sync/registry.ts` (`ERP_ENGINE_CARD_FIELDS`, `ERP_CONTRACT_FIELDS`): поля реестра и
  ключи zod-схемы обязаны совпадать — сторож `shared/src/sync/engineCardsRegistry.test.ts` роняет
  расхождение.
- **Клиент** — `electron-app/src/main/database/schema.ts` (колонки реплики) + миграция
  `electron-app/drizzle/00XX_*.sql`; клиентский strictness-гейт (`checkReplicaStrictness`) требует
  ту же nullability, что на сервере.
- **Доступ к файлам** — `backend-api/src/services/fileAccessService.ts`: ветки на новые JSON-колонки
  (по образцу веток 8 и 9 — право `employees.view` / `engines.view`, `jsonContainsId`).

### 4.3 Contract (решение владельца 02.01.2027: замер парка пропущен)

- Заморозить коды `attachments`, `photos`, `part_ids` для типа `engine` (заморозка в
  `shared/src/domain/eavFreeze.ts` + серверный гейт) — тогда EAV-подложка вложений снимается.
- Снять renderer-фолбэк `engines:card:get` и EAV-подложку записи вложений.
- Поднять порог 426 на версию этого релиза (как сделано для 3.177.0) — барьер страхует от
  необновившихся клиентов.

## 5. Грабли

- **M258** — номера миграций `0179+` строго последней записью журнала, `when` больше предыдущей.
- **M284** — полный pull чистит server-managed реплики; строки-сироты строгих таблиц переживают
  пересборку (отдельный пункт: `pending/b6-2-orphan-strict-engine-cards.md`).
- **Порог 426** держим включённым до конца флипа; парк ниже порога — ежедневный замер
  (`pending/_archive/b6-2-park-below-threshold.md`).

## 6. Критерии приёмки

- Список и карточка читают строгую реплику как базу; EAV закрывает только пробелы (тест
  `engineStrictBase.test.ts`, 8 проверок).
- Стенд (01.01.2027, не прод): движок + флаг утиля через дверь карточки → список показывает
  `isScrap=true`, при этом EAV-строки с этим флагом нет ни на клиенте, ни на сервере ⇒ значение пришло
  из строгой реплики (5/5 проверок);
- Стенд: карточка двигателя и список «Продукция» показывают утиль/отгрузку по данным дверной
  строки (не по EAV-следу).
- Гейты: `shared build` → `typecheck` → `typecheck:test` → `lint` → `lint:release` → `test`.
- Для B6.2-1b: замер после бэкфилла — `arrival_date` и `contract_id` в строгой строке совпадают с
  EAV (расхождений 0), а на клиенте карточка легаси-движка (без строки реплики до бэкфилла)
  показывает те же значения, что и раньше.
