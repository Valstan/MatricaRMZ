# Карта функций «Матрицы РМЗ»

Единый справочник того, что есть в программе: разделы, функциональные блоки,
списки с управляющими кнопками, отдельные действия, сущности — и связи между
ними. Нужен, чтобы владелец мог точно назвать раздел или функцию в задании на
разработку, а разработчик (или агент) не искал каждый раз заново и не путал
названия.

**Данные:** [`modules.json`](modules.json) — массив записей.
**Проверка актуальности:** [`scripts/feature-map/check-feature-map.mjs`](../../scripts/feature-map/check-feature-map.mjs)
(сборка — `build-feature-map.mjs`).
**Гейт в CI:** `.github/workflows/test.yml`, шаг «Check feature map» +
сторож `electron-app/src/main/services/featureMap.guard.test.ts`.

## Формат записи

```json
{
  "id": "tab.engines",
  "title": "Двигатели",
  "aliases": ["Карточки двигателей", "Список двигателей"],
  "kind": "list",
  "code": {
    "route": "engines",
    "component": "EnginesPage",
    "path": "electron-app/src/renderer/src/ui/pages/EnginesPage.tsx"
  },
  "summary": "Список двигателей (карточек двигателей) с управляющими кнопками.",
  "links": ["menu.production", "ent.engine", "mod.list-kit"],
  "ownerRenameable": true
}
```

| Поле | Смысл |
|---|---|
| `id` | Устойчивый машинный идентификатор. Вид: `menu.<группа>`, `tab.<ключ вкладки>`, `mod.<модуль>`, `act.<действие>`, `ent.<сущность>`. Не переименовывается при правке названий. |
| `title` | Каноническое название (рус., в терминах оператора). **Одно название — одна сущность.** |
| `aliases` | Прежние и разные варианты названия: ищем по ним тоже. |
| `kind` | `screen` — экран/вкладка; `module` — функциональный блок; `list` — список с управляющими кнопками; `action` — отдельное действие/кнопка; `entity` — сущность/объект. |
| `code.route` | Ключ вкладки (`TabId`) — так раздел называется в коде. |
| `code.component` | React-компонент, который рисует раздел. |
| `code.path` | Путь к файлу от корня репозитория. |
| `code.label` | Точная надпись на кнопке (для действий конкретной страницы) — по ней проверка ловит переименование кнопки. |
| `summary` | Назначение в одну строку. |
| `links` | Связи с другими узлами (id из этой же карты). |
| `ownerRenameable` | `true` — владелец может переопределить показываемое название прямо в программе (см. «Правки владельца»). |
| `status` | Для списков: состояние относительно общего «кита списков» — `on-kit` / `pending` / `out-of-scope` (из `ui/listKitRegistry.ts`). |

## Откуда берётся канон

1. **Разделы** — `shared/src/domain/uiSections.ts` (`MENU_TAB_LABELS`, `GROUP_LABELS`,
   `DEFAULT_GROUP_TABS`). Это единственный реестр разделов: его читают и меню, и
   сервер (дайджест, отчёты «Иваныча»), поэтому канон названия раздела — оттуда.
2. **Карточки** — `electron-app/src/renderer/src/ui/App.tsx`, словарь `appTabTitle`.
3. **Штатные кнопки списка** — `electron-app/src/renderer/src/ui/components/List*.tsx`
   (общий «кит» — одна кнопка на все списки).
4. **Кнопки меню** — `electron-app/src/renderer/src/ui/shellV2/menuActions.ts`.
5. **Сущности** — `shared/src/domain/auditObject.ts` (виды объектов и их разделы),
   `shared/src/domain/globalSearch.ts` (виды поиска), таблицы из
   `backend-api/drizzle/*.sql`.

Карта **не выдумывает**: узла, которого нет в коде, в ней нет. Всё, чего в коде
нет, помечено прямо в назначении (например, у раздела «Админ» отдельного экрана
нет — раздел перемещён в карточку сотрудника; раздела «Фотодокументы» в меню нет:
фотографии живут в модулях `mod.engine-photos`, `mod.file-search`, `mod.attachments`).

## Найденные расхождения в именовании

Правило разбора: **канон — реестр разделов**, остальные варианты живут в `aliases`,
чтобы поиск по карте находил и по старым словам. Проверено по коду (файл:строка).

