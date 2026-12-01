# Список двигателей: шаблоны кнопками, сворачиваемая шапка, один срез вместо трёх

> Промт КАРМАНА #493 (зачитка владельца 01.12.2026). Ветка `feat/engine-list-template-buttons`.
> План — источник правды по нитке; по факту выполнения переносится в `docs/COMPLETED.md` одной строкой.

## Суть

Оператор сохраняет настройку списка двигателей одним движением в именованный шаблон, шаблон
переключается **кнопкой**, шапка списка сворачивается **по частям и целиком**, а срез «Сейчас на
заводе» живёт в одном месте — в списке двигателей, — а не в трёх копиях (отчёт, пункт меню,
кнопка из «Этапов ремонта»).

## Линзы (три строки)

Глобальная линза: `PageToolbar` + `FacetFilter` + `useListFilterTemplates`/`engineListFilterTemplates`
· дубль: нет (механизм шаблонов и виджет панели фильтров уже готовы; своего «движка шаблонов»
не заводим) · действие: доработать существующие модули — ряд кнопок шаблонов строится на
`useListFilterTemplates`, шапка — на существующих `PageToolbar`/`FacetFilter`, сворачивание —
новый стор на манер `facetPanelStore`.

Заводская линза: срез «кто сейчас на заводе» (обстановка производства) · затор: не кормит
(главный затор — начало сборки, ручной подбор из обезличенного фонда; тут только обстановка
и настройка экрана) · поток: не ломает — отбор и режим не меняют ни обезличивание деталей, ни
партию/`stamped_number`, ни подпись ответственного; удаляемая отчётная копия — экран, а не данные.

## 1. Модель шаблона

**Что в шаблоне (было → стало):**

