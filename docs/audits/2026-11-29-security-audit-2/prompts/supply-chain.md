# Измерение: supply-chain (модель угроз e)
**Вопрос измерения:** Цепочка поставки и CI
**Модель угроз:** Supply chain и CI: секреты в workflow, неподписанные артефакты, автообновление без проверки целостности, протухание токенов.
**Поверхности к обходу (план покрытия):**
- .github/workflows
- scripts/signing
- stub-updater
- backend-api/src/services/updateDispatcherService.ts
- backend-api/src/routes/updates.ts
- scripts/ci/stage-local-minimax-runtime.mjs
- package.json
- pnpm-lock.yaml
**Фокус:** Секреты в workflow и в репозитории, подпись артефактов и их проверка клиентом, автообновление без проверки целостности, пиннинг зависимостей и overrides, сборка локального рантайма в релизе, токены с протуханием.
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
