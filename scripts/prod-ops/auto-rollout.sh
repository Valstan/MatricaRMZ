#!/usr/bin/env bash
# Авто-выкатка релиза на боевой контур по тегу `vX.Y.Z`.
#
# Зачем: решение владельца (D-273, промт КАРМАНА #512) — «релиз выходит сам,
# когда накопился порог критических обновлений». Релизный PR мёржится сам
# (зелёный CI), тег ставит триггер, а ДАЛЬШЕ — выкатка: бэкенд, артефакты
# обновления, APK планшета, приёмка. Этим занимается этот скрипт на боксе.
#
# Почему скрипт на боксе, а не шаг в CI: прод не должен получать SSH-ключи от
# GitHub Actions. Бокс и так умеет качать с GitHub CDN (`fetch-client-artifacts.sh`)
# и знает свой репозиторий — скрипту достаточно спросить «есть ли тег новее
# установленной версии».
#
# Что скрипт НЕ делает (никогда):
#   - не применяет деструктивные миграции (DROP/DELETE/TRUNCATE/lossy UPDATE) —
#     гейт #025: останавливается и ждёт владельца;
#   - не откатывает версию (откат — за владельцем);
#   - не трогает ничего, кроме выкатки релиза и его приёмки.
#
# Тормоз: MATRICA_AUTO_RELEASE_ENABLED=0 — выкатка не идёт (работает ДО
# необратимых шагов: миграции, рестарт сервисов, замена артефактов).
#
# Запуск:
#   bash scripts/prod-ops/auto-rollout.sh              # выкатка, если есть новый тег
#   bash scripts/prod-ops/auto-rollout.sh --dry-run    # только план, ничего не делать
#
# Переменные (для приёмки на фикстурах):
#   MATRICA_REPO_DIR             каталог репозитория на боксе (по умолчанию $HOME/MatricaRMZ)
#   MATRICA_AUTO_RELEASE_ENABLED 0 — тормоз (выкатка не идёт)
#   MATRICA_LATEST_TAG           подставить тег мимо опроса GitHub
#   MATRICA_CURRENT_VERSION      подставить установленную версию мимо /health
#   MATRICA_DRY_RUN              1 — печатать план, ничего не выполнять
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Правило сравнения версий — общее (scripts/prod-ops/lib-version.sh). На боксе
# скрипт ставится отдельно от репозитория, поэтому у него свой путь к библиотеке.
# shellcheck source=scripts/prod-ops/lib-version.sh
for _lib in "$SCRIPT_DIR/lib-version.sh" "/usr/local/lib/matricarmz/version.sh"; do
  if [ -f "$_lib" ]; then source "$_lib"; break; fi
done
if ! declare -F version_cmp >/dev/null 2>&1; then
  echo "НЕ НАЙДЕНА библиотека сравнения версий (lib-version.sh) — нечего делать." >&2
  exit 1
fi

REPO_DIR="${MATRICA_REPO_DIR:-$HOME/MatricaRMZ}"
UPDATES_DIR="${MATRICA_UPDATES_DIR:-/opt/matricarmz/updates}"
ANDROID_DIR="$UPDATES_DIR/android"
STAGE="${MATRICA_AUTO_RELEASE_STAGE:-$HOME/upload}"
LOG_DIR="${MATRICA_AUTO_RELEASE_LOG_DIR:-/var/log/matricarmz}"
GITHUB_REPO="${GITHUB_REPO:-Valstan/MatricaRMZ}"
HEALTH_PORTS="${MATRICA_HEALTH_PORTS:-3001 3002}"

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) echo "НЕПОНЯТЫЙ АРГУМЕНТ: $arg" >&2; exit 2 ;;
  esac
done
[ "${MATRICA_DRY_RUN:-0}" = "1" ] && DRY_RUN=1

log() { printf '[%s] %s\n' "$(date +%FT%T%z)" "$*"; }

# ── Тормоз ────────────────────────────────────────────────────────────
if [ "${MATRICA_AUTO_RELEASE_ENABLED:-1}" != "1" ]; then
  log "ТОРМОЗ: авто-выкатка выключена (MATRICA_AUTO_RELEASE_ENABLED=${MATRICA_AUTO_RELEASE_ENABLED:-1}) — выкатка не идёт."
  exit 0
fi

