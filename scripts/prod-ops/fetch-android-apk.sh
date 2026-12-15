#!/usr/bin/env bash
# Выкат APK планшетного клиента на боевой контур.
#
# Что делает:
#   1. берёт цифру (sha256) APK-ассета релиза `android-vX.Y.Z` из GitHub API;
#   2. скачивает ЭТОТ ассет в отдельную папку прогона (не в общий staging);
#   3. сверяет sha256 скачанного файла с цифрой ассета — ДО переноса;
#   4. переносит в каталог обновлений под именем `MatricaRMZ-X.Y.Z.apk`
#      атомарно: сначала копия во временное имя рядом с целью, потом rename.
#
# ПОЧЕМУ НЕ «ПЕРВЫЙ *.apk В STAGING» (живой случай 08.12.2026, выкатка v3.160.0):
#   общий staging копит старые APK, а выбор «первого по ls» в C-локали
#   (LC_CTYPE=POSIX на боевом боксе) берёт ЗАГЛАВНЫЙ файл раньше строчного. На
#   выкатке v3.160.0 под именем свежего релиза (3.160.0) уехал APK трёхнедельной
#   давности (21.11) — разошлись версия в приложении и фактический бинарь на
#   устройстве.
#
# ПОЧЕМУ СВЕРКА ОБЯЗАТЕЛЬНАЯ:
#   ассет без `digest` (или недоступный API) — это «сверять нечем», а НЕ
#   «совпало». Файл под именем свежего релиза не должен уйти непроверенным:
#   планшет тогда получит чужой бинарь. Здесь, в отличие от прежней версии
#   шага 5, проверка не «fail-open»: нет цифры → не переносим.
#
# Запуск:
#   bash scripts/prod-ops/fetch-android-apk.sh 3.165.0
#   bash scripts/prod-ops/fetch-android-apk.sh 3.165.0 --verify-only
#
# Переменные:
#   MATRICA_UPDATES_DIR          каталог обновлений (по умолчанию /opt/matricarmz/updates)
#   MATRICA_AUTO_RELEASE_STAGE   staging для скачивания (по умолчанию $HOME/upload)
#   GITHUB_REPO                  репозиторий (по умолчанию Valstan/MatricaRMZ)
#   GH                           команда gh (тестовая подмена)
#   CURL                         команда загрузки (тестовая подмена)
#   DIGESTS_FILE                 файл цифр релиза (тестовая подмена; формат sha256sum)
set -euo pipefail

VERSION=""
VERIFY_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --verify-only) VERIFY_ONLY=1 ;;
    -h|--help) sed -n '2,36p' "$0"; exit 0 ;;
    [0-9]*.[0-9]*.[0-9]*) VERSION="$arg" ;;
    *) echo "НЕПОНЯТЫЙ АРГУМЕНТ: $arg" >&2; exit 2 ;;
  esac
done
if [ -z "$VERSION" ]; then
  echo "Нужна версия релиза: bash $0 3.165.0" >&2
  exit 2
fi

GITHUB_REPO="${GITHUB_REPO:-Valstan/MatricaRMZ}"
UPDATES_DIR="${MATRICA_UPDATES_DIR:-/opt/matricarmz/updates}"
ANDROID_DIR="${MATRICA_ANDROID_DIR:-$UPDATES_DIR/android}"
STAGE="${MATRICA_AUTO_RELEASE_STAGE:-$HOME/upload}"
GH="${GH:-gh}"
CURL="${CURL:-curl}"
# Файл цифр релиза в формате sha256sum (`<hex>  <имя>`). Если задан — берём его,
# иначе тянем digest-ы ассетов из GitHub API.
DIGESTS_FILE="${DIGESTS_FILE:-}"

RELEASE_TAG="android-v${VERSION}"
APK_NAME="MatricaRMZ-${VERSION}.apk"

log() { printf '[%s] %s\n' "$(date +%FT%T%z)" "$*"; }

# ── Цифры APK-ассетов релиза ───────────────────────────────────────────
# По одному ассету на строку: `<sha256-hex>  <имя>`. Ассет без digest даёт
# пустую цифру — так его и видно (в отличие от «нет ассета»).
fetch_apk_digests() { # $1 = файл, куда писать
  local out="$1"
  local api="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${RELEASE_TAG}"
  if command -v "$GH" >/dev/null 2>&1 && "$GH" api "repos/${GITHUB_REPO}/releases/tags/${RELEASE_TAG}" >/dev/null 2>&1; then
    "$GH" api "repos/${GITHUB_REPO}/releases/tags/${RELEASE_TAG}" \
      --jq '.assets[] | select(.name | endswith(".apk")) | "\((.digest // "") | sub("^sha256:"; ""))  \(.name)"' \
      > "$out" && return 0
  fi
  # Публичный API без токена: лимит 60 запросов в час на IP — хватает.
  "$CURL" -sSL --retry 3 --max-time 60 -H 'Accept: application/vnd.github+json' "$api" \
    | python3 -c '
import json, sys
doc = json.load(sys.stdin)
for asset in doc.get("assets", []):
    name = asset.get("name") or ""
    if not name.lower().endswith(".apk"):
        continue
    digest = asset.get("digest") or ""
    if digest.startswith("sha256:"):
        digest = digest[len("sha256:"):]
    print(digest + "  " + name)
' > "$out" || return 1
  [ -s "$out" ]
}

