# 🟡 Переменная `--panel` в конструкторе экранов и `--panel-bg` в двух диалогах: чинить или нет — решение за владельцем (промт КАРМАНА #1086) 🗓 since:2026-12-03

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) ⇒ «🟡 Техдолг и отложенное»
**Промт КАРМАНА:** #1086 (всплывающее меню отбора по виду) — находка вскрылась попутно.
**Дата:** 03.12.2026. **Состояние:** открыто, решение за владельцем.

## Что нашли

Меню отбора по виду было прозрачным: фон задан `background: 'var(--panel)'`, а переменной
`--panel` **нет ни в одной теме** (`global.css`: светлая `:67-73`, тёмная `:175-181`,
«олива» `:275-281`), и объявления `--panel` в программе нет вообще. Без запасного
значения фон не применяется ⇒ меню прозрачное.

В том же духе — ещё шесть мест, где переменная `--panel` тоже не задана:

| Файл | Место | Что там объявлено | Чем это на самом деле |
|---|---|---|---|
| `electron-app/src/renderer/src/ui/pages/CustomReportsPage.tsx:29` | контейнер макета | `var(--panel, transparent)` | прозрачный фон — **намерение** (контейнер на общем фоне) |
| `electron-app/src/renderer/src/ui/pages/CustomReportsPage.tsx:618` | плашка в макете | `var(--panel, #fff)` | белый — макет конструктора всегда светлый |
| `electron-app/src/renderer/src/ui/pages/CustomReportsPage.tsx:647` | чип в макете | `var(--panel, #e2e8f0)` | серый — часть макета |
| `electron-app/src/renderer/src/ui/pages/UserScreenViewPage.tsx:47` | контейнер | `var(--panel, transparent)` | прозрачный — **намерение** |
| `electron-app/src/renderer/src/ui/pages/UserScreenViewPage.tsx:85` | плашка | `var(--panel, #fff)` | белый — макет |
| `electron-app/src/renderer/src/ui/pages/UserScreenViewPage.tsx:269` | блок | `var(--panel, transparent)` | прозрачный — **намерение** |
| `electron-app/src/renderer/src/ui/pages/ScreenEditorPage.tsx:72` | контейнер | `var(--panel, transparent)` | прозрачный — **намерение** |
| `electron-app/src/renderer/src/ui/uiBuilder/MockupCanvas.tsx:293` | обводка подписи | `var(--panel, #fff)` | белый — обводка «halo» на макете |
| `electron-app/src/renderer/src/ui/components/ScrapReturnToFundDialog.tsx:172` | диалог | `var(--panel-bg, #fff)` | белый диалог **в тёмной теме — белый** |
| `electron-app/src/renderer/src/ui/components/ScrapStageBlockDialog.tsx:89` | диалог | `var(--panel-bg, #fff)` | то же |

**Вывод по меню всплывающих (их чинили в этой нитке):** два места с настоящим дефектом —
`KindQuickFilter` и `WarehouseDocumentStatusFilterDropdown` — исправлены (промт #1086):
фон теперь `var(--surface, #fff)` из темы.

**Остальное — не дефект, а замысел:** в конструкторе экранов (макеты, чипы, обводки)
запасной вариант и есть нужный цвет; там фон работает так, как задумано.

**Отдельно стоит `--panel-bg`** в двух диалогах (`ScrapReturnToFundDialog`,
`ScrapStageBlockDialog`): переменной нет, запасной вариант `#fff` → **диалог всегда белый**,
даже в тёмной теме. Это заметно, но не то, на что жаловался владелец.

## Что сделано в этой нитке

- Всплывающие меню (4 потребителя общего хука `useAnchoredPopup`) — фон из темы,
  правило одно: `POPUP_SURFACE_STYLE` в `PopupLayer.tsx`.
- Сторож `popupLayer.guard.test.ts`: ни одно меню на общем хуке не использует `var(--panel)`.
- Конструктор экранов и два диалога — **не тронуты** (замысел + не та зона).

## Варианты (решение за владельцем)

1. **Оставить как есть** (рекомендация): в конструкторе экранов так и задумано; лишняя
   правка тронет макеты.
2. **Завести `--panel` в темах** (`global.css`) — тогда `var(--panel, …)` начнёт брать
   тему, и все макеты станут «живыми» в тёмной теме. Требует правки и проверки макетов.
3. **Починить два диалога `--panel-bg`** — заменить на `var(--surface, #fff)` (диалоги
   станут тематическими). Маленькая правка, отдельная нитка.

## Следы

- Правка меню: PR нитки #1086 (ветка `fix/popup-anchoring-1086`).
- Реестр глобальных модулей: [`../GLOBAL_MODULES.md`](../GLOBAL_MODULES.md) — строка
  `PopupLayer.tsx` (общий слой всплывающих меню).