if [ ! -d "$REPO_DIR/.git" ] && [ ! -f "$REPO_DIR/.git" ]; then
  log "РЕПОЗИТОРИЙ НЕ НАЙДЕН: $REPO_DIR — выкатка не идёт."
  exit 1
fi

# ── Свежий релизный тег ───────────────────────────────────────────────
latest_tag() {
  if [ -n "${MATRICA_LATEST_TAG:-}" ]; then echo "$MATRICA_LATEST_TAG"; return; fi
  local best="" v
  while read -r v; do
    v="${v#v}"
    [ -z "$v" ] && continue
    best="$(version_max "$best" "$v")"
  done < <(git -C "$REPO_DIR" ls-remote --tags --refs origin "refs/tags/v*.*.*" 2>/dev/null \
    | awk '{print $2}' | sed 's#refs/tags/##')
  [ -z "$best" ] && return 0
  echo "v${best}"
}

LATEST_TAG="$(latest_tag)"
if [ -z "$LATEST_TAG" ] || [ "$LATEST_TAG" = "v" ]; then
  log "РЕЛИЗНЫХ ТЕГОВ НЕТ — выкатывать нечего."
  exit 0
fi
LATEST_VERSION="${LATEST_TAG#v}"

# ── Установленная версия ──────────────────────────────────────────────
current_version() {
  if [ -n "${MATRICA_CURRENT_VERSION:-}" ]; then echo "$MATRICA_CURRENT_VERSION"; return; fi
  for port in $HEALTH_PORTS; do
    v="$(curl -s --max-time 10 "http://127.0.0.1:${port}/health" 2>/dev/null \
      | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"
    if [ -n "$v" ]; then echo "$v"; return; fi
  done
  echo ""
}

CURRENT_VERSION="$(current_version)"
if [ -z "$CURRENT_VERSION" ]; then
  log "НЕ ПОНЯЛ УСТАНОВЛЕННУЮ ВЕРСИЮ (нет ответа /health) — выкатка не идёт."
  exit 1
fi

CMP="$(version_cmp "$LATEST_VERSION" "$CURRENT_VERSION")"

# ── Артефакты клиента на месте? ─────────────────────────────────────────
# «Выкатывать нечего» — это не только «бэкенд новой версии». Если первый прогон
# упал на шаге 4 (релиз на GitHub ещё не опубликован), то бэкенд УЖЕ новой
# версии, а артефакты клиента — нет. Следующий прогон по версии бэкенда скажет
# «нечего выкатывать», и клиент останется на прошлой сборки до следующего
# релиза (живой случай v3.164.0, грабля M276). Поэтому проверяем и артефакты.
client_artifacts_present() {
  local v="$1"
  [ -f "$UPDATES_DIR/MatricaRMZ-Setup-${v}.exe" ] || return 1
  [ -f "$UPDATES_DIR/MatricaRMZ-Setup-${v}.exe.blockmap" ] || return 1
  [ -f "$UPDATES_DIR/latest.yml" ] || return 1
  return 0
}

if [ "$CMP" -lt 0 ]; then
  # Тег СТАРЕЕ установленной версии — катить назад нельзя (это откат, решение
  # владельца). Ничего не выкатываем.
  log "Установлена $CURRENT_VERSION, свежий тег $LATEST_TAG — тег СТАРЕЕ установленной версии, выкатывать нечего."
  exit 0
fi

# Бэкенд УЖЕ этой версии — шаг 3 (перевыкладка бэкенда) не нужен: он лишь
# перезапустит сервисы ради того же билда.
BACKEND_UP_TO_DATE=0
if [ "$CMP" -eq 0 ]; then
  BACKEND_UP_TO_DATE=1
  if client_artifacts_present "$LATEST_VERSION"; then
    log "Установлена $CURRENT_VERSION, свежий тег $LATEST_TAG — новее нет, выкатывать нечего."
    exit 0
  fi
  log "Установлена $CURRENT_VERSION, свежий тег $LATEST_TAG — новее нет, НО артефакты клиента не на месте: докатываю шаги 4–5."
else
  log "Выкатка: $CURRENT_VERSION → $LATEST_VERSION (тег $LATEST_TAG)."
fi

