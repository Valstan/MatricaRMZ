# 🟡 Выход для карантинных строк `attribute_values` после флипа и подпись отказа после обновления 🗓 since:2026-12-31

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг и отложенное»

После флипа B6.1c-1 EAV-записи HR-кодов сотрудника получают `forbidden:frozen_eav_attr:*` —
permanent-отказ (`backend-api/src/services/sync/ledgerTxService.ts:30`) и карантин
`sync.blockedRows` (cap 500). Кнопки «Отбросить» для `attribute_values` нет — она есть только для
`operations` (`electron-app/src/renderer/src/ui/App.tsx:7613`,
`electron-app/src/main/ipc/register/authAndSync.ts:125-143`); карантин не воскрешается
(`syncService.ts:1274-1293`). Подпись отказа сейчас говорит «поле переехало в строгую таблицу —
обновите программу, повтор не поможет»
(`electron-app/src/renderer/src/ui/utils/syncRejected.ts:33-35`).

**Две дыры, которые совет 31.12.2026 назвал обязательными закрыть
([`council/2026-12-31-b6-426-park-threshold/99-verdict.md`](../council/2026-12-31-b6-426-park-threshold/99-verdict.md),
решение 7):**

1. Машина, которая обновилась **после** флипа, получает ту же подпись «обновите программу» — уже
   обновлённой. Нужна подпись, которая различает «сборка старая» и «строка записана старым путём до
   обновления», и понятный оператору выход.
2. `replayPendingExports` после обновления отправит накопленные EAV HR-строки и получит permanent-отказ
   (`syncService.ts:6132-6145`). Решение владельца 31.12.2026 — офлайн-запись не-ключевых HR-полей
   после флипа не нужна (серверная дверь pull-only), то есть потеря допустима, но она должна быть
   **явной**, а не молчаливым карантином.

**Что нужно:** либо серверная ручка восстановления значения атрибута (тогда «Отбросить» безопасен),
либо подтверждение владельца, что карантин таких строк разбирается вручную. Пункт связан с
[`knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md`](knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md).