digests_tmp=""
APK_STAGE=""
cleanup() {
  [ -n "$APK_STAGE" ] && rm -rf "$APK_STAGE"
  [ -n "$digests_tmp" ] && rm -f "$digests_tmp"
  return 0
}
trap cleanup EXIT

if [ -z "$DIGESTS_FILE" ]; then
  digests_tmp="$(mktemp -t apk-digests.XXXXXX)"
  if ! fetch_apk_digests "$digests_tmp"; then
    log "НЕ УДАЛОСЬ получить цифры ассета APK из GitHub API (релиз $RELEASE_TAG) — сверять нечем, стоп"
    exit 1
  fi
  DIGESTS_FILE="$digests_tmp"
fi

APK_COUNT="$(awk '$0 ~ /\.apk[ \t]*$/ { n++ } END { print n + 0 }' "$DIGESTS_FILE")"
if [ "${APK_COUNT:-0}" -eq 0 ]; then
  log "в релизе $RELEASE_TAG нет APK-ассета — стоп"
  exit 1
fi
if [ "$APK_COUNT" -gt 1 ]; then
  log "в релизе $RELEASE_TAG несколько APK-ассетов — выбрать нельзя: $(awk '$0 ~ /\.apk[ \t]*$/ { sub(/^[ \t]*[^ \t]+[ \t]+/, ""); printf "%s ", $0 }' "$DIGESTS_FILE")"
  exit 1
fi

# Пара «цифра, имя» из файла формата sha256sum. Имя может идти со звёздочкой
# (binary-режим sha256sum: `hex *name`) — снимаем её, иначе имя ассета
# пришлось бы сравнивать с лишним символом.
read_pair() { # $1 = имя ассета → печатает «цифра<TAB>имя»
  awk -v want="$1" '
    { h = $1; $1 = ""; sub(/^[ \t]+/, ""); sub(/^\*/, "", $0); if ($0 == want) { print h "\t" $0; exit } }
  ' "$DIGESTS_FILE"
}

APK_ASSET="$(awk '$0 ~ /\.apk[ \t]*$/ { sub(/^[ \t]*[^ \t]+[ \t]+/, ""); sub(/^\*/, ""); print; exit }' "$DIGESTS_FILE")"
WANT_SHA="$(read_pair "$APK_ASSET" | cut -f1)"

if [ -z "$WANT_SHA" ]; then
  log "у ассета $APK_ASSET в релизе $RELEASE_TAG нет цифры (digest) — сверять нечем, стоп"
  exit 1
fi

sha256_of() { sha256sum "$1" | awk '{ print $1 }'; }

# ── Проверка уже разложенного файла ────────────────────────────────────
if [ "$VERIFY_ONLY" -eq 1 ]; then
  placed="$ANDROID_DIR/$APK_NAME"
  if [ ! -f "$placed" ]; then
    log "НЕТ ФАЙЛА: $placed"
    exit 1
  fi
  got="$(sha256_of "$placed")"
  if [ "$got" != "$WANT_SHA" ]; then
    log "sha256 $placed не совпадает с цифрой ассета (ожидали $WANT_SHA, получили $got)"
    exit 1
  fi
  log "sha256 $placed совпал с цифрой ассета $APK_ASSET ($WANT_SHA)"
  exit 0
fi

# ── Скачивание и сверка ────────────────────────────────────────────────
mkdir -p "$STAGE" "$ANDROID_DIR"
APK_STAGE="$(mktemp -d "$STAGE/apk.XXXXXX")"
BASE="https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}"
src="$APK_STAGE/$APK_ASSET"

# Скачиваем РОВНО этот ассет (не «все *.apk»): в staging нет выбора «первого
# по ls» — выбирать не из чего.
"$CURL" -sSL --retry 5 --retry-delay 3 --max-time 1800 -o "$src" "$BASE/$APK_ASSET" || true
if [ ! -s "$src" ]; then
  log "APK не скачался ($BASE/$APK_ASSET) — шаг пропущен"
  exit 1
fi

GOT_SHA="$(sha256_of "$src")"
if [ "$GOT_SHA" != "$WANT_SHA" ]; then
  log "sha256 скачанного APK не совпадает с цифрой ассета (ожидали $WANT_SHA, получили $GOT_SHA) — НЕ КЛАДУ"
  exit 1
fi
log "sha256 скачанного APK совпал с цифрой ассета $APK_ASSET ($WANT_SHA)"

# ── Перенос ────────────────────────────────────────────────────────────
# Файл кладём СНАЧАЛА копией во временное имя РЯДОМ с целью, потом rename:
# rename внутри одного каталога атомарен, поэтому сервер (он перечитывает
# каталог обновлений) никогда не увидит наполовину залитый APK под именем
# свежего релиза. Имя временного файла не кончается на `.apk` — сервер его
# не подхватит.
part="$ANDROID_DIR/.${APK_NAME}.part"
cp "$src" "$part"
if [ "$(sha256_of "$part")" != "$WANT_SHA" ]; then
  rm -f "$part"
  log "копия в каталог обновлений не совпала с цифрой ассета — НЕ КЛАДУ"
  exit 1
fi
mv -f "$part" "$ANDROID_DIR/$APK_NAME"
# Свежий mtime: сервер кэширует метаданные APK по (путь, mtime, размер), и
# чистка по версии смотрит на имя файла, а не на время.
touch "$ANDROID_DIR/$APK_NAME"
log "APK на месте: $ANDROID_DIR/$APK_NAME"