# ── Миграции: деструктивные — стоп (гейт #025) ────────────────────────
#
# СНАЧАЛА ТЕГИ. Дифф `OLD_TAG..LATEST_TAG` работает по тегам, а тег приходит с push'а
# релиза — и в клоне бокса его на этом шаге ещё может не быть (`git pull` ниже по шагам).
# Без тегов дифф молчит ⇒ «Миграций в релизе нет» ⇒ db:migrate ПРОПУСКАЕТСЯ, а новый
# бэкенд падает на «column does not exist» (живой случай: релиз v3.170.0 на боевом контуре,
# 22.12.2026 — миграции 0148–0150 пришлось применить руками, минуту после выкатки).
git -C "$REPO_DIR" fetch --tags --quiet 2>/dev/null || true
OLD_TAG="v${CURRENT_VERSION}"
MIGRATION_FILES=""
if git -C "$REPO_DIR" rev-parse -q --verify "refs/tags/${OLD_TAG}" >/dev/null 2>&1; then
  MIGRATION_FILES="$(git -C "$REPO_DIR" diff --name-only "${OLD_TAG}..${LATEST_TAG}" -- backend-api/drizzle/ 2>/dev/null || true)"
fi
if [ -n "$MIGRATION_FILES" ]; then
  DESTRUCTIVE="$(git -C "$REPO_DIR" diff "${OLD_TAG}..${LATEST_TAG}" -- backend-api/drizzle/ 2>/dev/null \
    | grep -Ei 'DROP[[:space:]]+(TABLE|COLUMN|INDEX)|TRUNCATE[[:space:]]+TABLE|DELETE[[:space:]]+FROM' || true)"
  if [ -n "$DESTRUCTIVE" ]; then
    log "ГЕЙТ #025: релиз везёт деструктивную миграцию — авто-выкатка ОСТАНОВЛЕНА, ждём владельца."
    log "Миграции: $(echo "$MIGRATION_FILES" | tr '\n' ' ')"
    exit 3
  fi
  log "Миграции в релизе (аддитивные): $(echo "$MIGRATION_FILES" | tr '\n' ' ')"
else
  log "Миграций в релизе нет."
fi

if [ "$DRY_RUN" -eq 1 ]; then
  log "ПЛАН (dry-run, ничего не выполняется):"
  log "  1. git pull --ff-only в $REPO_DIR"
  [ -n "$MIGRATION_FILES" ] && log "  2. db:migrate (аддитивные миграции)"
  if [ "$BACKEND_UP_TO_DATE" -eq 1 ]; then
    log "  3. бэкенд уже $CURRENT_VERSION — перевыкладка не нужна"
  else
    log "  3. scripts/prod-ops/deploy-backend.sh"
  fi
  log "  4. TAG=$LATEST_TAG scripts/prod-ops/fetch-client-artifacts.sh"
  log "  5. APK: scripts/prod-ops/fetch-android-apk.sh $LATEST_VERSION → $ANDROID_DIR/MatricaRMZ-$LATEST_VERSION.apk (sha256 сверяется с манифестом ассета ДО переноса)"
  log "  6. scripts/prod-ops/cleanup-old-apks.sh"
  log "  7. приёмка: /health на портах $HEALTH_PORTS, /updates/status, blockmap, планшетный dispatcher"
  exit 0
fi

# ── Выкатка ───────────────────────────────────────────────────────────
log "Шаг 1: обновляю дерево репозитория"
git -C "$REPO_DIR" pull --ff-only

if [ -n "$MIGRATION_FILES" ]; then
  log "Шаг 2: применяю миграции (аддитивные)"
  (cd "$REPO_DIR" && corepack pnpm -F @matricarmz/backend-api db:migrate)
else
  log "Шаг 2: миграций нет — пропускаю db:migrate"
fi

if [ "$BACKEND_UP_TO_DATE" -eq 1 ]; then
  log "Шаг 3: бэкенд уже $CURRENT_VERSION — перевыкладка не нужна, пропускаю"
else
  log "Шаг 3: выкатываю бэкенд (deploy-backend.sh)"
  bash "$REPO_DIR/scripts/prod-ops/deploy-backend.sh"
fi

log "Шаг 4: кладу артефакты обновления (fetch-client-artifacts.sh)"
TAG="$LATEST_TAG" bash "$REPO_DIR/scripts/prod-ops/fetch-client-artifacts.sh"