| Поле | Было (промт #181) | Стало (#493) |
|---|---|---|
| `filters` | значения ступеней отбора | без изменений (заказчик и договор — исключены, по воле владельца) |
| `enabled` | какие ступени шаблон включает | без изменений |
| `disabled` | какие ступени в шаблон не вошли | без изменений |
| `mode` | **не было** | `all` \| `atPlant` — режим списка |

**Где хранится:** существующий механизм — ключ списка `list:engines`
(`LIST_FILTER_TEMPLATE_KEYS` в `shared/src/domain/reports.ts`), блоб main-процесса
`reports.presetFilterTemplates`, роуминг-секция профиля `reportFilterTemplates`, IPC
`reports:filterTemplateSave` / `filterTemplateDelete` / `filterTemplatesList`. Новой сущности нет.

**Как применяется:** `buildEngineListTemplatePayload(selection, knownFacetIds, { mode })` собирает
payload; `applyEngineListTemplatePayload(payload)` возвращает `{ selection, mode }` — и ступени,
и режим. Сторож — `enginesFilterTemplates.guard.test.ts` + `shared/src/domain/engineListFilterTemplates.test.ts`.

## 2. Ряд кнопок шаблонов

- Вместо `<select data-engine-filter-template>` — ряд кнопок (`data-engine-filter-template`):
  первая кнопка всегда **«Все»** (`data-engine-filter-template-all`), дальше по кнопке на шаблон
  (`data-engine-filter-template-btn`).
- Нажатие кнопки — мгновенное применение: ни диалога, ни кнопки «применить».
- Рядом — поле названия (`data-engine-filter-template-name`) и кнопка **«запомнить»**
  (`data-engine-filter-template-save`): новая кнопка появляется в ряду сразу, без перезагрузки.
- «Все» — не запись в базе, а состояние по умолчанию: снимает все фильтры и сбрасывает режим.

## 3. Сворачивание шапки

Шапка списка — три части: **управляющие кнопки** (`PageToolbar`), **фильтры** (`FacetFilter`),
**шаблоны** (ряд кнопок). У каждой части своя кнопка свернуть/развернуть, плюс «свернуть шапку
целиком».

```
[Свернуть шапку] [Кнопки] [Фильтры] [Шаблоны] | [Все][Шаблон 1][Шаблон 2] [название][Запомнить]
[ряд управляющих кнопок]        ← скрывается своей кнопкой
[панель фильтров]               ← скрывается кнопкой «Фильтры» (общий `FacetPanelToggle`)
[список]
```

При свёрнутой шапке целиком остаются **кнопки шаблонов** и список; шапка возвращается одним движением.

**Решения (записаны, чтобы не разъехались):**

1. **Ряд кнопок шаблонов живёт в шапке отдельным блоком, а не внутри `PageToolbar`.** Иначе он не
   пережил бы сворачивание шапки (критерий 8) и не сворачивался бы отдельно (критерий 7):
   `PageToolbar` умеет переносить ряд в меню «⋯» по ширине, а «ряд кнопок шаблонов» должен
   оставаться рядом всегда (в том числе на планшете).
2. **Состояние сворачивания — локальное и персональное** (`localStorage`, ключ с id оператора),
   а НЕ роуминг-секция профиля: критерий приёмки — «на другой машине шапка в исходном
   состоянии». Переживает перезапуск и обновление программы, но не уезжает на другую машину.
   Новый стор — `ui/hooks/listHeaderStore.ts` (по образцу `facetPanelStore`).
3. **Часть «фильтры»** сворачивается общим механизмом `FacetPanelToggle`/`facetPanelStore`
   (своё состояние раскрытости у экрана запрещено сторожем `FacetFilter.guard.test.ts`), а его
   стор переведён с `sessionStorage` на `localStorage` с ключом оператора — иначе сворачивание
   фильтров не переживало бы перезапуск, а это тот же класс настройки, что и сворачивание
   шапки.

## 4. Один срез вместо трёх

Удаляются отчётные копии среза (кнопка режима в списке двигателей — остаётся, это и есть
оставленный срез):

| Что | Файл |
|---|---|
| Пресет `engines_now_at_plant` + тема | `shared/src/domain/reports.ts` |
| Страница отчёта | `electron-app/src/renderer/src/ui/pages/reports/EnginesNowAtPlantReportPage.tsx` (удалить) |
| Регистрация страницы | `pages/reports/listReportPages.ts` |
| Пункт меню «Производство» | `shared/src/domain/uiSections.ts` (`now_at_plant`) |
| Кнопка из «Этапов ремонта» | `pages/WorkSheetsPage.tsx` (`data-now-at-plant-open`, проп `onOpenNowAtPlant`) |
| Вкладка-дубль в оболочке | `App.tsx` (`{t === 'now_at_plant' && <ReportPresetPage …/>}`) |
| Каталог кнопок v2 / поиск по меню / иконка вкладки | `shellV2/v2ButtonCatalog.ts`, `services/uiSearchRegistry.ts`, `layout/Tabs.tsx` |
| Отказ сервиса отчётов и исключение подписей | `main/services/reports/dispatch.ts`, `main/services/reports/humanLabelsExceptions.ts` |
| Раздел нейросети | `shared/src/domain/aiSectionContext.ts` |

**Алиасы `engine_factory_stages` и `engines_at_plant`** (решение записано): они перенаправляются
на живой пресет `engines` («Двигатели»), а не удаляются. Старые ссылки, избранное, ярлыки и
история открывают живой экран; срез «Сейчас на заводе» оператор включает кнопкой режима в списке
двигателей. Молчаливого «отчёт не найден» по старой ссылке не остаётся.

## 5. Сторожи

Переписываются под новое правило (ни один не отключается):
`nowAtPlantSlice.guard.test.ts` (бывший `EnginesNowAtPlantReportPage.guard.test.ts`),
`engineKindLists.guard.test.ts`, `reportListKit.guard.test.ts`, `listKit.guard.test.ts`,
`ListChrome.guard.test.ts`, `FacetFilter.guard.test.ts`, `engineScrapRow.guard.test.ts`,
`WorkSheetsPage.guard.test.ts`, `shared/src/domain/uiSections.test.ts`,
`shared/src/domain/aiSectionContext.test.ts`, `aiSectionButtons.guard.test.ts`,
`EnginesPage.atPlantMode.guard.test.ts`, `enginesFilterTemplates.guard.test.ts`,
`shared/src/domain/engineListFilterTemplates.test.ts`.

Плюс правка устаревшей строки карты `docs/CODEBASE_MAP.md`.

## 6. Границы

Файлы этой нитки: `shared/src/domain/engineListFilterTemplates.ts`, `shared/src/domain/reports.ts`,
`shared/src/domain/uiSections.ts`, `shared/src/domain/aiSectionContext.ts`,
`shared/src/domain/userUiProfile.ts`, `shared/src/ipc/types.ts`,
`electron-app/src/main/ipc/register/reports.ts`, `electron-app/src/main/services/reports/dispatch.ts`,
`electron-app/src/main/services/reports/humanLabelsExceptions.ts`,
`electron-app/src/renderer/src/ui/pages/EnginesPage.tsx`, `.../pages/WorkSheetsPage.tsx`,
`.../pages/reports/*`, `.../hooks/useListFilterTemplates.ts`, `.../hooks/listHeaderStore.ts` (новый),
`.../hooks/facetPanelStore.ts`, `.../App.tsx`, `.../shellV2/v2ButtonCatalog.ts`,
`.../services/uiSearchRegistry.ts`, `.../layout/Tabs.tsx` + задетые сторожи и `docs/`.

Вне объёма: печать, группировки, новые виды отчётов, разрез по колонкам.
