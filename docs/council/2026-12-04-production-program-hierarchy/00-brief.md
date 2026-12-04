# Бриф: каталогизация производственных программ — иерархия периодов, план/факт, график

**Дата:** 2026-12-04 · **Режим:** тройка+1 (4 ответа) · **Ведёт:** координатор нитки
**Зона задачи:** производственная программа (домен + клиентский экран) · **Советники:** `production` · `client` · `efficiency` · `necessity`

**Первая линза — глобальные обработчики:** готового обработчика «иерархия периодов ПП» нет (искали: реестр `docs/GLOBAL_MODULES.md`, кит домена `shared/src/domain/*`, экран `ProductionProgramPage.tsx`, сервисы `backend-api/src/services/productionProgramService.ts`) — подробности в [`05-global-lens.md`](05-global-lens.md). **Частичные совпадения есть и обязаны быть переиспользованы:** `shared/src/domain/listGrouping.ts` (группировка списка), `electron-app/src/renderer/src/ui/components/CollapsibleSection.tsx` (аккордеон), `electron-app/src/renderer/src/ui/components/MultiSeriesLineChart.tsx` (график без зависимостей), `shared/src/domain/dateTime.ts` (даты).

**Решение, которое принимается:** как встроить в модуль ПП календарную иерархию навигации (год → месяц → половина месяца → цех → ПП) с созданием программы из узла, счётчиками «заложено / выполнено в срок» без двойного счёта переносов и графиком план/факт — без новой сущности в БД и без миграций.

**Что уже известно (факты, не мнения):**

| Факт | Источник |
|---|---|
| Виды периода ПП: `two_weeks` (14 дней подряд) · `month` (календарный) · `custom`; **вид не хранится, а выводится из дат** | `shared/src/domain/productionProgram.ts:1097-1103`, `:1164-1175` |
| Период в БД — две колонки мс `period_start` / `period_end`; «половины месяца» в домене нет вовсе | `backend-api/src/database/schema.ts:2677-2678`; `shared/src/domain/ppeVacationSchedule.ts:18-30` (единственное «1–15 / 16–N» в проекте — график отпусков) |
| Одна ПП = один цех (`shop` — снимок имени, `workshop_id` — nullable-ссылка) и один период | `backend-api/src/database/schema.ts:2680`, `:2693` |
| Создание ПП: `createProgram()` — период «сегодня + 13 дней», цех `workshops[0]`, название собирается само | `electron-app/src/renderer/src/ui/pages/ProductionProgramPage.tsx:2006-2041` |
| Правка цеха и дат в карточке уже есть (инлайн, без диалога) | `ProductionProgramPage.tsx:1950-2004`, `:3181-3238` |
| Левая колонка ПП: два вида (карточки / вертикальные полоски 88 px) + раскрытый оверлей поверх программы | `ProductionProgramPage.tsx:2910-3015`, `:3778-3797`; ширина полоски — `utils/productionProgramLayout.ts:90` |
| Порядок списка ПП — по свежести правки, **не по календарю** | `utils/productionProgramLayout.ts:68-79`, `ProductionProgramPage.tsx:1238-1248` |
| Факт выполнения строки выводится из карточки двигателя: `ready` / `shipped` / `inWork` / `notStarted`; «в срок» сравнивается с **плановой датой отгрузки строки** `shippingPlanAt`, а не с периодом программы | `shared/src/domain/productionProgram.ts:993-1029` |
| Дата фактической отгрузки двигателя: `status_customer_sent_date` → `status_customer_accepted_date` → этап shipped → legacy `shipping_date` | `electron-app/src/main/services/engineService.ts:1523-1544`; домен — `productionProgramEngineDates` (`productionProgram.ts:125`) |
| У **деталей** (строки с `nomenclature_id`) даты выполнения нет и связи с нарядом нет — «выполнено» по ним не вычислимо | `backend-api/src/database/schema.ts:2786-2788`; `productionProgramService.ts:530-584` (валидация строки) |
| Один и тот же двигатель может стоять в нескольких ПП: уникального индекса по `engine_id` нет, серверных проверок дубля нет | `backend-api/src/database/schema.ts:2813-2815`, `productionProgramService.ts:628-765` |
| Графиковых библиотек в монорепо нет; есть свой SVG `MultiSeriesLineChart` (мульти-серийный, с тултипом), используется в `WarehouseAnalyticsPage` | `electron-app/src/renderer/src/ui/components/MultiSeriesLineChart.tsx:34`; `pages/WarehouseAnalyticsPage.tsx:263` |
| Аккордеон есть: `CollapsibleSection` (заголовок + бейдж количества + `defaultOpen`) | `electron-app/src/renderer/src/ui/components/CollapsibleSection.tsx:10-57` |
| Готовых деревьев и горизонтальных каруселей в проекте нет | разведка UI: `TreeView`/`role="tree"`/carousel не найдены |
| Обе таблицы ПП — server-owned в sync-контракте; права: `production_program.view` / `production_program.edit` | `shared/src/domain/ledgerAuthz.ts:143-144`; `docs/WRITE_DOORS.md:58-67` |

**Ограничения:**
- **Миграции и новые колонки — не хотим**: вид периода выводится из дат, значит «половину месяца» можно ввести в домене без правки схемы; схема — зона Схематора, и если миграция понадобится, это отдельный разговор.
- **Прод-данные не трогать**; чтение прод-данных — только read-only, если понадобится.
- ПП — зона параллельной нитки (`ProductionProgramPage.tsx`, `shared/src/domain/productionProgram.ts`); границы нитки объявляются в плане.
- Графики/деревья/карусели в монорепо **не вводим новыми библиотеками** — своё, без зависимостей (конституция, ст. 6).
- Эргономика оператора выше элегантности разработчика (конституция, ст. 2).

**Бюджет совета:** 4 советника, лимит ответа — 1 страница на советника (максимум 5 по правилам приёма).

**Критерий успеха совета:** вердикт, по которому завтра можно писать код без развилок: (1) определено, где живёт иерархия (домен или UI) и как не дублирует `listGrouping`; (2) определено правило «заложено / выполнено в срок» и правило дедупа переносов — однозначно и тестируемо; (3) сказано, что делаем с деталями, по которым факта нет; (4) назван способ встроить иерархию в экран ПП без второго колеса и без поломки печати/выгрузки; (5) сказано, чего НЕ делаем (в т.ч. «не делать» — законный вариант).
