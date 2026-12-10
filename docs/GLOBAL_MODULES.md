# Глобальные модули программы — реестр

> Куратируемый: **не автогенерируется**, ≤200 строк (план #125, п.1). Правило: **прежде чем писать новый модуль — сюда**.
> Отдельно от карты [`CODEBASE_MAP.md`](CODEBASE_MAP.md): карта уже 120 КБ — реестр в неё класть нельзя, в карте короткая ссылка (план #128, п.1).
> Гейт — [`electron-app/src/main/services/globalModules.guard.test.ts`](../electron-app/src/main/services/globalModules.guard.test.ts): пути существуют, новые копии запрещены.

## Правило

**Перед новым модулем — прочитать и проверить: нет ли готового.** Готовый есть и работает на всю систему — доработать; нет — строка в §«Реестр», одной строкой: иначе реестр протухнет.

Ритуал — три строки в плане (скилл `.claude/skills/global-lens/SKILL.md`, по образцу заводской линзы):

```
Глобальная линза: <модуль-кандидат> · дубль: нет | есть (<файлы>) · действие: доработать <модуль> | новый модуль нужен (почему)
```

## Реестр

Счёт мест — сколько файлов ссылаются на модуль: признак «глобальности», а не статистика.

| Модуль (файл) | Что делает | Где применяется (файлов) | Как понять, что он глобален | Что НЕ в него входит |
|---|---|---|---|---|
| `shared/src/domain/fileTransferProgress.ts` | Контракт передачи файла: фазы, честный процент (неизвестен объём — «крутилка»), **привязка к вкладке** (`scope`) и отбор передач для своей вкладки (`transfersForScope`) | 6 | Правило одно на всю программу: и полоса в углу, и подпись под файлом в чате, и окно в панели вкладки берут один контракт; сторож `electron-app/src/main/services/fileTransferProgress.guard.test.ts` | Где рисуется полоса (это renderer: `electron-app/src/renderer/src/ui/components/FileTransferProgressPanel.tsx`) |
| `shared/src/domain/listFacets.ts` | Движок ступеней фильтра (одна логика отсечения для всех списков) | 16 | Тонкие обёртки по сущностям зовут его, а не пишут своё; сторож `shared/src/domain/childListFacets.guard.test.ts` | Правила отбора данных конкретной сущности |
| `shared/src/domain/searchFields.ts` | Реестр полей поиска по видам сущностей + «в каком поле совпало» (группировка выдачи) | 4 | Палитра и список берут подпись поля из одного реестра; сторож `shared/src/domain/searchFields.guard.test.ts` | Поиск по содержимому карточек и серверный поиск — там поля не знают |
| `shared/src/domain/listBehavior.ts` | Правила поведения списков (выделение, перенос, лассо) + хуки `useListBehaviorSettings` / `useListReorder` / `useListLasso` | 24 + 19 + 18 | Одинаковое поведение во всех списках | Свои настройки конкретной страницы |
| `shared/src/domain/dateTime.ts` | Правила даты и времени домена (метка времени, московский день, дата, дата-время отчёта) | 21 + 4 теста | Правило одно на всех; свои копии запрещены (сторож `shared/src/domain/dateTime.guard.test.ts`) | Даты в локальной зоне машины, ключ склейки карточек |
| `shared/src/domain/listGrouping.ts` | Группировка и разворачивание групп списка | 3 | Отчёт-список и список двигателей группируются одним правилом | Раскладка конкретной таблицы |
| `shared/src/domain/permissions.ts` | Коды прав: одна таблица кодов на клиент, сервер и синхронизацию | 74 | Любой гейт доступа ссылается на код из этого файла | Решения «кто главный» (это `shared/src/domain/ledgerAuthz.ts`) |
| `shared/src/domain/sectionAccess.ts` | Разделы, уровни доступа, зависимости разделов (предупреждение, а не запрет) | 14 | Кнопка раздела и её зависимости считаются одним правилом | Права на конкретную строку |
| `shared/src/domain/ledgerAuthz.ts` | Владение синхронизируемыми таблицами (серверный авторитет записи) | 33 | Любая новая синхронизируемая таблица обязана получить запись владения | UI-капы (это удобство, не защита) |
| `shared/src/domain/printTemplate.ts` | Модель печатного шаблона | 12 | Печать везде строится по одной модели шаблона | Виды форм (это `shared/src/domain/printForms.ts`) |
| `shared/src/domain/printTypography.ts` | **Типографика печати**: кегль и начертание по ролям (шапка, шапки столбцов, строки, «№», подвал), ориентация, поля | 9 | Одна настройка печати — ко всем печатным формам; контракт знают клиент и сервер | Структура блоков формы — своя у каждой формы |
| `shared/src/domain/printForms.ts` | Реестр видов печатных форм | 16 | Форма выбирается по виду из одного списка | Содержимое конкретного бланка |
| `shared/src/domain/printSignatures.ts` | Общий слой подписей: слот, разбор, сборка | 6 | Подписи печатаются по одному правилу | Нарядная легаси-модель (это `shared/src/domain/workOrderSignatures.ts`) |
| `shared/src/domain/workOrderSignatures.ts` | Подписи наряда (легаси-блоки, свои id) | 5 | Наряд печатает подписи своими блоками | Общий слой подписей — он и есть |
| `shared/src/domain/cardExport.ts` | Экспорт карточки (общий формат выгрузки) | 6 | Выгрузка карточек одна на всех страницах | Экспорт списка (это `shared/src/domain/listExport.ts`) |
| `shared/src/domain/listExport.ts` | Экспорт списка (общий формат выгрузки) | 9 | Выгрузка списков одна на всех страницах | Экспорт карточки — это `shared/src/domain/cardExport.ts` |
| `shared/src/domain/objectCapabilities.ts` | **Каталог возможностей объекта**: какой тип объекта что умеет | 3 | Кнопка карточки берётся из каталога, а не из пропсов страницы | Обработчики и подписи (это `electron-app/src/renderer/src/ui/utils/objectActions.ts`) |
| `electron-app/src/renderer/src/ui/utils/objectActions.ts` | **Каталог действий по объекту**: шаблоны кнопок, «показывать только то, что умеет», подсказка «добавь объекту то, что есть у похожего» | 3 | Один общий тип объявления действия на списки и карточки | Права (надстройка над `deriveUiCaps`) |
| `electron-app/src/renderer/src/ui/utils/listContextActions.ts` | Меню списка собирается из объявления списка (`available`) | 17 | Недоступного пункта в меню нет ВООБЩЕ, а не «гаснет серым» | Состав действий конкретного списка |
| `electron-app/src/renderer/src/ui/utils/counterpartyOptions.ts` | **Один источник контрагентов**: строгая таблица `erp_counterparties` + легаси-EAV (мерж), подпись и поисковый текст для подсказок, вид заказчика (префикс) и отбор подсказок по виду договора | 3 | Поле «Контрагент» и список контрагентов читают один и тот же мёрж; вид заказчика — только из строгой таблицы | Отбор контрагентов по разделу; вложения (это атрибуты EAV) |
| `electron-app/src/renderer/src/ui/utils/printPreview.ts` | Лист A4 1:1 в предпросмотре + `escapeHtml` | 38 | Любая печать идёт через превью; экранирование — здесь | Печатные бланки домена (у них своя модель) |
| `electron-app/src/renderer/src/ui/utils/dateUtils.ts` | Разбор и формат даты | 58 | Разбор даты — из одного модуля | Отчёты |
| `electron-app/src/renderer/src/ui/utils/nomenclatureCreateScenario.ts` | **Создание позиции номенклатуры**: спросить артикул → создать → догнать список → открыть карточку; потолок ожидания ответа, разблокировка интерфейса, ошибка — текстом оператору | 6 | Шесть мест зовут создание позиции — сценарий один | Гейт дублей детали (на сервере) |
| `electron-app/src/renderer/src/ui/components/CardActionBar.tsx` | Панель действий карточки | 18 | Кнопки карточки — из каталога действий | Свои кнопки страницы мимо каталога (вне `extraActions*`) |
| `electron-app/src/renderer/src/ui/components/EntityCardShell.tsx` | Обвязка карточки (шапка, вкладки, прокрутка) | 11 | Любая карточка одета в одну обвязку | Содержимое полей карточки |
| `electron-app/src/renderer/src/ui/components/PageToolbar.tsx` | Панель инструментов страницы | 25 | Один вид панели на всех страницах | Кнопки, специфичные для страницы |
| `electron-app/src/renderer/src/ui/components/PopupLayer.tsx` | **Слой всплывающих меню**: портал в `body`, хуки `useAnchoredPopup` (якорь-элемент) и `usePointPopup` (якорь-точка); место — по измеренному размеру: зажим по краям окна, переворот вверх, потолок высоты | 14 | Меню считают место по общему хуку — правило одно на все; сторож `popupLayer.guard.test.ts` | Раскладка и содержимое меню |
| `electron-app/src/renderer/src/ui/components/FacetFilter.tsx` | Виджет ступеней фильтра | 23 | Фильтр на всех списках выглядит одинаково | Правила отбора (это `shared/src/domain/listFacets.ts`) |
| `electron-app/src/renderer/src/ui/components/PanelItems.tsx` | **Поведение переставляемого ряда**: перетаскивание мышью, спойлер «мне не нужно», правая кнопка мыши, ручка «⠿» + стрелки для тач-планшета | 3 | Панель кнопок тулбара и панель плашек фильтров ведут себя ОДИНАКОВО; правило в одном модуле, сторож `electron-app/src/renderer/src/ui/components/PanelItems.guard.test.ts` | Хранение раскладки (`electron-app/src/renderer/src/ui/hooks/panelLayoutStore.ts` + `shared/src/domain/panelLayout.ts`) и вид кнопок |
| `electron-app/src/renderer/src/ui/components/ListColumnHeader.tsx` | **Шапка колонки списка — единый экран управления колонками** (владелец 10.12.2026): перетаскивание шапки меняет порядок, крестик прячет колонку, правая кнопка открывает меню ВСЕХ колонок с галочками; ширина тянется за боковую границу, колонки справа поровну забирают/отдают место, последняя колонка забирает остаток ширины | 13 | Управление колонками на всех списках живёт в шапках; ряда плашек больше нет (дублирование убрано) | Набор колонок конкретного списка; раскладка оператора (`electron-app/src/renderer/src/ui/hooks/columnLayoutStore.ts`) |
| `electron-app/src/renderer/src/ui/shellV2/menuActions.ts` | Каталог глобальных действий программы (`ActionButtonId` / `ACTION_BUTTONS`) | 7 | Глобальные кнопки описаны один раз, пресеты собираются из каталога | Действия конкретной карточки |
| `electron-app/src/renderer/src/ui/shellV2/v2ButtonCatalog.ts` | Сборка глобальных кнопок под пресеты (в т. ч. планшетный) | 6 | Пресет = подмножество каталога | Права (считаются отдельно) |
| `electron-app/src/main/services/scannerService.ts` | **Сканер документов**: захват кадра со сканера (WIA), имя файла по правилу, укладка в папку объекта | 3 | Любая карточка с вложениями получает «Со сканера» без своих настроек; скан идёт тем же путём, что файл с диска | Право на загрузку (серверное) |
| `electron-app/src/main/services/photoPrint.ts` | **Печать картинок**: единый шаг печати (диалог печати ИЛИ системный мастер печати фотографий), проверка принтера, внятный отказ | 5 | Печать вложений карточки, мастер печати вложений (`files:printWizard`), печать из панели вложений и из выдачи «Поиска по файлам» идут ОДНИМ кодом `printPhotos`; гейт `electron-app/src/main/services/photoPrint.test.ts` | Печатные бланки домена (своя модель — `shared/src/domain/printTemplate.ts`); PDF из картинок (сборка, не печать) |
| `electron-app/src/main/services/searchProgress.ts` | **Общий прогресс поиска**: событие в окно (`search:progress`) + отмена (`AbortController`) | 8 | Полоса одна на программу (`electron-app/src/renderer/src/ui/components/SearchProgressBar.tsx`), подписка одна; сторож `SearchProgressBar.guard.test.ts` | Потолки по времени/количеству и мгновенный поиск по спискам |
| `shared/src/domain/enginePhotoCollect.ts` | **Правила автосбора фото двигателей из сетевых папок**: что папка двигателя, как из имени берётся номер, что берётся из папки, дубли, причины разбора, форма отчёта, **порог простоя оператора и правила паузы/возобновления** | 5 | Клиент (main + renderer) и сервер (совет нейросети) читают один контракт; сторож `electron-app/src/main/services/enginePhotoCollect.guard.test.ts` | Разбор спорных находок нейросетью (`backend-api/src/services/ai/enginePhotoAdviceService.ts`) |
| `shared/src/domain/engineDataImport.ts` | **Правила умного переноса данных двигателей из внешних файлов**: разбор строки книги, сопоставление «источник → поле карточки», расчёт расхождений, заведение карточек, которых нет (с видом двигателя), порядок решений (однозначное → нейросеть → оператор), форма вопроса, журнала и отчёта | 5 | Клиент (main + renderer) и сервер (совет нейросети) читают один контракт; сторож `electron-app/src/main/services/engineDataImport.guard.test.ts` | Чтение файлов (это `electron-app/src/main/services/fileContentReader.ts`), запись в карточку (это `saveEngineCardGated`) |
| `electron-app/src/main/services/operatorActivityService.ts` | **Детектор активности оператора**: сигналы САМОЙ программы — ввод в окне (клавиши, щелчки, прокрутка), фокус окна, переход между страницами; «мышь двигается» и «нагрузка на процесс» НЕ считаются | 2 | Один детектор на программу; читает его автосбор фото двигателей, читать будут и другие потребители | Порог простоя (у каждого потребителя свой — см. домен `enginePhotoCollect.ts`) |
| `electron-app/src/renderer/src/ui/ai/AiSectionButton.tsx` + `shared/src/domain/aiSectionContext.ts` | **Кнопка «Нейросеть» в разделах**: одна кнопка на всю программу; вопрос с контекстом раздела собирает домен | 40 | Каждая страница зовёт общую кнопку; сторож `electron-app/src/main/services/localMiniMax/aiSectionButtons.guard.test.ts` | Правила разделов и прав (`shared/src/domain/uiSections.ts`, `sectionAccess.ts`) |
| `shared/src/domain/clientMaterials.ts` | **Материалы клиента**: что снимается при снятии клиента и что бережём — с причиной | 9 | Клиент, деинсталлятор и сервер читают один контракт; сторож `electron-app/src/main/services/clientRemoval.guard.test.ts` | Сама уборка (это `electron-app/src/main/services/clientRemovalService.ts`), след клиента в БД (это `backend-api/src/services/clientRemovalService.ts`) |
| `client-core/src/db/asyncSqlite.ts` | **Шов БД клиента**: одно объявление интерфейса `AsyncSqlite` на все платформы | 3 реализации: планшет (Capacitor), десктоп-тесты (better-sqlite3), браузер (sqlite-wasm + OPFS) | Реализации добавляются, объявление — одно; копия = тихий rebuild реплики; сторож `android-app/src/core/singleSource.guard.test.ts` | Сами реализации (платформенные) |
| `client-core/src/platform/failures.ts` | **Карта отказов**: правило «канал отвечает с причиной» — одно, списки отказов — параметр платформы | 2 платформы (планшет, браузер) | Отказ всегда называет причину; сторож `android-app/src/core/webBoundary.guard.test.ts` | Список платформы (`client-core/src/platform/web/failureMap.ts`) |
| `android-app/src/core/ipcWiring.ts` | **Мост настоящих IPC-доменов** (49) для планшетной оболочки: планшет подключает те же домены, что десктоп | 2 оболочки (планшет, веб — этап 4) | Копия правил запрещена: веб подключит те же домены | Платформенные части доменов (у веба — свои отказы) |
| `electron-app/src/renderer/src/ui/components/AttachmentsModule.tsx` | **Единый модуль вложений карточки**: фотогалерея и список файлов как одно целое, одна выборка, один тулбар (файл с диска, сканер, перетаскивание, фото с планшета, сохранить все, в папку, PDF, удалить) | 2 карточки (двигатель, ПП) | Свой сканер в карточке **не заводим** — программа подключила тот же модуль | Где лежат байты и как хранится перечень |
| `electron-app/src/renderer/src/ui/components/ScanModule.tsx` | **Единая система сканирования**: набор кнопок («Сканировать», «Быстрое сканирование») и ОДНО модальное окно настройки съёмки | 2 карточки (двигатель, ПП) + кнопка «Сканировать» в управляющих кнопках ПП (09.12.2026) | Окно и набор кнопок **одни на все карточки** — копия по карточкам разъехалась бы с первой правки; внешний вызов — через `openRequest` (счётчик) | Съёмка кадра (это `scannerService.ts` в main) |
| `shared/src/domain/productionProgramAttachments.ts` | **Перечень файлов производственной программы**: разбор и сборка JSON-строки, слияние по `id`, дельта «было → стало» | 3 | Правило чтения и записи одно для сервера и клиента; правка идёт дельтой — замена перечня затирала бы чужой файл | Байты файлов и права на них |
| `electron-app/src/renderer/src/ui/utils/productionProgramPrintBase.ts` | **Базовые опции печати программы**: кегли (шапка, строки, подвал) и поля листа | 3 (страница, окно предпросмотра, подсчёт листов) | Одно место решает, каким кеглем печатается программа: «листов: N» совпадает с бумагой | Состав подписей и структура листа (это `productionProgramPrintHtml.ts`) |
| `shared/src/domain/listColumnWidths.ts` | Ширина колонок списка по содержимому: минимум/максимум, приоритет наименований, подгонка под ширину контейнера (экран — ch, печать — мм) | 6 | Экран и печать считают ширины одним правилом | Замер DOM и стили — `electron-app/src/renderer/src/ui/hooks/useAdaptiveListTables.ts` |

**Что НЕ глобальный модуль:** тонкая обёртка над общим движком (не дубль, §«Дубли»), правила страницы, зеркала клиент/сервер.

## Дубли

Аудит (план #125, часть 3; находки — #128). **Критерий:** дубль — логика реализована ВТОРОЙ раз; тонкая обёртка — не дубль.

| Модуль | Где дублируется | Чем различается | Решение | Риск | Кто решает |
|---|---|---|---|---|---|
| `shared/src/domain/repairStages.ts`, `shared/src/domain/engineFactoryStage.ts`, `shared/src/domain/engineCurrentPass.ts`, `shared/src/domain/actStages.ts`, `shared/src/domain/productionProgram.ts`, `shared/src/domain/payments.ts` · в `main` — **импорты, не копии**: `electron-app/src/main/services/engineService.ts`, `electron-app/src/main/services/repairStageService.ts` | «Где двигатель сейчас» — 6 реализаций в домене | Считают РАЗНОЕ: `currentPass` — текущий проход, `engineStateLabel` — абсолютное место. **Дубль — правило:** порог «обкатка = готов» написан дважды — в `payments.ts` и в `engineFactoryStage.ts` | Не сливать: **пороги в один источник** + **контракт лестниц**; новые копии запрещены (сторож) | Высокий: решение оператора на 2500+ двигателях | Владелец (объединение — не тихая правка) |
| `shared/src/domain/printSignatures.ts` vs `shared/src/domain/workOrderSignatures.ts` | Два слоя подписей | Одна семантика, разные модели и свои id блоков | Оставить нарядную как легаси; новые подписи — только через общий слой | Средний: печать хрупкая | Владелец |
| `shared/src/domain/workOrderSignatures.ts` | Две конвенции ФИО в одном файле: «И.О. Фамилия» (ГОСТ: наряд, подписи ПП) и «Фамилия И.О.» (табель, нарядные расшифровки) | Порядок имени/инициалов | Оставить обе (это разные формы документов), но запретить третью | Низкий | Разработчик |
| `electron-app/src/renderer/src/ui/components/PrintSignatureBlockEditor.tsx` vs инлайновый блок в `electron-app/src/renderer/src/ui/pages/WorkOrderDetailsPage.tsx` | Два редактора подписей | Новый — общий компонент, старый — инлайн в карточке | Перевести наряд на общий компонент | Низкий | Разработчик |
| `escapeHtml` — `electron-app/src/renderer/src/ui/utils/printPreview.ts`, `electron-app/src/renderer/src/ui/utils/productionProgramPrintHtml.ts`, `electron-app/src/renderer/src/ui/utils/engineInventoryPrintHtml.ts`, `electron-app/src/renderer/src/ui/utils/markdownLite.ts`, `electron-app/src/renderer/src/ui/components/RepairChecklistPanel.tsx`, `electron-app/src/renderer/src/ui/pages/SupplyRequestDetailsPage.tsx`, `electron-app/src/main/services/fileService.ts` (там же `escapeHtmlMain` — не экранирует апостроф), `electron-app/src/main/services/photoPrint.ts` (печатный HTML картинок), `electron-app/src/main/services/toolsService.ts` | 9 копий экранирования в клиенте (копии веб-админа удалены при переключении на общий рендерер — этап 6 нити веб-паритета) | `escapeHtmlMain` не экранирует апостроф — это не копия, а дыра | Общий модуль в `shared/src/`; сейчас — запрет новых копий (сторож) | Средний: печать — самая хрупкая зона | Владелец (правка печати — отдельной ниткой) |
| Веб-админ: свой интерфейс и своя карта капс | ~~своя карта капс веб-админа~~ (16 кодов) против `electron-app/src/renderer/src/ui/auth/permissions.ts` (~70) + ~~13 своих страниц и 8 компонентов~~ | веб рисует интерфейс сам, а не берёт общий рендерер клиента | **Решено владельцем 03.12.2026 и ВЫПОЛНЕНО 09.12.2026 (этап 6 нити веб-паритета):** веб-админ — оболочка над общим рендерером; своя карта капс, 13 страниц, 8 компонентов и api-слой удалены. Не плодить дальше: гейт `electron-app/src/main/services/webAdminSharedUi.guard.test.ts` (строгий: список удалённого запрещает копиям вернуться); этапы — `docs/plans/web-admin-parity-2026-12.md` | Средний: два вида одной кнопки; карта прав разойдётся | Решено владельцем 03.12.2026 |
| `electron-app/src/main/services/fileService.ts` | **ЗАКРЫТО 26.11.2026 (промт КАРМАНА #159):** `photosPrint` и `photosPrintLocalPaths` — тонкие обёртки над общим шагом `printPhotos` (`electron-app/src/main/services/photoPrint.ts`); выдача «Поиска по файлам» печатает тем же кодом | Разный источник путей (ids против локальных) — источники свои, шаг печати общий | **Выполнено:** шаг печати вынесен в `photoPrint.ts`; копии не восстанавливать | Средний → низкий | Разработчик |
| Четыре печатных HTML: `openPrintPreview`, `printSectionsDirect`, `buildWorkOrderA4PreviewHtml` в `electron-app/src/renderer/src/ui/utils/printPreview.ts` + `productionProgramPrintHtml.ts` | Разные печатные документы | Разные формы документов | Оставить (разные документы), экранирование — общее | Низкий | Разработчик |
| Двигатели в карточке контракта: план секции против сводки | `electron-app/src/renderer/src/ui/pages/ContractDetailsPage.tsx` | Не дубль: первая вкладка — план секции (строка = место), вторая — сводка по договору. Задвоение было в привязке | **Решено (промт КАРМАНА #1062, 03.12.2026):** привязка живёт в одной вкладке (план секции), сводка ведёт туда; привязка стала обратимой («Отвязать»: место свободно, деньги остаются) | Средний: неотвязываемый двигатель висел в договоре навсегда | Разработчик |
| **Иерархия узлов каталога ПП** (`shared/src/domain/productionProgramHierarchy.ts`) | `shared/src/domain/listGrouping.ts` (`flattenGrouped`) | Каталог ПП — **дерево** из 4 уровней (год → месяц → половина → цех) со счётчиками в узле; `listGrouping` — плоский ряд для **таблицы** с группами-строками | **Движок взят из кита**: `flattenGrouped` держит сколько угодно уровней (ограничение «два» — только в докстринге), хронология задаётся `rank`. Своя бакеризация **не заводится** (04.12.2026, совет) | Низкий | Разработчик |
| **Сводка «заложено / выполнено в периоде»** (`productionProgramHierarchy.ts`) | `shared/src/domain/productionProgram.ts:1050` (`productionProgramExecutionSummary`) | Считают **РАЗНОЕ**: сводка кита — «собрано / в срок **по сроку строки**» по **одной** программе; каталог — «заложено / выполнено **в периоде**» по **иерархии**, с дедупом по `engineId` | **Обе оставляем, но слова разные**: «в срок» к счётчику периода **не применяется** (иначе ППО сравнит разные числа); правило состояния строки — одно (`productionProgramRowExecution`) | Средний: путаница слов → снимается подписями | Разработчик |
| **Форматтер даты «дд.мм»** | `electron-app/src/renderer/src/ui/utils/productionProgramLayout.ts` (свои `pad2`/`dayMonth`) | Тот же формат, что в домене ПП | **Копия убрана** (04.12.2026): `productionProgramDayMonthLabel` из `shared/src/domain/productionProgram.ts`; третья копия в `productionProgramHierarchy.ts` тоже не заведена | Низкий | Разработчик |

### Зеркала — не дубликат

Зеркала клиент/сервер (`findAllIncomingReferences` / `countExtendedIncomingReferences`) — **осознанное дублирование**: сервер авторитетен, клиент отвечает быстро.

## Каталог действий по объекту

Механизм «показывать только то, что умеет» — **один на всю программу**: знание — `shared/src/domain/objectCapabilities.ts`, сборка кнопок — `electron-app/src/renderer/src/ui/utils/objectActions.ts` (`buildCardActions`: кнопка — только если объект умеет функцию, обработчик передан и есть право на правку), панель — `electron-app/src/renderer/src/ui/components/CardActionBar.tsx`; для списков — `electron-app/src/renderer/src/ui/utils/listContextActions.ts` (поле `available`).

**Типы объектов и их возможности** (гейт сверяет таблицу с `OBJECT_CAPABILITIES` — домен и реестр не разойдутся):

| Тип объекта | Возможности |
|---|---|
| `engine` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · attachments · payments |
| `work_order` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · signatures · attachments |
| `work_sheet_row` | save · save_and_close · reset · delete · close |
| `counterparty` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · attachments |
| `contract` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · attachments · payments |
| `employee` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · attachments |
| `part` | copy_to_new · save · save_and_close · reset · delete · close |
| `tool` | copy_to_new · save · save_and_close · reset · print · delete · close |
| `tool_property` | copy_to_new · save · save_and_close · reset · close |
| `nomenclature` | copy_to_new · save · save_and_close · reset · delete · close |
| `masterdata` | copy_to_new · save · save_and_close · save_as_draft · reset · delete · close |
| `supply_request` | copy_to_new · save · save_and_close · save_as_draft · reset · print · delete · close · attachments |
| `engine_brand` | copy_to_new · save · save_and_close · save_as_draft · reset · delete · close |
| `stock_document` | save · save_and_close · reset · delete · close · print |
| `bom` | copy_to_new · save · save_and_close · reset · delete · close · print |

### Перенос карточек на каталог

Перенос карточек на каталог **завершён**: все 12 карточек с панелью `CardActionBar` — на каталоге (гейт `electron-app/src/renderer/src/ui/pages/cardActionCatalog.guard.test.ts`); **было 12 карточек с кнопками «руками» → стало 0.** Права не менялись: `canEdit` — часть условия появления кнопки.

## Правило пополнения

1. Новая глобальная способность — **одна строка** в §«Реестр» (файл, что делает, где применяется).
2. Найден дубль — строка в §«Дубли» (что, где, чем различается, решение, риск, кто решает).
3. Реестр пополняет тот, кто вводит модуль; **проверка — гейт** `electron-app/src/main/services/globalModules.guard.test.ts` (пути существуют, новые копии запрещены, реестр ≤200 строк).
4. Реестр — **не пересказ кода**: здесь только то, что работает на ВСЮ систему.
