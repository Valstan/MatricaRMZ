# Issue tracker: КАРМАН + docs/PENDING_FOLLOWUPS

> Конфигурация для навыков Matt Pocock. Канонические правила проекта — `AGENTS.md`; этот файл описывает только, где искать и куда писать задачи.

## Where tasks live

- **Промты владельца — раздел КАРМАНА `MatricaRMZ`** (мандат brain D-190): `node scripts/karman/prompts-section.mjs list`, `full`, `show <id>`, `archived`, `archive <id>`. Токен и URL сервиса лежат вне репозитория (env); правила — `AGENTS.md`, раздел «Промты проекта — раздел КАРМАНА».
- **Внутренний backlog** — `docs/PENDING_FOLLOWUPS.md` (индекс) и `docs/pending/<slug>.md` (тела записей). Завершённое уходит в `docs/COMPLETED.md`.
- **GitHub Issues не используются как трекер.** Не создавать их без отдельного решения владельца.
- **PR как поверхность запросов: нет.**

## When a skill says

- **publish to the issue tracker** — добавить пункт в `docs/PENDING_FOLLOWUPS.md` и создать `docs/pending/<slug>.md` по правилам `AGENTS.md`. Если задача пришла промтом владельца, обновить/взять промт через `scripts/karman/prompts-section.mjs`, а не выдумывать GitHub issue.
- **fetch the relevant ticket** — прочитать промт КАРМАНА по id или файл в `docs/pending/`, который назвал пользователь.
- **apply a triage label** — сопоставление ролей и меток смотри в `docs/agents/triage-labels.md`; в КАРМАНЕ/README-файлах используй статусы из `docs/PENDING_FOLLOWUPS.md`, не создавай GitHub-метки.

## Wayfinding

Карта усилия — запись в `docs/PENDING_FOLLOWUPS.md` с телом в `docs/pending/<slug>.md`; дочерние тикеты — отдельные файлы в `docs/pending/`, связанные ссылками. Если владелец ведёт усиление через КАРМАН, картой служит промт раздела КАРМАНА.
