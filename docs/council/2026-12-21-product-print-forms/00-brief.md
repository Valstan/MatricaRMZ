# Бриф: печатные формы карточки продукции и отчёт «продукция на заводе» (Э7)

> Совет созван 2026-12-21, ведущий — агент нитки «карточка продукции». Зона: **Печатник**
> (`print`). Устав роли — [`docs/advisors/print/CHARTER.md`](../../advisors/print/CHARTER.md).
> Протокол — [`docs/council/PROTOCOL.md`](../PROTOCOL.md). Совет ведётся **в основной сессии**
> (правило нитки: советы не в субагентах).

## Первая линза (§5 протокола): глобальные обработчики

**Готовая печатная обвязка есть — дорабатываем её, вторую печатную систему не заводим.**

- Печать карточки: `electron-app/src/renderer/src/ui/pages/EngineDetailsPage.tsx:355-397`
  (`printEngineReport` → `openPrintPreview`).
- Лист печати и типографика: `electron-app/src/renderer/src/ui/utils/printPreview.ts`
  (`renderSectionsHtml`, `printTypographyCss`), роли — `shared/src/domain/printTypography.ts`.
- Реестр форм: `shared/src/domain/printForms.ts:31-39` (entity keys: `engine_card`, `work_order`,
  `engine_list`, `parts_list`, …). Ключа для изделия нет ⇒ **переиспользуем `engine_card`**.
- Печать из списка: `electron-app/src/renderer/src/ui/components/ListPrintDialog.tsx` +
  `utils/listPrintColumns.ts` / `listPrintLayout.ts`.
- Пресет-отчёты: `electron-app/src/main/services/reports/` (context/dispatch/render/options/catalogs).

Подробности — [`05-global-lens.md`](05-global-lens.md).

## Что решаем

1. **Печатная форма карточки продукции.** Карточка изделия печатается сегодня тем же
   путём, что и карточка двигателя, с полями изделия в контексте печати — но заголовок формы
   звучит «Карточка двигателя», а складского блока (где изделие лежит) нет вовсе.
2. **Отчёт «продукция на заводе».** По плану Э7: «на ремфонде / в ремонте / готово к отгрузке»:
   остаток берётся из склада (Э6.1c — срез по позициям изделий), этап — из карточки.

## Что уже известно (ссылки на факты)

- Позиция изделия = зеркало карточки экземпляра: `id = directory_ref_id = id карточки`,
  `directory_kind='product'` (`shared/src/domain/warehouse.ts`, `WarehouseDirectoryKind.Product`).
- Срез остатков по позициям изделий есть на сервере и в клиентской реплике: флаг `productOnly`
  (`backend-api/src/services/warehouseService.ts` → `listWarehouseStock`; клиент —
  `electron-app/src/main/services/erpService.ts` → `localWarehouseStockList`), в UI —
  переключатель «Только изделия (продукция на заводе)» на странице «Остатки склада»
  (`electron-app/src/renderer/src/ui/pages/StockBalancesPage.tsx`).
- Складские документы изделия заводятся по карточке: приход / перемещение / отгрузка
  (`electron-app/src/renderer/src/ui/components/ProductStockDocumentDialog.tsx`).

## Ограничения

- Чужой код — только чтение; прод-данные и файлы печати на проде не трогаем.
- Печать строится **на клиенте** (из его SQLite-реплики) ⇒ печать может разойтись с сервером;
  это надо сказать пользователю формы, а не прятать.
- Бюджет: шаг Э7 — печатные формы карточки продукции и отчёт; маршрутный лист производства
  (зона Производственника) сюда не входит.
- Критерий успеха: печать карточки изделия называется своей формой и показывает, где изделие
  лежит; отчёт «продукция на заводе» печатается одним листом из данных склада и карточки.

## Состав

| Роль | Ключ | Зона в совете |
|---|---|---|
| Печатник | `print` | печатные формы, источник данных печати, один путь печати, подписи и слоты, кто читает форму |
| Складовщик | `warehouse` | остаток изделия и локации — что печатать можно, а что нельзя |
