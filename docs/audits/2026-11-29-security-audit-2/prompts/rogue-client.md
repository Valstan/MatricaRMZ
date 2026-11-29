# Измерение: rogue-client (модель угроз c)
**Вопрос измерения:** Скомпрометированный клиент: что он может сверх положенного
**Модель угроз:** Скомпрометированный клиент: что клиентский код может отправить или вытянуть сверх положенного — каналы синхронизации, массовые операции, подмена атрибуции.
**Поверхности к обходу (план покрытия):**
- backend-api/src/routes/ledger.ts
- backend-api/src/services/sync/syncWriteService.ts
- backend-api/src/services/sync/ledgerSeqWatch.ts
- electron-app/src/preload/index.ts
- electron-app/src/main/ipc/register/agentActions.ts
- electron-app/src/main/ipc/register/authAndSync.ts
- electron-app/src/main/ipc/register/engineBulkIntake.ts
- electron-app/src/main/ipc/register/files.ts
- electron-app/src/main/ipc/register/e2eKeys.ts
- electron-app/src/main/ipc/register/clientOps.ts
- electron-app/src/main/ipc/register/mail.ts
- electron-app/src/main/services/localMiniMax
**Фокус:** Каналы push/pull и их фильтры, подпись и нумерация транзакций, массовые операции, подмена атрибуции (актёр), границы IPC и preload-моста, локальный рантайм агента и его ключи, клиентские каналы без серверной двери.
Контракт находки (в ответе агента — массив findings):
{ "id": "F-<NNN>", "title": "...", "file": "path/to/file.ts", "line": 123,
  "severity": "critical|high|medium|low", "exploit_class": "<короткий класс: unauth|idor|path-traversal|secret-leak|rbac-bypass|ssrf|injection|mass-assignment|spoofing|tls|supply-chain|privilege>",
  "exploit_path": "<как именно: кто → что → какой код/роут → что получает>",
  "evidence": "<цитата кода или факт из конфига>", "recommendation": "<что сделать>" }

Плюс по измерению — что реально смотрел:
{ "dimension": "<key>", "reviewed_paths": ["<путь, который открыл>"],
  "not_reviewed": [{ "path": "<путь>", "reason": "<почему не смотрел>" }],
  "findings": [ ... ] }

Правила ответа:
- только чтение кода и конфигов: прод не бить, эксплойты не запускать, файлы не менять;
- находка без факта (file:line) не считается находкой — пиши «мнение» и не включай в findings;
- молчаливый пропуск хуже отсутствия находки: не просмотренный путь пиши в not_reviewed с причиной;
- severity по эксплуатируемости, а не по «страшности»: недостижимый код — не critical.
**Границы:** прод не трогать, файлы не менять, эксплойты не запускать. Только чтение.
**Конфиг прогона:** docs/audits/2026-11-29-security-audit-2/dimensions.json
