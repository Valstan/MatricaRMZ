#!/usr/bin/env bash
# Сравнение версий «Матрица РМЗ» — общий механизм для скриптов выкатки.
#
# Файл подключается (source), а не исполняется: `source "$(dirname "$0")/lib-version.sh"`.
#
# Почему общее: правило сравнения версий у проекта ОДНО (решение владельца
# 01.09: одна работа — один механизм, живёт тот, что в git). Прежде оно было
# продублировано в `cleanup-old-apks.sh`; копия разъехалась бы с оригиналом
# при первом же изменении правила.
#
# Правило — ТО ЖЕ, что у сервера (`compareAppVersion` в
# shared/src/domain/appVersion.ts): сначала эпоха (1.x/2.x → CalVer 2026.x →
# поколение 3.x), внутри эпохи — числа слева направо. Простое числовое
# сравнение врёт на границе схем: 3 < 2026, и «свежий» файл решился бы старым.
#
# Функции:
#   version_epoch <версия>   → 0 (допоколенная) | 1 (CalVer) | 2 (поколение 3.x+) | -1 (не разобрана)
#   version_cmp <a> <b>      → -1 / 0 / 1 (a против b); неразобранная строка → 0
#   version_of <имя-файла>   → версия из имени файла (первая тройка чисел) или пусто
#   version_max <a> <b>      → свежайшая из двух (пустая строка, если обе пустые)

version_epoch() {
  local major="${1%%.*}"
  case "$major" in
    ''|*[!0-9]*) echo -1; return ;;
  esac
  if [ "$major" -ge 2000 ]; then echo 1; elif [ "$major" -ge 3 ]; then echo 2; else echo 0; fi
}

version_cmp() {
  local a="$1" b="$2"
  local ea eb
  ea="$(version_epoch "$a")"
  eb="$(version_epoch "$b")"
  if [ "$ea" -lt 0 ] || [ "$eb" -lt 0 ]; then echo 0; return; fi
  if [ "$ea" -ne "$eb" ]; then
    if [ "$ea" -gt "$eb" ]; then echo 1; else echo -1; fi
    return
  fi
  local -a as bs
  IFS='.' read -r -a as <<<"$a"
  IFS='.' read -r -a bs <<<"$b"
  local n=${#as[@]}
  [ "${#bs[@]}" -gt "$n" ] && n=${#bs[@]}
  local i x y
  for (( i = 0; i < n; i++ )); do
    x="${as[i]:-0}"; y="${bs[i]:-0}"
    x="${x//[!0-9]/0}"; y="${y//[!0-9]/0}"
    if [ "$x" -ne "$y" ]; then
      if [ "$x" -gt "$y" ]; then echo 1; else echo -1; fi
      return
    fi
  done
  echo 0
}

version_of() {
  local name="$1"
  [[ "$name" =~ ([0-9]+\.[0-9]+\.[0-9]+) ]] && echo "${BASH_REMATCH[1]}" || echo ""
}

version_max() {
  local a="$1" b="$2"
  if [ -z "$a" ]; then echo "$b"; return; fi
  if [ -z "$b" ]; then echo "$a"; return; fi
  if [ "$(version_cmp "$a" "$b")" -ge 0 ]; then echo "$a"; else echo "$b"; fi
}
