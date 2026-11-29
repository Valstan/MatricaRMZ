# Измерение: data-at-rest (модель угроз d)
**Вопрос измерения:** Данные на диске и в транзите
**Модель угроз:** Данные at rest и в транзите: шифрование локальных кэшей, ключи в репозитории и логах, TLS-обвязка, бэкапы.
**Поверхности к обходу (план покрытия):**
- electron-app/src/main/services/localMiniMax
- electron-app/src/main/services/aiChatService.ts
- electron-app/src/main/services/fileSearchService.ts
- electron-app/src/main/services/fileContentReader.ts
- electron-app/src/main/ipc/register/mail.ts
- backend-api/src/routes/files.ts
- backend-api/src/services/fileNameService.ts
- backend-api/src/routes/backups.ts
- android-app
- deploy/systemd/matricarmz-backend-primary.service
- deploy/systemd/matricarmz-backend-secondary.service
**Фокус:** Ключи и токены в файлах и логах, локальная БД и её бэкапы, файлы-вложения и внешние хранилища, шифрование, TLS, учётные в конфигах сервисов, ПДн во временных и кэшированных файлах.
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
