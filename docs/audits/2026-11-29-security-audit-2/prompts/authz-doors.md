# Измерение: authz-doors (модель угроз b)
**Вопрос измерения:** Двери записи и права: что может изменить строку
**Модель угроз:** Аутентифицированный злоумышленник-оператор: IDOR, подъём привилегий, обход RBAC, mass assignment, чтение чужих данных через списки, поиск, экспорт.
**Поверхности к обходу (план покрытия):**
- shared/src/domain/ledgerAuthz.ts
- backend-api/src/services/sync/ledgerAuthzGuard.ts
- backend-api/src/services/sync/syncWriteService.ts
- backend-api/src/services/employeeAuthService.ts
- backend-api/src/routes/adminUsers.ts
- backend-api/src/routes/adminMasterdata.ts
- backend-api/src/routes/adminClients.ts
- backend-api/src/routes/sync.ts
- backend-api/src/routes/maintenance.ts
**Фокус:** Масс-ассайгмент и подмена атрибутов через sync-путь, обход RBAC, эскалация роли, гейт write-authz (ledgerAuthz), привилегированные серверные операции, bootstrap-суперадмин.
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
