#!/usr/bin/env bash
# Юнит пина адресов MiniMax не должен исполнять файл из клона репозитория.
#
# Клон репозитория на боксе принадлежит сервисному пользователю, а таймер пинa работает
# от root. Пока ExecStart указывал на scripts/prod-ops/minimax-dns-pin.py ВНУТРИ клона,
# любой, кто получил выполнение кода от сервисного пользователя, правил файл в своём
# клоне — и ежечасный root-таймер исполнял подделанный скрипт от root. Это и есть
# эскалация сервис-юзера в root за час. (аудит 2026-11-29, F-G01)
#
#   bash scripts/prod-ops/dns-pin-unit.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
UNIT="$REPO_ROOT/deploy/systemd/matricarmz-minimax-dns-pin.service"
INSTALLER="$REPO_ROOT/deploy/systemd/install-backend.sh"
PIN_SRC="$REPO_ROOT/scripts/prod-ops/minimax-dns-pin.py"
PIN_DST="/usr/local/lib/matricarmz/minimax-dns-pin.py"

PASS=0
FAILED=0
ok() { PASS=$((PASS + 1)); echo "  ok: $1"; }
fail() { FAILED=$((FAILED + 1)); echo "  FAIL: $1"; }

[[ -r "$UNIT" ]] || { echo "FAIL: $UNIT not found"; exit 1; }
[[ -r "$INSTALLER" ]] || { echo "FAIL: $INSTALLER not found"; exit 1; }
[[ -r "$PIN_SRC" ]] || { echo "FAIL: $PIN_SRC not found"; exit 1; }

UNIT_TEXT="$(cat "$UNIT")"
INSTALLER_TEXT="$(cat "$INSTALLER")"

echo "юнит не ссылается на клон репозитория"
if grep -q '__MATRICA_REPO_DIR__' <<<"$UNIT_TEXT"; then
  fail "в юните остался плейсхолдер клона (__MATRICA_REPO_DIR__)"
else
  ok "в юните нет плейсхолдера клона"
fi
if grep -q 'WorkingDirectory=.*MatricaRMZ\|WorkingDirectory=__MATRICA' <<<"$UNIT_TEXT"; then
  fail "юнит работает в каталоге клона (WorkingDirectory)"
else
  ok "WorkingDirectory не указывает на клон"
fi
if grep -q "$PIN_DST" <<<"$UNIT_TEXT"; then
  ok "ExecStart ведёт на root-овскую копию ($PIN_DST)"
else
  fail "ExecStart не ведёт на $PIN_DST"
fi

echo "песочница юнита"
for directive in 'NoNewPrivileges=true' 'ProtectSystem=' 'ProtectHome=true' 'PrivateTmp=true'; do
  if grep -q "$directive" <<<"$UNIT_TEXT"; then
    ok "есть $directive"
  else
    fail "нет $directive"
  fi
done

echo "установщик ставит скрипт root-овской копией"
if grep -q "$PIN_DST" <<<"$INSTALLER_TEXT"; then
  ok "установщик знает путь $PIN_DST"
else
  fail "установщик не знает путь $PIN_DST"
fi
if grep -qE 'install -m 0755 "\$PIN_SCRIPT_SRC" "\$PIN_SCRIPT_DST"' <<<"$INSTALLER_TEXT"; then
  ok "скрипт ставится с правами 0755 (root-овская копия)"
else
  fail "скрипт не ставится как root-овская копия 0755"
fi

echo "рендер юнита не оставляет плейсхолдеров"
render="$(DRY_RUN=1 bash "$INSTALLER" 2>/dev/null)"
if grep -q '__MATRICA_' <<<"$render"; then
  fail "после рендера остался неподставленный плейсхолдер"
else
  ok "рендер чистый"
fi
if grep -q "$PIN_DST" <<<"$render"; then
  ok "рендер содержит путь root-овской копии"
else
  fail "рендер не содержит путь root-овской копии"
fi

echo
echo "ИТОГО: ok=$PASS fail=$FAILED"
[[ "$FAILED" == 0 ]] || exit 1
