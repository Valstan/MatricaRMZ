#!/usr/bin/env bash
# Однократная установка авто-выкатки релиза на прод (D-273).
#
# Что ставит:
#   1. скрипт выкатки в /usr/local/bin/matricarmz-auto-rollout.sh;
#   2. библиотеку сравнения версий в /usr/local/lib/matricarmz/version.sh;
#   3. юниты .service/.timer в /etc/systemd/system/ (с подстановкой
#      сервисного пользователя и каталога репозитория);
#   4. включает таймер (раз в 10 минут).
#
# ОДНОКРАТНЫЙ ШАГ: до этой установки авто-выкатки нет — релиз выходит по команде
# владельца. После установки бокс сам замечает свежий тег и выкатывает его.
#
# Запуск на проде:
#   bash deploy/systemd/install-auto-release.sh
#
# Требует sudo (запись в /usr/local, /etc/systemd/system, systemctl).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

ROLLOUT_SRC="$REPO_ROOT/scripts/prod-ops/auto-rollout.sh"
VERSION_LIB_SRC="$REPO_ROOT/scripts/prod-ops/lib-version.sh"
SERVICE_SRC="$SCRIPT_DIR/matricarmz-auto-release.service"
TIMER_SRC="$SCRIPT_DIR/matricarmz-auto-release.timer"

BIN_DST="/usr/local/bin/matricarmz-auto-rollout.sh"
LIB_DIR="/usr/local/lib/matricarmz"
LIB_DST="$LIB_DIR/version.sh"
SERVICE_DST="/etc/systemd/system/matricarmz-auto-release.service"
TIMER_DST="/etc/systemd/system/matricarmz-auto-release.timer"

# Сервисный пользователь — **тот же, под кем работает бэкенд**: юнит с
# несуществующим пользователем падает с 217/USER, и таймер молча ничего не
# выкатывает (каждый прогон — ошибка в журнале, релиз не выходит никогда).
#
# ⚠️ Живой случай 02.12.2026: умолчание было `matricarmz`, а на боевом боксе
# сервисы ходят под `valstan` ⇒ таймер был включён, но каждый его прогон падал.
# Поэтому пользователь берётся из существующего юнита бэкенда, а если его нет —
# из текущего пользователя (он же владелец клона репозитория).
detect_service_user() {
  local u
  u="$(systemctl show -p User --value matricarmz-backend-primary.service 2>/dev/null \
        | head -n1 | tr -d '[:space:]')"
  if [ -n "$u" ]; then
    printf '%s' "$u"
    return 0
  fi
  printf '%s' "$(id -un)"
}

MATRICA_USER="${MATRICA_USER:-$(detect_service_user)}"
MATRICA_REPO_DIR="${MATRICA_REPO_DIR:-$HOME/MatricaRMZ}"

for f in "$ROLLOUT_SRC" "$VERSION_LIB_SRC" "$SERVICE_SRC" "$TIMER_SRC"; do
  if [[ ! -f "$f" ]]; then
    echo "ERROR: нет исходника $f" >&2
    exit 1
  fi
done

if [[ ! -d "$MATRICA_REPO_DIR/.git" ]]; then
  echo "ERROR: каталог репозитория не найден: $MATRICA_REPO_DIR" >&2
  echo "       задай MATRICA_REPO_DIR=/путь/к/клону и повтори." >&2
  exit 1
fi

# Юнит с несуществующим пользователем падает с 217/USER — и это видно только
# в журнале, через десять минут после установки. Поэтому проверяем здесь.
if ! id -u "$MATRICA_USER" >/dev/null 2>&1; then
  echo "ERROR: пользователя $MATRICA_USER на этом боксе нет." >&2
  echo "       юнит будет падать с 217/USER, а таймер — молча ничего не выкатывать." >&2
  echo "       задай MATRICA_USER=<существующий пользователь> и повтори." >&2
  exit 1
fi

echo "==> Ставлю скрипт выкатки в $BIN_DST"
sudo install -d -m 0755 "$LIB_DIR"
sudo install -m 0644 "$VERSION_LIB_SRC" "$LIB_DST"
sudo install -m 0755 "$ROLLOUT_SRC" "$BIN_DST"

echo "==> Ставлю юниты (пользователь: $MATRICA_USER, репозиторий: $MATRICA_REPO_DIR)"
sed -e "s#__MATRICA_USER__#${MATRICA_USER}#g" -e "s#__MATRICA_REPO_DIR__#${MATRICA_REPO_DIR}#g" \
  "$SERVICE_SRC" | sudo install -m 0644 /dev/stdin "$SERVICE_DST"
sudo install -m 0644 "$TIMER_SRC" "$TIMER_DST"

echo "==> systemctl daemon-reload"
sudo systemctl daemon-reload

echo "==> Включаю таймер (раз в 10 минут)"
sudo systemctl enable --now matricarmz-auto-release.timer

echo "==> Пробный запуск юнита (проверяем, что он стартует — иначе ошибка видна только в журнале)"
if sudo systemctl start matricarmz-auto-release.service >/dev/null 2>&1; then
  echo "   юнит отработал: таймер будет выкатывать свежий тег."
else
  echo "   ⚠ юнит не отработал — смотри журнал: sudo journalctl -u matricarmz-auto-release.service -n 20" >&2
fi

echo "==> Пробный прогон (ничего не выкатывает)"
MATRICA_REPO_DIR="$MATRICA_REPO_DIR" MATRICA_DRY_RUN=1 "$BIN_DST" --dry-run || true

echo
echo "==> Статус таймера:"
sudo systemctl status matricarmz-auto-release.timer --no-pager --lines=0 || true
echo
echo "==> Ближайшие срабатывания:"
sudo systemctl list-timers matricarmz-auto-release.timer --no-pager || true
echo
echo "Готово. Бокс сам выкатит свежий релизный тег."
echo "Тормоз: sudo systemctl edit matricarmz-auto-release.service → Environment=MATRICA_AUTO_RELEASE_ENABLED=0"
echo "Журнал: sudo journalctl -u matricarmz-auto-release.service"
