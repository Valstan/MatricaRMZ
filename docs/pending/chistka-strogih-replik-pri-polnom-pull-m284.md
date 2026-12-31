# 🟡 Полный pull не чистит строгие реплики — удалённые строки переживают пересборку (M284) 🗓 since:2026-12-31

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг и отложенное»

**Закрыто 31.12.2026 (PR `fix/m284-full-pull-preclean`):** server-managed (pull-only) таблицы
контракта чистятся перед холодным снапшотом — список выводится из `SYNC_TABLE_OWNERSHIP` +
`SyncTableRegistry` (`electron-app/src/main/services/sync/fullPullPreClean.ts`), сторожа —
`fullPullPreClean.guard.test.ts` и `serverManagedSnapshotCoverage.guard.test.ts`. Грабля:
[M284](../gotchas/M284.md).

**Осталось открытым:**

1. **Таблицы с клиентским push** (`card_drafts`, `ui_screens`, `erp_nomenclature`, `chat_reads`,
   `erp_tool_instances`, `directory_tool_properties`, карточки двигателей/изделий, платежи
   договоров, строки инвентаризации) намеренно не чистятся: в них могут лежать неотправленные
   строки оператора, а `chat_reads` — состояние прочтения (промт КАРМАНА #1015). Чтобы чистить и
   их, нужен отдельный разбор: какие строки считать «ещё не отправленными» и что с ними делать
   при пересборке (перенос в очередь, экспорт, отказ). До тех пор удалённые на сервере строки
   этих таблиц переживают полный pull.
2. ~~**Проверка на стенде**~~ — **сделана 31.12.2026, 8/8 PASS:** удалённая на сервере строка
   не переживает `force_full_pull`, черновик (клиентский push) переживает оба пулла —
   [`evidence/2026-12-31-m284-full-pull-preclean/report.md`](../evidence/2026-12-31-m284-full-pull-preclean/report.md).

**Почему не срочно:** cold rebuild не является предусловием B6.1c-1 (вердикт совета, решение 5);
остаток относится только к таблицам, которые клиент пишет сам.