log "Шаг 5: кладу APK планшета"
mkdir -p "$STAGE" "$ANDROID_DIR"
APK_NAME="MatricaRMZ-${LATEST_VERSION}.apk"
# Выбор файла и сверка sha256 — в отдельном скрипте: там правило «какой файл
# вообще можно класть» проверяется смоуком на фикстурах. Ключевое: файл берётся
# ИЗ ПАПКИ ПРОГОНА (не «первый *.apk в общем staging»), и перенос разрешён
# ТОЛЬКО после совпадения sha256 с цифрой ассета в GitHub API.
if MATRICA_UPDATES_DIR="$UPDATES_DIR" \
   MATRICA_ANDROID_DIR="$ANDROID_DIR" \
   MATRICA_AUTO_RELEASE_STAGE="$STAGE" \
   GITHUB_REPO="$GITHUB_REPO" \
   bash "$REPO_DIR/scripts/prod-ops/fetch-android-apk.sh" "$LATEST_VERSION"; then
  log "  APK на месте: $ANDROID_DIR/$APK_NAME"
else
  log "  APK НЕ положен (см. причину выше) — шаг 5 пропущен, планшет остаётся на прошлой сборке."
fi
bash "$REPO_DIR/scripts/prod-ops/cleanup-old-apks.sh" --dry-run || true
bash "$REPO_DIR/scripts/prod-ops/cleanup-old-apks.sh"

# ── Приёмка ───────────────────────────────────────────────────────────
log "Шаг 6: приёмка"
FAILED=0
for port in $HEALTH_PORTS; do
  body="$(curl -s --max-time 15 "http://127.0.0.1:${port}/health" || true)"
  if echo "$body" | grep -q "\"version\":\"${LATEST_VERSION}\""; then
    log "  :${port}/health → версия ${LATEST_VERSION} ✓"
  else
    log "  :${port}/health → НЕ ${LATEST_VERSION}: ${body:-нет ответа} ✗"
    FAILED=1
  fi
done

status="$(curl -sSk --max-time 15 "https://127.0.0.1/updates/status" || true)"
if echo "$status" | grep -q "\"version\":\"${LATEST_VERSION}\"" && ! echo "$status" | grep -q '"lastError":"'; then
  log "  /updates/status → ${LATEST_VERSION}, lastError пусто ✓"
else
  log "  /updates/status → НЕ ${LATEST_VERSION} или есть lastError ✗"
  FAILED=1
fi

blockmap_code="$(curl -sSk -o /dev/null -w '%{http_code}' --max-time 20 "https://127.0.0.1/updates/file/MatricaRMZ-Setup-${LATEST_VERSION}.exe.blockmap" || true)"
if [ "$blockmap_code" = "200" ]; then
  log "  blockmap → 200 ✓"
else
  log "  blockmap → ${blockmap_code:-нет ответа} ✗"
  FAILED=1
fi

plan="$(curl -sSk --max-time 20 "https://127.0.0.1/dispatcher/update-plan?platform=android&current=${CURRENT_VERSION}" || true)"
if echo "$plan" | grep -q "${LATEST_VERSION}"; then
  log "  планшетный план → ${LATEST_VERSION} ✓"
else
  log "  планшетный план → не ${LATEST_VERSION} ✗"
  FAILED=1
fi

# ── Отчёт ─────────────────────────────────────────────────────────────
mkdir -p "$LOG_DIR" 2>/dev/null || true
REPORT="$LOG_DIR/auto-release-${LATEST_VERSION}.log"
{
  echo "Выкатка v${LATEST_VERSION} (тег ${LATEST_TAG}) — $(date +%FT%T%z)"
  echo "Было: ${CURRENT_VERSION}"
  echo "Миграции: ${MIGRATION_FILES:-нет}"
  echo "Приёмка: $([ "$FAILED" -eq 0 ] && echo 'зелёная' || echo 'КРАСНАЯ')"
  echo "Инсталлятор: MatricaRMZ-Setup-${LATEST_VERSION}.exe"
  echo "APK: ${APK_NAME:-не положен}"
} > "$REPORT" 2>/dev/null || true

if [ "$FAILED" -eq 0 ]; then
  log "ГОТОВО: v${LATEST_VERSION} выкатан, приёмка зелёная. Отчёт: $REPORT"
  exit 0
fi
log "ВЫКАТКА ЕСТЬ, ПРИЁМКА КРАСНАЯ — разбираться. Отчёт: $REPORT"
exit 4
