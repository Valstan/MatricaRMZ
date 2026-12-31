# 🟡 Полный pull не чистит строгие реплики — удалённые строки переживают пересборку (M284) 🗓 since:2026-12-31

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «🟡 Техдолг и отложенное»

`clearLocalSyncTablesForFullPull` (`electron-app/src/main/services/syncService.ts:764-795`) удаляет
ровно 11 EAV/sync-таблиц и **ни одной строгой реплики** (`employees`, `directory_departments`,
`erp_tool_instances`, `ui_screens`, …). Поиск `db.delete(directoryDepartments|employees|erpToolInstances|uiScreens)`
по `electron-app/src/main/services` пуст. Холодный снапшот отдаёт только живые строки, поэтому
удалённая на сервере строка строгой таблицы переживает `force_full_pull` / `deep_repair` — тот же класс,
что комментарий в коде называет для `users` (`syncService.ts:779-784`).

Грабля записана: [M284](../gotchas/M284.md). Найдено советом 31.12.2026 (порог 426 и cold rebuild).

**Что нужно:** расширить список чистки на строгие реплики (в порядке «ребёнок → родитель») либо
завести сторож, который сверяет `SyncTableRegistry` со списком чистки. Проверка на стенде: удалить
строку `employees` на сервере, сделать `force_full_pull`, убедиться, что строки нет в локальной
реплике.

**Почему не срочно:** cold rebuild не является предусловием B6.1c-1 (вердикт совета, решение 5), но
до B6.4 починить обязательно — иначе «холодная пересборка отставшим» не будет пересборкой.
