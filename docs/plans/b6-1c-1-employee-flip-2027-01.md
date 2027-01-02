# B6.1c-1 — флип HR-карточки: заморозка EAV-сотрудника и серверная дверь

**Статус:** ACTIVE — замер парка пропущен решением владельца 02.01.2027; флип ждёт снапшота БД и рабочего SSH.
**Мандат:** слово владельца 01.01.2027 — «порог 426 надо перешагивать и двигаться дальше».
**Основа:** совет 31.12.2026 ([`council/2026-12-31-b6-1c-employee-writers/99-verdict.md`](../council/2026-12-31-b6-1c-employee-writers/99-verdict.md)),
порог — [`council/2026-12-31-b6-426-park-threshold/99-verdict.md`](../council/2026-12-31-b6-426-park-threshold/99-verdict.md);
план трека — [`b6-eav-sync-cutover-2026-12.md`](b6-eav-sync-cutover-2026-12.md) §5.

## 1. Что делаем

Один необратимый релиз: EAV-коды сотрудника замораживаются, запись HR-полей идёт **только** через
серверную дверь, источник правды — строгая `employees`.

1. **Серверная дверь** `employeeStrictService` + роут (образец — `directoryDepartmentStrictService.ts`):
   пишет `entities` + строку `employees` (`sync_status:'pending'`, монотонный `updated_at`) и
   `recordSyncChanges`; права проверяются **на сервере по каждому полю** (HR — `employees.create`,
   `role` — отдельное право).
2. **Клиент:** `saveEmployeeCardGated` делит `fields` по `isFrozenEavAttr('employee', code)` — HR в
   строгую дверь **одним запросом** (иначе полузапись), auth/custom — в `setEntityAttribute`; гейт
   дублей и deferred-create сохраняются; локальное зеркало `mirrorEmployeeReplicaFromEav` снимается.
3. **`shared/src/domain/eavFreeze.ts`:** `employee` → список HR-кодов (тест `eavFreeze.test.ts`
   переписывается — он сейчас фиксирует, что сотрудник **не** заморожен).
4. **Админка:** ветка `employee` в `softDeleteEntity` (сегодня строку гасит триггер).
5. **Миграция `0178`:** поимённо `DROP TRIGGER trg_mirror_employees_entity / trg_mirror_employees_attr`
   и `DROP FUNCTION mirror_employees_entity / mirror_employees_attr / rebuild_employees` — без новых
   колонок и индексов. **Номер — `0179+` последней записью журнала** (грабля M258: мигратор выбирает
   по слоту/хэшу, а не по времени), и **не раньше зелёного порога** — в репозиторий `0178` не кладём до
   подтверждения.

## 2. Порядок (обязательный)

1. **Замер парка** (read-only, ежедневно): все активные за 7 дней машины ≥ 3.177.0. **Решение владельца
   02.01.2027: замер пропущен** (новогодние каникулы, живы два клиента) — шаг флип не блокирует.
2. **Снапшот БД** до `0178` (отката «вниз» без обратного бэкфилла `employees → EAV` нет).
3. Код флипа (пункты 1–4) — на ветке, гейты, стенд.
4. `0178` — последней записью журнала, тем же релизом.
5. **Флип одним окном:** релиз → миграция → сервер на новой схеме.
6. Приёмка: в `pg_trigger` / `pg_proc` нет трёх функций и двух триггеров; запись HR-кода старым путём →
   `forbidden:frozen_eav_attr:employee.<code>`.

## 3. Критерии приёмки (из вердикта совета)

- Права по полям на стенде: кадровик / кладовщик / viewer / editor / self — отказ называет поле и
  право; право держится на сервере, прямой HTTP без прав даёт 403.
- Слияние дублей и репойнт: `employees.merged_into` выставлен, полу-состояния не остаётся.
- Приватность pull: `birth_date` / `hire_date` не уезжают (правило `employeeAttrVisibility.ts`).
- Чтение: `employees:get` отдаёт HR + auth/custom; сохранение custom не затирает.
- CDP-смоук `verifier-electron` (9 сценариев): карточка сохраняется одним запросом, дубли блокируются до
  записи, custom и вложения на месте.

## 4. Грабли

- **M258** — нумерация миграций по слоту/хэшу, а не по времени.
- **M284** — полный pull чистит server-managed реплики; строки-сироты строгих таблиц переживают
  пересборку.
- **Строки-сироты `erp_engine_cards`:** удаление двигателя гасит только `entities` — отдельный пункт
  ([`pending/b6-2-orphan-strict-engine-cards.md`](../pending/b6-2-orphan-strict-engine-cards.md)).
- **Порог 426 держим включённым** до конца флипа: он страхует от необновившихся клиентов; после флипа
  гасится решением владельца.

## 5. Точки входа по коду (замер 01.01.2027)

- **Серверная дверь — образец:** `backend-api/src/services/directoryDepartmentStrictService.ts` (create/patch/delete +
  `recordSyncChanges` из `services/sync/syncChangeService.js`, `rejectUnknown` — отказ по неизвестному полю).
  Роут сотрудников и место монтирования — в `backend-api/src/routes/` (по образцу `routes/departments.ts`).
- **Клиентская запись карточки:** `electron-app/src/main/services/employeeCardWrite.ts:135` —
  `saveEmployeeCardGated` (сегодня пишет HR-поля через `setEntityAttribute`; после флипа — делить `fields`
  по `isFrozenEavAttr('employee', code)` и отправлять HR **одним** запросом в строгую дверь).
- **Локальное зеркало, которое снимается:** `electron-app/src/main/services/employeeReplica.ts:67` —
  `mirrorEmployeeReplicaFromEav` (вызывается из `entityService.setEntityAttribute`/`softDeleteEntity`).
- **Заморозка кодов:** `shared/src/domain/eavFreeze.ts:76-127` — в `FROZEN_EAV_ATTRS` добавляется `employee`
  со списком HR-кодов; `isFrozenEavAttr` (`eavFreeze.ts:140`) сразу начнёт отвечать по типу `employee`.
- **Тесты, которые придётся переписать:** `shared/src/domain/eavFreeze.test.ts` (сегодня фиксирует, что
  сотрудник **не** заморожен) и `electron-app/src/main/services/employeeCardWrite.test.ts` (запись карточки).

## 6. Открытое

- Парк ниже порога — ежедневный замер и `reinstall` для молчащих машин:
  [`pending/b6-2-park-below-threshold.md`](../pending/_archive/b6-2-park-below-threshold.md).
- Потеря офлайна не-ключевых HR-полей — принята владельцем 31.12.2026 (серверная дверь, pull-only).
