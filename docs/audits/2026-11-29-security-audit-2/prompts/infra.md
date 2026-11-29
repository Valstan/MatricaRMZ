# Измерение: infra (модель угроз f)
**Вопрос измерения:** Инфраструктура: порты, доступы, конфиги
**Модель угроз:** Инфраструктура: слушающие порты наружу, дефолты firewall, systemd-юниты под лишними правами, заголовки nginx.
**Поверхности к обходу (план покрытия):**
- deploy/nginx/matricarmz-backend.conf
- deploy/nginx/install.sh
- deploy/systemd/install.sh
- deploy/systemd/matricarmz-backend-primary.service
- deploy/systemd/matricarmz-backend-secondary.service
- deploy/systemd/matricarmz-minimax-worker.service
- deploy/systemd/matricarmz-cleanup-updates.service
- scripts/prod-ops/deploy-backend.sh
- backend-api/src/index.ts
- electron-app/src/main/index.ts
**Фокус:** Слушающие порты и bind-адреса, systemd-юниты (права, пользователь, EnvironmentFile), nginx (заголовки, TLS, CORS, лимиты), скрипты выката и выгрузки, доступ к боксу по ssh, файлы ключей на машинах.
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
