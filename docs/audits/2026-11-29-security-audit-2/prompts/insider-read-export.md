# Измерение: insider-read-export (модель угроз b)
**Вопрос измерения:** Выгрузка и ПДн: СИЗ, сотрудники, дети, экспорт, журнал
**Модель угроз:** Аутентифицированный злоумышленник-оператор: IDOR, подъём привилегий, обход RBAC, mass assignment, чтение чужих данных через списки, поиск, экспорт.
**Поверхности к обходу (план покрытия):**
- backend-api/src/routes/ppe.ts
- backend-api/src/routes/employees.ts
- backend-api/src/routes/children.ts
- backend-api/src/routes/adminAudit.ts
- backend-api/src/services/fileNameService.ts
- shared/src/domain/auditObject.ts
- electron-app/src/main/ipc/register/exports.ts
- electron-app/src/main/ipc/register/ppeOneCExport.ts
**Фокус:** Утечка ПДн-атрибутов (зарплата, паспорт, ИНН) мимо фильтра; чужие карточки по id; ограничение объёма выгрузки и её журналирование; путь в имени выгружаемого файла; кто видит чужой журнал действий.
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
