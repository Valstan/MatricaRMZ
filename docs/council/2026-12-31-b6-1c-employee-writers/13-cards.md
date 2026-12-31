# 13 — cards (Хранитель карточек): писатели HR-карточки сотрудника

**Вердикт (уверенность: средняя).** Дверь карточки остаётся одна — `saveEmployeeCardGated`, у неё
меняется только «нижний этаж»: HR-коды пишутся в локальную строгую `employees` (pending → push по
праву, офлайн сохраняется), auth/custom — в EAV; `attachments` остаётся EAV, `transfers` уходит в
`transfers_json`; заморозка `employee` и снятие триггеров-зеркал идут **одним PR** с переводом
`mergeEmployees` и прямых писателей `employeeAuthService`, иначе слияние дублей даёт полу-состояние.

## Варианты и цена

1. **Push-by-right из-под той же двери (рекомендую).** `saveEmployeeCardGated` делит `fields`:
   HR-коды → upsert строки `employees` (`sync_status='pending'`, право `employee` как у EAV), остальное —
   `setEntityAttribute`. Цена: синк-контракт `employees` из pull-only в push (снять `owner:'server'`,
   лимиты очереди). Риск: офлайн-правка должна биться о гейт заморозки, а не обходить его.
2. **Серверная pull-only дверь (как `department`).** Меньше работы в синке, но офлайн-оператор теряет
   правку HR-карточки — нарушает ограничение брифа «функциональность не убывает».
3. **Не делать / заморозить только коды.** Цена — тихая порча: `merged_into` и HR-поля отбиваются на
   слиянии (`employeeDedupeService.ts:450, 477`), а `upsertAttrValue` продолжает писать EAV мимо гейта
   (`employeeAuthService.ts:1030-1079`) — строгая строка и EAV разъезжаются без ошибки.

## Доменная добавка: дверь записи → куда попадёт значение

| Писатель | Дверь | Куда попадёт |
|---|---|---|
| `EmployeeDetailsPage` card:save (смешанные HR+custom, `:871-896`) | `saveEmployeeCardGated` → маршрутизация по коду | HR → `employees`, custom → EAV; `attachments` → EAV, `transfers` → `transfers_json` |
| `employees:setAttr` (`employees.ts:91-121`) | та же дверь, один код | то же; узкие права `role`/размеры сохраняются |
| гейт дублей «до» (`employeeCardWrite.ts:157`) | `getEntityDetails` | EAV + overlay строгой реплики (`entityService.ts:320-321`) — после фриза «до» не протухнет |
| `employeeAuthService` (`:1652-1671, 1683-1689`) | сейчас **прямой** `upsertAttrValue` мимо двери | после флипа: `full_name/role/section_id/telegram_login/max_login/ФИО` → строгая; `chat_display_name` → EAV |
| `mergeEmployees` (`:449-485`) | `setEntityAttribute` | перенос HR и `merged_into` → строгая строка; репойнт `ppe_*`/`timesheets` добавить до гашения |
| `employeeMergeService` (`:164, 176`) | `setEntityAttribute` по 8 HR-кодам | → дверь карточки |
| скрипты (`importEmployeesCsv`, `addWorkshopEmployees`) | `recordSyncChanges`/прямой SQL | HR → строгая `employees` |
| `admin:entities:setAttr/create` (`admin.ts:229, 307`) | EAV / masterdata | HR-коды закрывает гейт заморозки, создание — deferred + строгая строка |

**Разрыв чтения, который нельзя оставить:** `employees:get` при наличии реплики отдаёт только HR-колонки
(`employees.ts:75-76`; `employeeReplica.ts:265-273`) — `login`, `system_role`, custom исчезнут с карточки;
нужен оверлей EAV поверх реплики, как в `entityService.ts:320-321`.

## Чем проверяется за день

- Тест: записать каждый из замороженных кодов через `saveEmployeeCardGated` → локальная строка
  `employees` обновилась с `sync_status='pending'`, строка `attribute_values` не изменилась.
- Тест слияния: `mergeEmployees` на дубле с `login` и ссылкой из `ppe_issue_cards` → `employees.merged_into`
  выставлен, ссылки переведены или слияние честно заблокировано ДО гашения.
- Тест чтения: сотрудник с `login` + custom-полем → `employees:get` возвращает и HR, и auth/custom.
- Грепом по стенду: ни один писатель HR-кодов не вызывает `upsertAttrValue`/прямой insert.

## Что заставит передумать (фальсификатор)

Если на стенде после флипа хоть один путь (свой профиль, саморегистрация, импорт CSV, общий
`admin setAttr`, слияние) пишет HR-код в `attribute_values` и строгая строка при этом не меняется —
вердикт «одна дверь» неверен. Если офлайн-правка HR-поля через push-by-right невозможна без второго
гейта — неверен выбор варианта 1.

## Источники

`employeeCardWrite.ts:89, 135-219`; `ipc/register/employees.ts:72-80, 91-121, 133-148`;
`entityService.ts:320-321, 467-479, 539-561, 209-224, 573-585`;
`employeeReplica.ts:96-125, 162-191, 208-215, 256-273`;
`EmployeeDetailsPage.tsx:787, 871-896, 922-933`; `eavFreeze.ts:8-10, 76-127`;
`employeeDedupeService.ts:435-485`; `employeeMergeService.ts:164, 176`;
`employeeReferenceRepoint.ts:314-359, 598-685`;
`employeeAuthService.ts:1030-1079, 1652-1671, 1683-1689`;
`backend-api/src/database/schema.ts:2653, 2689, 2725, 2816`.

## Покрытие

- `dimensions_done`: клиентская дверь и гейт; маршрутизация смешанных кодов; реплика и её оверлей;
  чтение `employees:get`; серверные merge/репойнт/auth-писатели; гейт заморозки; колонки строгой таблицы.
- `dimensions_failed`: `android-app` (вне объёма); кто именно из общего модуля вложений пишет
  `attachments` для сотрудника — до строки не прослежено; детали `applyPushBatch`/`ledgerAuthzGuard`
  для push-варианта; `sectionGate`/membership — вне шага; прод-замеры не снимались (прод не трогаем).
