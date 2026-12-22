#!/usr/bin/env bash
# Приёмка auto-rollout.sh — авто-выкатки релиза по тегу.
#
# Скрипт выкатывает на БОЕВОЙ контур, поэтому проверяем ровно решения, которые
# он принимает ДО необратимых шагов: нечего выкатывать / новее есть / стоп по
# деструктивной миграции / стоп по тормозу. Сами шаги выкатки на фикстурах не
# гоняем — они проверяются на живом контуре (приёмка релиза).
#
#   bash scripts/prod-ops/auto-rollout.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$SCRIPT_DIR/auto-rollout.sh"
[[ -r "$SUT" ]] || { echo "FAIL: $SUT not found"; exit 1; }

ROOT="$(mktemp -d -t auto-rollout-test.XXXXXX)"
trap 'rm -rf "$ROOT"' EXIT
PASS=0
FAILED=0

ok() { PASS=$((PASS + 1)); echo "  ok: $1"; }
fail() { FAILED=$((FAILED + 1)); echo "  FAIL: $1"; }

# Фикстура: настоящий git-репозиторий с тегами и миграциями.
# Второй коммит (тот, что выкатывается) — либо аддитивная миграция, либо деструктивная.
make_repo() {
  local dir="$1" destructive="$2"
  mkdir -p "$dir/backend-api/drizzle"
  git -C "$dir" init -q
  git -C "$dir" config user.email "test@example.com"
  git -C "$dir" config user.name "test"
  printf 'CREATE TABLE "baseline" (id int);\n' > "$dir/backend-api/drizzle/0000_baseline.sql"
  git -C "$dir" add -A && git -C "$dir" commit -qm "v1"
  git -C "$dir" tag v1.0.0
  if [ "$destructive" = "destructive" ]; then
    printf 'DROP TABLE "old_table";\n' > "$dir/backend-api/drizzle/0001_drop.sql"
  else
    printf 'CREATE TABLE "another" (id int);\n' > "$dir/backend-api/drizzle/0001_add.sql"
  fi
  git -C "$dir" add -A && git -C "$dir" commit -qm "v2"
  git -C "$dir" tag v2.0.0
}

run_rollout() { # enabled repo latestTag currentVersion [updatesDir]
  MATRICA_AUTO_RELEASE_ENABLED="$1" \
  MATRICA_REPO_DIR="$2" \
  MATRICA_LATEST_TAG="$3" \
  MATRICA_CURRENT_VERSION="$4" \
  MATRICA_UPDATES_DIR="${5:-$ROOT/updates-empty}" \
  bash "$SUT" --dry-run 2>&1
}

# Каталог обновлений с ПОЛНЫМ набором артефактов релиза $1 (exe + blockmap +
# latest.yml): состояние «клиент уже на этой версии».
make_updates_dir() { # $1 = каталог, $2 = версия
  mkdir -p "$1"
  : > "$1/MatricaRMZ-Setup-$2.exe"
  : > "$1/MatricaRMZ-Setup-$2.exe.blockmap"
  : > "$1/latest.yml"
}

# 1. Тормоз: выкатка выключена — ничего не делаем.
out="$(run_rollout 0 /nonexistent v2.0.0 1.0.0)"
if [[ "$out" == *"ТОРМОЗ"* ]]; then
  ok "тормоз включён — выкатка не идёт"
else
  fail "тормоз не сработал: $out"
fi

# 2. Нет каталога репозитория — честная остановка.
out="$(run_rollout 1 /nonexistent v2.0.0 1.0.0)"
if [[ "$out" == *"РЕПОЗИТОРИЙ НЕ НАЙДЕН"* ]]; then
  ok "нет репозитория — сказано вслух"
else
  fail "нет репозитория — нет внятной причины: $out"
fi

# 3. Версии равны, артефакты клиента на месте — выкатывать нечего.
REPO="$(mktemp -d -t auto-rollout-repo.XXXXXX)"
make_repo "$REPO" additive
UPDATES_FULL="$ROOT/updates-full"; make_updates_dir "$UPDATES_FULL" "2.0.0"
out="$(run_rollout 1 "$REPO" v2.0.0 2.0.0 "$UPDATES_FULL")"
if [[ "$out" == *"нечего"* ]]; then
  ok "версия та же и артефакты на месте — выкатка не идёт"
