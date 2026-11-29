#!/usr/bin/env bash
# Рендерит и устанавливает systemd-юниты backend-api и воркера MiniMax
# из шаблонов в этой папке.
#
# Шаблоны matricarmz-backend-{primary,secondary}.service и
# matricarmz-minimax-worker.service содержат плейсхолдеры:
#   __MATRICA_USER__      — сервисный пользователь (по умолчанию: кто запускает скрипт)
#   __MATRICA_REPO_DIR__  — клон репозитория на сервере (по умолчанию: $HOME/MatricaRMZ)
# Имя пользователя и путь к клону в репозиторий не пишем (AGENTS.md §recon-поверхность),
# поэтому подстановка делается здесь, на сервере.
#
# Запускать на проде от сервисного пользователя из корня клона:
#   bash deploy/systemd/install-backend.sh
# Переопределить значения: MATRICA_USER=... MATRICA_REPO_DIR=... bash deploy/systemd/install-backend.sh
# Только показать результат рендера, ничего не трогая: DRY_RUN=1 bash deploy/systemd/install-backend.sh
#
# Скрипт НЕ рестартует сервисы — только install + daemon-reload; перед записью печатает diff
# с уже установленным юнитом. Рестарт — отдельным шагом релиза (AGENTS.md §Release process).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MATRICA_USER="${MATRICA_USER:-$(id -un)}"
MATRICA_REPO_DIR="${MATRICA_REPO_DIR:-$HOME/MatricaRMZ}"
DRY_RUN="${DRY_RUN:-0}"
UNITS=(matricarmz-backend-primary.service matricarmz-backend-secondary.service)
# Воркер MiniMax: отдельный сервис, отдельный рестарт — поднимать его можно
# позже бэкенда (к нему ещё нужен токен пула из комнаты КАРМАНА).
WORKER_UNITS=(matricarmz-minimax-worker.service)
# Пин адресов MiniMax: без него агент на боксе не доходит до MiniMax (резолверы VPS
# отдают недоступные адреса Akamai). Ставится тем же скриптом, включается таймером.
PIN_UNITS=(matricarmz-minimax-dns-pin.service matricarmz-minimax-dns-pin.timer)
# Скрипт пина ставим ROOT-ОВСКОЙ КОПИЕЙ: файл из клона принадлежит сервисному
# пользователю, а юнит работает от root — правка клона иначе исполнялась бы от root
# (эскалация сервис-юзера в root за час). (аудит 2026-11-29, F-G01)
PIN_SCRIPT_SRC="$SCRIPT_DIR/../../scripts/prod-ops/minimax-dns-pin.py"
PIN_SCRIPT_DST="/usr/local/lib/matricarmz/minimax-dns-pin.py"

render() {
  sed -e "s|__MATRICA_USER__|$MATRICA_USER|g" -e "s|__MATRICA_REPO_DIR__|$MATRICA_REPO_DIR|g" "$1"
}

echo "==> MATRICA_USER=$MATRICA_USER MATRICA_REPO_DIR=$MATRICA_REPO_DIR"
if [[ "$DRY_RUN" != 1 && ! -d "$MATRICA_REPO_DIR/backend-api" ]]; then
  echo "ERROR: $MATRICA_REPO_DIR/backend-api не найден — задайте MATRICA_REPO_DIR" >&2
  exit 1
fi

changed=0
for unit in "${UNITS[@]}" "${WORKER_UNITS[@]}" "${PIN_UNITS[@]}"; do
  src="$SCRIPT_DIR/$unit"
  dst="/etc/systemd/system/$unit"
  [[ -f "$src" ]] || { echo "ERROR: нет шаблона $src" >&2; exit 1; }

  tmp="$(mktemp)"
  render "$src" > "$tmp"
  if grep -q '__MATRICA_' "$tmp"; then
    echo "ERROR: в $unit остался неподставленный плейсхолдер" >&2
    rm -f "$tmp"
    exit 1
  fi

  if [[ "$DRY_RUN" == 1 ]]; then
    echo "----- $unit (рендер) -----"
    cat "$tmp"
    rm -f "$tmp"
    continue
  fi

  if [[ -f "$dst" ]] && diff -u "$dst" "$tmp"; then
    echo "==> $unit: без изменений"
    rm -f "$tmp"
    continue
  fi

  echo "==> Устанавливаю $dst (diff выше, если юнит уже стоял)"
  sudo install -m 0644 "$tmp" "$dst"
  rm -f "$tmp"
  changed=1
done

if [[ "$DRY_RUN" == 1 ]]; then
  exit 0
fi

# Скрипт пина — root-овской копией (см. PIN_SCRIPT_DST выше). Ставится ДО юнитов:
# юнит ссылается на этот путь, и без копии таймер стартует и упадёт.
if [[ ! -f "$PIN_SCRIPT_SRC" ]]; then
  echo "ERROR: нет $PIN_SCRIPT_SRC" >&2
  exit 1
fi
echo "==> Устанавливаю $PIN_SCRIPT_DST (root-овская копия скрипта пина)"
sudo install -d -m 0755 "$(dirname "$PIN_SCRIPT_DST")"
sudo install -m 0755 "$PIN_SCRIPT_SRC" "$PIN_SCRIPT_DST"

if [[ "$changed" == 1 ]]; then
  echo "==> systemctl daemon-reload"
  sudo systemctl daemon-reload
fi

echo
echo "Готово. Сервисы не перезапускались. Рестарт отдельным шагом:"
echo "  sudo systemctl restart ${UNITS[*]}"
echo "Воркер MiniMax — отдельный сервис, поднимается после выдачи токена пула:"
echo "  sudo systemctl enable --now ${WORKER_UNITS[*]}"
echo "Пин адресов MiniMax — таймер (без него агент на боксе не ходит в MiniMax):"
echo "  sudo systemctl enable --now ${PIN_UNITS[1]}"
