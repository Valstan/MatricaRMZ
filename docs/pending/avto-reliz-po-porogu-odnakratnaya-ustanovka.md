# 🟡 Авто-релиз по порогу: однократная установка выкатки 🗓 since:2026-12-01

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «📅 Календарь ротаций и дедлайнов» + «🟡 Техдолг»

**Что это.** Механика авто-релиза по порогу накопленных критических обновлений собрана
(промт КАРМАНА #512, решение владельца D-273): триггер считает критические обновления, сверяет
с порогом из конфигурации, проверяет страховки и готовит релизный PR — теми же шагами, что
команда `/reliz`. План и обоснование — [`plans/auto-release-by-threshold-2026-12.md`](../plans/auto-release-by-threshold-2026-12.md).

**Что осталось за владельцем.** Два однократных шага — без них механика не доходит до конца.

**Шаг 1. Токен для GitHub (без него авто-релиз упирается в CI).**
По правилу GitHub события, созданные `GITHUB_TOKEN`, новых прогонов воркфлоу не порождают
(исключения — `workflow_dispatch` и `repository_dispatch`). Отсюда две остановки:

- PR, созданный `GITHUB_TOKEN`, **не запускает CI** — прогоны висят в состоянии
  «требует подтверждения» (Approve workflows to run), то есть авто-мерж по зелёному CI не
  срабатывает никогда;
- тег, push'нутый `GITHUB_TOKEN`, **не запускает сборку артефактов** (инсталлятор и APK).

Поэтому нужен PAT. Создать в GitHub (Settings → Developer settings → Personal access tokens →
Fine-grained) с правами на репозиторий **MatricaRMZ**: `Contents: Read and write`,
`Pull requests: Read and write`; положить его в секреты репозитория под именем
**`AUTO_RELEASE_TOKEN`** (Settings → Secrets and variables → Actions → New repository secret).

Пока PAT не заведён, воркфлоу работает на `GITHUB_TOKEN`: сборку по тегу он запускает
явно (`gh workflow run`), а вот CI на созданном релизном PR потребует ручного подтверждения —
то есть релизный PR придётся смержить руками. Это НЕ поломка, а сознательная остановка с
честной причиной в сводке прогона.

**Шаг 2. Установка авто-выкатки на боевом контуре** — на сервере проекта:

```bash
bash deploy/systemd/install-auto-release.sh
```

Скрипт ставит в `/usr/local/bin/matricarmz-auto-rollout.sh`, библиотеку сравнения версий — в
`/usr/local/lib/matricarmz/version.sh`, юниты `matricarmz-auto-release.{service,timer}` — в
`/etc/systemd/system/`, подставляя сервисного пользователя и каталог репозитория, и включает
таймер (раз в 10 минут). После этого бокс **сам** замечает свежий релизный тег и выкатывает его:
бэкенд → артефакты обновления → APK планшета → приёмка.

**Что НЕ меняется.** Прод в нитке не трогали: до установки релиз выходит по команде владельца,
после — сам (по порогу). Ручной путь (`/reliz`) работает как раньше.

**Тормоз на боевом контуре** (если выкатывать не надо):

```bash
sudo systemctl edit matricarmz-auto-release.service   # Environment=MATRICA_AUTO_RELEASE_ENABLED=0
```

**Проверка после установки** (на боксе, без выкатки):

```bash
sudo systemctl list-timers matricarmz-auto-release.timer --no-pager
MATRICA_DRY_RUN=1 /usr/local/bin/matricarmz-auto-rollout.sh --dry-run
sudo journalctl -u matricarmz-auto-release.service -n 50 --no-pager
```

**Что ещё за владельцем после первого авто-релиза:** прочитать машинный текст «что нового» в
релизном PR (первый авто-релиз идёт с подтверждением — PR создаётся черновиком) и переключить
`autoRelease.requireHumanConfirmation` в `scripts/release/release-policy.json` на `false`
(один PR) — дальше релиз идёт без подтверждения.
