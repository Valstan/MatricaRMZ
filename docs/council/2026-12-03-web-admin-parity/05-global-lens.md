# Первая линза: есть ли готовый глобальный обработчик

**Дата:** 2026-12-03 · **Режим:** полный совет · **Ведёт:** координатор

## Вопрос

«Довести web-admin до паритета с десктопом» — что именно надо **внести в существующее**, а не написать заново?

## Ответ: готовый модуль есть, и он большой

Искали по порядку (протокол §5): реестр → карта → кит → сервисы.

1. **Реестр глобальных модулей** ([`docs/GLOBAL_MODULES.md`](../../GLOBAL_MODULES.md)) — ключевые строки:
   - `shared/src/domain/listFacets.ts` — движок ступеней фильтра, применяется в 16 файлах; фильтр на всех списках выглядит одинаково.
   - `shared/src/domain/listBehavior.ts` + хуки `useListBehaviorSettings` / `useListReorder` / `useListLasso` — правила поведения списков (24 + 19 + 18 файлов).
   - `electron-app/src/renderer/src/ui/components/PageToolbar.tsx` — панель инструментов (25 файлов), `FacetFilter.tsx` (23), `ListColumnChips.tsx` (20), `CardActionBar.tsx` (18), `EntityCardShell.tsx` (11).
   - `shared/src/domain/printTemplate.ts` (12), `printTypography.ts` (9), `printForms.ts` (16), `printSignatures.ts` (6).
   - `shared/src/domain/permissions.ts` — коды прав на клиент, сервер и синхронизацию (74 файла).
   - `shared/src/domain/ledgerAuthz.ts` — владение синхронизируемыми таблицами, серверный авторитет записи (33 файла).
   - `shared/src/domain/objectCapabilities.ts` + `electron-app/.../utils/objectActions.ts` + `listContextActions.ts` (17) — каталог действий: кнопки карточек и меню списков собираются **из каталога**, а не из пропсов страницы.
   - `shared/src/domain/listExport.ts` (9), `cardExport.ts` (6) — общий формат выгрузки.
2. **Карта монорепо** ([`docs/CODEBASE_MAP.md`](../../CODEBASE_MAP.md)) — строки «Синхронизация + журнал», «Write-authz пуша», «Мгновенная доставка», «Веб-админка» (указана как «управление пользователями/правами и просмотр данных через браузер»).
3. **Кит и оболочка** — `electron-app/src/renderer/src/ui/**` (141 компонент, 84 страницы) + `electron-app/src/main/ipc/register/**` (57 доменов) + `electron-app/src/preload/index.ts:1590` (`contextBridge` → `window.matrica`).
4. **Уже сделанный прецедент оболочки** — `android-app/vite.config.ts:13` (vite-root указывает на `electron-app/src/renderer`), `android-app/src/core/ipcWiring.ts:19–68` (настоящие `registerXxxIpc`), `android-app/src/shims/*` (21 шим Node-API), `android-app/src/core/noUiCopy.guard.test.ts:63,85` (гейт «интерфейс общий, копия запрещена»).

## Находка

**Оболочка над общим ядром уже построена — для планшета.** Значит «переписать веб-админ» — это не «создать вторую программу», а **собрать третью оболочку по образцу второй** и при этом **не плодить копии интерфейса** (правило проекта уже закреплено гейтом для планшета — для web-admin такого гейта нет).

**Что делать веб-админу сегодня и почему это дубли (факт, а не мнение):**

| Дубль web-admin | Канон уже есть | Последствие |
|---|---|---|
| `web-admin/src/ui/components/Button.tsx`, `Input.tsx`, `Tabs.tsx`, `SearchSelect.tsx` | `electron-app/src/renderer/src/ui/components/**` (141 компонент) | два разных вида кнопки в одной программе |
| `web-admin/src/ui/utils/dateUtils.ts` | `shared/src/domain/dateTime.ts` (21 + 4 теста) + `electron-app/.../utils/dateUtils.ts` (58 файлов) | правило даты разошлось в трёх местах |
| `escapeHtml` — 3 копии в web-admin | `shared/src/` — общий модуль **ещё не заведён** (решение прошлого совета: [`2026-11-28-dubli-obshchih-modulev/99-verdict.md:72`](../2026-11-28-dubli-obshchih-modulev/99-verdict.md)) | печать в вебе может экранировать иначе, чем печать в клиенте |
| `web-admin/src/ui/components/RepairChecklistPanel.tsx` | `electron-app/src/renderer/src/ui/components/RepairChecklistPanel.tsx` | правило чек-листа в двух местах |
| `web-admin/src/ui/components/AttachmentsPanel.tsx` | `electron-app/src/renderer/src/ui/components/AttachmentsPanel.tsx` | правило вложений в двух местах |
| `web-admin/src/ui/EnginesPage.tsx`, `EngineDetailsPage.tsx`, `ContractsPage.tsx`, `ContractDetailsPage.tsx` | те же страницы в рендерере клиента | функциональность паритета недостижима, пока страницы свои |

## Решение линзы

**Действие: внести в существующее.** План обязан:

1. сделать web-admin **третьей оболочкой** над `electron-app/src/renderer` (образец — `android-app`), а не переписывать страницы;
2. **завести общий `escapeHtml` в `shared/src/`** — долг с прошлого совета, который web-admin делает заметнее (3 копии);
3. **ввести гейт «интерфейс общий» для web-admin** по образцу `android-app/src/core/noUiCopy.guard.test.ts` — иначе третья оболока породит третьи копии;
4. **не заводить** ни одного нового «веб-варианта» доменного правила: домен — в `shared/src/domain/`, оболочка — в оболочке.

**Что линза НЕ закрывает (и это предмет совета):**

- **Чем читать и писать.** Реплика в браузере (как у планшета) или напрямую в сервер (online-only)? На этот вопрос у реестра ответа нет — это граница синхронизации и прав.
- **Печать.** Печатные бланки клиента считаются в **скрытом окне Electron** (`android-app/src/core/tabletDomains.ts:160–186`) — в браузере этого окна нет; нужен ли серверный PDF-рендерер, и кто его владелец.
- **Права.** Второй клиент с теми же экранами — это новая дверь записи; какие домены вправе открыть web-admin и чем это отличается от десктопа.

## Покрытие

- `dimensions_done`: реестр глобальных модулей прочитан (реестр + таблица «Дубли») · карта прочитана по нужным строкам · кит оболочки и мост планшета найдены · дубли web-admin перечислены с `файл:строка` · прецедент оболочки найден.
- `dimensions_failed`: **серверные read-маршруты не перечислены по доменам** (54 файла маршрутов — не разложены по 57 IPC-доменам; это работа Разведчика) · **права не сведены** (зона Хранителя прав) · **печать не проверена** (зона Печатника) · **объём переноса не посчитан** (зона Эффективщика) · **прод не читался**.
