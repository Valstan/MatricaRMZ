# 🟡 Услуги: клиентские писатели на дверь — ждёт решения владельца (право в UI, офлайн) 🗓 since:2026-12-30

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг и отложенное»
**Открыто:** 30.12.2026 (подшаг 2b-2b трека B, план `docs/plans/track-b-b5-b6-design-2026-12.md`).

## Что осталось

Серверная дверь услуг написана (подшаг 2b-1, PR #2645), приказы о ценах переведены на id карточки
услуги (2b-2a). Не сделана клиентская часть: карточка услуги, быстрое создание услуги из наряда,
массовая правка марок и создание из пресета всё ещё пишут EAV-атрибуты
(`SimpleMasterdataDetailsPage.tsx`, `WorkOrderDetailsPage.tsx:1618-1691`, `ServicesByBrandPage.tsx:155-170`,
`createWarehouseNomenclatureFromDirectory.ts`).

## Два решения за владельцем

1. **Право в UI.** Карточка услуги рисуется под `masterdata.edit`
   (`electron-app/src/renderer/src/ui/auth/permissions.ts:118-122`), а сервер требует
   `services.edit` — и сегодняшний push EAV-строк типа `service`
   (`shared/src/domain/ledgerAuthz.ts:247`), и новая дверь
   (`backend-api/src/routes/services.ts:15`). Расхождение в обе стороны: роль `master` имеет
   `services.edit`, но не `masterdata.edit` (сервер разрешает, UI не даёт); `technolog` наоборот.
2. **Офлайн.** Дверь требует сетевой сессии: правка услуги перестаёт быть офлайновой
   (как у договоров — `electron-app/src/main/ipc/register/contracts.ts`). Либо так и оставляем
   честную ошибку, либо правки копятся в локальной очереди.

## Что уже решено и сделано

- Право на дверь — `services.edit` (решение владельца 29.12.2026).
- `part_ids`, `attachments`, `photos`, `shop`, `article` остаются EAV-записью: колонок под них
  в строгой таблице нет.
- Приказы о ценах — на id карточки услуги (решение владельца 29.12.2026), сделано в 2b-2a.