else
  fail "версия та же и артефакты на месте, а скрипт пошёл дальше: $out"
fi

# 3a. Версии равны, но артефакты клиента НЕ на месте (живой случай v3.164.0,
#     грабля M276): первый прогон упал на шаге 4, бэкенд уже новой версии —
#     дальнейшие прогоны не должны говорить «нечего», иначе клиент молчит
#     до следующего релиза. Скрипт обязан докаты шаги 4–5.
out="$(run_rollout 1 "$REPO" v2.0.0 2.0.0 "$ROOT/updates-empty")"
if [[ "$out" == *"докатываю шаги 4"* ]]; then
  ok "версия та же, но артефактов нет — шаги 4–5 докатываются"
else
  fail "артефакты потеряны, а скрипт сказал «нечего» — клиент останется на прошлой сборке: $out"
fi
if [[ "$out" == *"fetch-client-artifacts.sh"* && "$out" == *"fetch-android-apk.sh"* ]]; then
  ok "в плане докаты — и артефакты клиента, и APK"
else
  fail "в плане докаты нет шагов 4–5: $out"
fi
if [[ "$out" != *"deploy-backend.sh"* ]]; then
  ok "бэкенд той же версии — перевыкладка не запускается"
else
  fail "бэкенд уже новой версии, а скрипт перевыкладывает его заново: $out"
fi

# 4. Новый тег — план выкатки печатается (dry-run).
out="$(run_rollout 1 "$REPO" v2.0.0 1.0.0)"
if [[ "$out" == *"Выкатка: 1.0.0 → 2.0.0"* ]]; then
  ok "новый тег — выкатка запланирована"
else
  fail "новый тег — выкатка не распознана: $out"
fi
if [[ "$out" == *"db:migrate"* && "$out" == *"deploy-backend.sh"* && "$out" == *"fetch-client-artifacts.sh"* ]]; then
  ok "план содержит те же шаги, что и ручная процедура"
else
  fail "план неполон: $out"
fi
if [[ "$out" == *"приёмка"* ]]; then
  ok "в плане есть приёмка"
else
  fail "в плане нет приёмки: $out"
fi

# 5. Старый тег (номер меньше установленного) — выкатывать нечего: катить
#    назад нельзя (это откат, решение владельца).
out="$(run_rollout 1 "$REPO" v1.0.0 2.0.0)"
if [[ "$out" == *"нечего"* ]]; then
  ok "тег старее установленного — выкатка не идёт"
else
  fail "старый тег пошёл в выкатку: $out"
fi

# 6. Деструктивная миграция — стоп (гейт #025), выкатка не идёт.
REPO2="$(mktemp -d -t auto-rollout-repo2.XXXXXX)"
make_repo "$REPO2" destructive
out="$(run_rollout 1 "$REPO2" v2.0.0 1.0.0)"
if [[ "$out" == *"ГЕЙТ #025"* ]]; then
  ok "деструктивная миграция — стоп с причиной"
else
  fail "деструктивная миграция прошла мимо стопа: $out"
fi

# 7. Тегов в клоне ещё нет (тег релиза приходит с push'а) — миграции всё равно должны быть
#    видны: без fetch тегов дифф молчит, db:migrate пропускается, а новый бэкенд падает
#    на «column does not exist» (живой случай: релиз v3.170.0, 22.12.2026).
SRC="$(mktemp -d -t auto-rollout-src.XXXXXX)"
make_repo "$SRC" additive
CLONE="$(mktemp -d -t auto-rollout-clone.XXXXXX)"
git clone -q --no-tags "$SRC" "$CLONE" 2>/dev/null
if git -C "$CLONE" tag --list | grep -q .; then
  fail "фикстура сломана: теги в клоне уже есть"
else
  out="$(run_rollout 1 "$CLONE" v2.0.0 1.0.0)"
  if [[ "$out" == *"db:migrate (аддитивные"* ]]; then
    ok "миграции видны и без локальных тегов — теги тянутся до диффа"
  else
    fail "миграции не видны без локальных тегов: $out"
  fi
fi

echo
echo "Итог: $PASS ок, $FAILED провалов."
[ "$FAILED" -eq 0 ]
