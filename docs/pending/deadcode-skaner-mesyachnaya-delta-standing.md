# deadcode-сканер — месячная дельта (standing) 🗓 since:2026-06-16

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг»

`pnpm deadcode` (knip) настроен; файловые кандидаты закрыты (unused-files 0). **Фон:** ежемесячный прогон только дельты новых exports/types (на 2026-07-04 — 116+42, реального мёртвого кода нет: лишние `export` при module-internal использовании, экспорт ради тестов, типы публичных сигнатур; AI-сервисы «живое-но-не-подключённое» из-за geo-block — не трогать). **Следующий прогон ~2027-01-04.** + квартальный стратегический self-review (первое окно Q3 2026, авг-сен → письмо в `to-brain`). Письмо: `from-brain/2026-06-10-deadcode-gate-and-self-review.md`.

**Прогон 2026-12-04 (промт КАРМАНА #1178, безопасное обслуживание):** мёртвого кода не прибавилось — настоящие кандидаты те же два (`ListColumnsToggle.tsx`, `ListDropIndicator.tsx`, снятие — за владельцем). Но сканер выдал **50 ложных «неиспользуемых файлов»**: `knip.json` не знает про новые оболочки (`android-app`, `client-core`, `web-admin`) и стенд `bench/web-driver`. Числа дельты выросли по той же причине (экспортов 486, типов 138). Разбор и что делать — [пункт](deadcode-skaner-novye-obolochki-v-konfig-1178.md).

## Дельта по слою интерфейса (промт КАРМАНА #262)

Ниже — кандидаты, которые **никто не зовёт** (проверено поиском по всему слою `electron-app/src/renderer/src/ui/`, не только по knip). **Снятие функции решает владелец**, поэтому агент их не удалял — список на решение:

| Кандидат | Файл:строка | Что с ним |
|---|---|---|
| `ListColumnsToggle` (файл никем не импортируется) | `components/ListColumnsToggle.tsx` | Переключатель колонок; работающая замена — `components/ListColumnChips.tsx` |
| `ListDropIndicator` (файл никем не импортируется) | `components/ListDropIndicator.tsx` | Работающая замена — `utils/listDragVisual.ts` (`listDropIndicatorStyle`, её зовёт `hooks/useListReorder.ts`) |
| `_persistChatSide` | `App.tsx:3853` | Функция объявлена и не вызывается |
| `normalizeDimensionsValue` | `utils/partEav.ts:41` | Объявлена и не вызывается |
| `objectSupports` | `utils/objectActions.ts:173` | Объявлена и не вызывается |
| `tabAccent` | `utils/theme.ts:42` | Объявлена и не вызывается |

Мелкие дубли того же слоя — **не трогал** (цена правки ниже цены риска, а часть относится к чужим зонам): `readNumberCssVar` ×3, `isTypingTarget` ×2, `moveLine` ×2, `initialsOf` ×2, `fileExt` ×2, `renderCells` ×2 (отчётные страницы), `onSort` ×5, `normalizeLookupBaseCode` / `getTextLookupConfig` в `pages/EmployeeDetailsPage.tsx` и `pages/AdminPage.tsx` (против `utils/partEav.ts`), а также `keyValueTable` / `fileListHtml` в `web-admin/src/ui/EngineDetailsPage.tsx` — это чужая полоса ночи.