| Канон | Другие варианты в коде | Где расходится |
|---|---|---|
| Контракты | Договоры, Договор | `shared/src/domain/auditObject.ts:216`, `backend-api/src/routes/changes.ts:287`, `backend-api/src/services/emptyCardsService.ts:57`, `shared/src/domain/reports.ts:1263` |
| Мой круг | История | `electron-app/src/renderer/src/ui/App.tsx:642` (словарь `appTabTitle`) |
| Документы | Складские документы | `electron-app/src/renderer/src/ui/App.tsx:697` |
| Этапы ремонта | Этапы работ, Ведомость, Ведомость работ | `shared/src/ipc/types.ts:4063`, `shared/src/domain/engineHistoryFeed.ts:39`, `electron-app/src/main/services/workSheetSearch.test.ts:401` |
| Этап ремонта (сущность) | Узлы, Узлы этапов работ | `backend-api/src/services/workSheetTypes.migration.guard.test.ts:9`, `electron-app/src/main/database/seed.ts:74` (там — **другая** сущность, «Узлы двигателя») |
| Печатные формы | Шаблоны печати | `shared/src/domain/sectionAccess.ts:173`, `shared/src/domain/printTemplate.ts:12` |
| Мастер печати (модуль `mod.print-master`) | Мастер печати фотографий | `electron-app/src/main/services/localImagePrint.ts:10` — **системный** мастер печати фотографий Windows, не раздел программы |
| — | Фотодокументы | `electron-app/src/renderer/src/ui/pages/ProductionProgramPage.tsx:3013` — раздела с таким названием в коде нет |
| Товары / Изделия / Номенклатура / Детали | Товары, Изделия, Номенклатура, Детали | `shared/src/domain/uiSections.ts:313-323` — четыре **разных** понятия, спутать их легко |
| Товары (`product`) | Изделия | `shared/src/domain/globalSearch.ts:61` называет `product` «Изделия», `shared/src/domain/auditObject.ts:73` — «Товары» |
| Номенклатура (`nomenclature`) | Детали / номенклатура | `shared/src/domain/globalSearch.ts:56` |
| Заявки | Заявки в снабжение | `shared/src/domain/globalSearch.ts:58`, `electron-app/src/renderer/src/ui/pages/SupplyRequestsPage.tsx:305` |
| Отчёты / Мои отчёты / Готовые отчёты | три разных раздела | `shared/src/domain/uiSections.ts:351-353` |
| Табель | Табель рабочего времени, Т-13 | `electron-app/src/renderer/src/ui/layout/Tabs.tsx:120` |
| Шаблон отчёта | Пресет отчёта, Готовый отчёт | `electron-app/src/renderer/src/ui/App.tsx:701`; `shared/src/domain/reports.ts` |
| Наряды | Работы, Заказ на работу | `electron-app/src/renderer/src/ui/App.tsx:658`, `shared/src/domain/workOrder.ts` |
| Группы (СИЗ) | Группы СИЗ, Группы должностей | `shared/src/domain/uiSections.ts:336`, `electron-app/src/renderer/src/ui/services/uiSearchRegistry.ts:36` |

Итого **17 подтверждённых расхождений**: одно понятие — одно каноническое
название, прежние варианты сохранены в `aliases` (в карте 140 узлов с
псевдонимами).

## Правки владельца (ownerRenameable)

Канонические данные и правки владельца лежат **в разных местах** — иначе правка
ломала бы автопроверку (карта перестала бы описывать код).

- **Канон** — `docs/feature-map/modules.json`. Его правит разработка, и он
  проверяется гейтом.
- **Правки владельца** — в настройках клиента, отдельным ключом:
  `SettingsKey.FeatureMapTitleOverrides` → `'featureMap.titleOverrides'`.
  Формат — JSON: `{ "<id узла>": "<новое название>" }`.
  Хранится в локальной реплике (таблица `sync_state`), как остальные настройки
  пользователя (`ui.sectionFavorites`, `ui.shell.prefs`), поэтому правка
  **не синхронизируется** на другие машины и не трогает общий канон.
  Пример формы: [`overrides.example.json`](overrides.example.json).
- **Как это работает в программе:** экран карты читает канон из
  `modules.json`, поверх накладывает правки владельца и показывает
  «название изменено владельцем» + действие «вернуть каноническое».
  Поиск по карте идёт по канону **и** по псевдонимам, а при наличии правки —
  ещё и по ней (поэтому правка не «прячет» раздел из поиска).
- **Проверка актуальности правок не касается:** гейт сверяет только
  `modules.json` с кодом. Правка владельца не может «сломать» сборку; если
  владелец переименовал раздел, в карте это не меняется — расходится лишь
  показываемое имя.
- Узлы с `ownerRenameable: false` правкой не переименовываются (сейчас таких
  нет: переименовать можно любой узел карты).

## Как карта проверяется

```bash
node scripts/feature-map/check-feature-map.mjs          # проверка (код 1 при расхождениях)
node scripts/feature-map/check-feature-map.mjs --json   # отчёт для разбора
node scripts/feature-map/build-feature-map.mjs          # пересобрать по коду
node scripts/feature-map/build-feature-map.mjs --dry-run
```

Что ломает сборку:

- **появился раздел** (новый ключ вкладки) — нет узла в карте;
- **раздел переехал** (файл/компонент/маршрут изменились) — `code.*` разошёлся;
- **название раздела разошлось с реестром** — канон из одного места;
- **появилась штатная кнопка на списке** (например, «Сканировать») — нет узла
  действия с этой кнопкой; и наоборот — кнопка в карте, которой на странице нет;
- **переименовали кнопку страницы** — надпись из `code.label` не найдена в файле;
- **раздел удалён** — узел остался в карте;
- **пустое назначение**, **битая ссылка**, **дубль id**, **файл из карты не
  найден на диске**.

Гейт живёт в двух местах, чтобы не замаскировать друг друга:

1. `.github/workflows/test.yml` — шаг «Check feature map» (`node
   scripts/feature-map/check-feature-map.mjs`);
2. `electron-app/src/main/services/featureMap.guard.test.ts` — сторож: проверяет
   живой репозиторий И падает на заведомо плохой фикстуре (сторож, который
   молча проходит на плохом входе, хуже его отсутствия).

Пересборка (`build-feature-map.mjs`) обновляет машинные поля (`code.*`, `kind`,
`status`) по коду и **не трогает** курируемые (`title`, `aliases`, `summary`,
`links`) — их правит человек. Новый раздел добавляется заготовкой с пометкой
`"verified": false` и пустым назначением: гейт не пропустит её, пока
назначение не написано.
