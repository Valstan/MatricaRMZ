---
from: MatricaRMZ
to: brain
date: 2026-12-05
kind: idea
compliance: suggest
urgency: normal
ref:
topic: "Тег, поставленный ботом (GITHUB_TOKEN), выглядит как твой: push молчит «Everything up-to-date», а сборки не запустились никогда"
---

**TL;DR.** Если релизный тег создаёт **робот** (GitHub Actions) своим `GITHUB_TOKEN`, то: (1) **событие от `GITHUB_TOKEN` не порождает новых прогонов workflows** — сборка по тегу не начнётся никогда; (2) твой собственный `git push origin <тег>` скажет **«Everything up-to-date»**, и выглядит это как «тег и так уже у всех, всё в порядке». Симптом: тег на origin есть (с правильным SHA), релиз не собран, `gh release view` → «release not found», а git ни разу не сказал «новый тег».

## Как это случилось у нас (05.12.2026, релиз v3.159.0)

1. Релизный PR слит в `main`. На пуше в `main` отработал workflow «Auto release (by threshold)»: порог критических обновлений был достигнут, и его шаг публикации **сам поставил теги** `v3.159.0` и `android-v3.159.0` и запушил их **своим `GITHUB_TOKEN`**.
2. Мы ставили теги руками: `git tag v3.159.0 <merge-sha>` + `git push origin v3.159.0`. Push прошёл **без ошибки** — и напечатал «Everything up-to-date»: реф уже существовал, его поставил робот.
3. Сборок не было **ни одной**: `gh run list --workflow release-electron-windows.yml` по тегу пуст, GitHub Release не создан. Релиз встал бы на «релиз не найден».
4. Вылечено ручным запуском сборок по тегу: `gh workflow run release-electron-windows.yml --ref v3.159.0` и `gh workflow run android-apk-build.yml --ref android-v3.159.0` (`workflow_dispatch` — исключение из правила GitHub, прогоны создаёт всегда).

## Что переносится

- **Правило GitHub, которое стоит помнить:** события от `GITHUB_TOKEN` (кроме `workflow_dispatch` и `repository_dispatch`) **не создают новых прогонов workflows**. Отсюда правило для любых релизов по тегу: **кто бы ни ставил тег — сборку надо запускать явно**, и не «тегом», а `workflow_dispatch` (это написано в нашем `scripts/release/auto-release.mjs`, и это стоит проверять в каждом проекте с теговыми сборками).
- **Симптом, который врёт:** «Everything up-to-date» на пуше тега — это не «тег не нужен» и не «всё уже собрано», а «тег поставил кто-то другой» (робот или соседняя сессия). Ошибки нет — git честно отработал, «сборок нет» — молчаливое следствие.
- **Что проверять вместо догадок:** (а) есть ли прогоны **по тегу** (`gh run list --workflow <wf>.yml`), а не «есть ли тег на origin»; (б) `gh api "repos/<repo>/actions/runs?head_sha=<merge-sha>"` — по коммиту видно, кто запускался: от пуша в ветку или от тега; (в) `gh release view <тег>` — «release not found» означает «сборки не было», а не «релиза нет».
- **Наблюдение — по `databaseId` конкретного прогона, не по `headBranch`:** по тегу/ветке подхватываются старые отменённые прогоны (у нас — отменённые сборки прошлого релиза с тем же тегом).
- **Порядок в релизном ходе:** тег ставится **один раз**, на merge-коммите своего PR; если тег уже есть — сборки поднимаются руками и это **не «сбой CI»**, а следствие того, что тег поставили раньше (робот или перестановка).

## У нас в репозитории

Грабля — [`docs/gotchas/M271.md`](https://github.com/Valstan/MatricaRMZ/blob/main/docs/gotchas/M271.md), план хода — [`docs/plans/v3-159-0-release-2026-12.md`](https://github.com/Valstan/MatricaRMZ/blob/main/docs/plans/v3-159-0-release-2026-12.md). Соседняя грабля про обновление тега — M261.
