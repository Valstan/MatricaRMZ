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

run_rollout() { # enabled repo latestTag currentVersion
  MATRICA_AUTO_RELEASE_ENABLED="$1" \
  MATRICA_REPO_DIR="$2" \
  MATRICA_LATEST_TAG="$3" \
  MATRICA_CURRENT_VERSION="$4" \
  bash "$SUT" --dry-run 2>&1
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

# 3. Версии равны — выкатывать нечего.
REPO="$(mktemp -d -t auto-rollout-repo.XXXXXX)"
make_repo "$REPO" additive
out="$(run_rollout 1 "$REPO" v2.0.0 2.0.0)"
if [[ "$out" == *"нечего"* ]]; then
  ok "версия та же — выкатка не идёт"
else
  fail "версия та же, а скрипт пошёл дальше: $out"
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

# 5. Старый тег (номер меньше установленного) — выкатывать нечего.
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

echo
echo "Итог: $PASS ок, $FAILED провалов."
[ "$FAILED" -eq 0 ]
