# Измерение: unauth-external (модель угроз a)
**Вопрос измерения:** Что достижимо без токена
**Модель угроз:** Неаутентифицированный внешний: что достижимо без токена — открытые роуты, дефолтные креды, дебаг-эндпоинты, утечка сведений в ошибках и ответах.
**Поверхности к обходу (план покрытия):**
- backend-api/src/index.ts
- backend-api/src/routes/health.ts
- backend-api/src/routes/updates.ts
- backend-api/src/routes/dispatcher.ts
- backend-api/src/routes/aiChat.ts
- backend-api/src/routes/aiAgent.ts
- backend-api/src/routes/exchangeBot.ts
- backend-api/src/routes/files.ts
- backend-api/src/routes/search.ts
- backend-api/src/routes/auth.ts
- backend-api/src/services/updateDispatcherService.ts
- deploy/nginx/matricarmz-backend.conf
**Фокус:** Открытые роуты без auth-middleware, дефолтные креды, дебаг-эндпоинты, утечка сведений в ошибках и в теле ответов, публичные файлы обновлений и торрент-каналы.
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
