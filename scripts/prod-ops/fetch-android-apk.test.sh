#!/usr/bin/env bash
# Приёмка fetch-android-apk.sh — выкат APK планшетного клиента.
#
# Что тут ловится (живой случай 08.12.2026, выкатка v3.160.0):
#   прежний шаг 5 брал «первый *.apk» в общей папке staging. Папка копит старые
#   APK, а в C-локали (LC_CTYPE=POSIX на боевом боксе) ЗАГЛАВНЫЙ файл идёт
#   раньше строчного — и под именем свежего релиза (3.160.0) уехал APK
#   трёхнедельной давности (21.11). Разошлись версия в приложении и фактический
#   бинарь на устройстве.
#
# Проверяем ровно те решения, которые принимает скрипт:
#   - файл берётся ИЗ ПАПКИ ПРОГОНА, а не «первый по алфавиту»;
#   - перенос разрешён ТОЛЬКО после совпадения sha256 с цифрой ассета;
#   - нет цифры (digest недоступен) — НЕ переносим (проверка не fail-open);
#   - несовпадение sha256 — НЕ переносим;
#   - перенос атомарный (сначала копия во временное имя, потом rename).
#
#   bash scripts/prod-ops/fetch-android-apk.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$SCRIPT_DIR/fetch-android-apk.sh"
[[ -r "$SUT" ]] || { echo "FAIL: $SUT not found"; exit 1; }

ROOT="$(mktemp -d -t fetch-android-apk-test.XXXXXX)"
trap 'rm -rf "$ROOT"' EXIT
PASS=0
FAILED=0

ok() { PASS=$((PASS + 1)); echo "  ok: $1"; }
fail() { FAILED=$((FAILED + 1)); echo "  FAIL: $1"; }

VERSION="9.9.9"
APK_NAME="MatricaRMZ-${VERSION}.apk"
ASSET_NAME="app-release.apk"

# Фикстура релиза: «свежий» APK нужного содержимого + его sha256.
make_fixture() {
  local dir="$1" size="${2:-4096}"
  mkdir -p "$dir"
  head -c "$size" /dev/zero | tr '\0' 'N' > "$dir/$ASSET_NAME"
  ( cd "$dir" && sha256sum "$ASSET_NAME" > digests.txt )
}

# Подмена curl: по URL кладёт нужную фикстуру (сеть в тесте не нужна).
# URL разбирается по последнему сегменту пути — имёнем ассета.
make_fake_curl() {
  local path="$1" fixdir="$2"
  cat > "$path" <<CURL
#!/usr/bin/env bash
dest=""
url=""
while [ \$# -gt 0 ]; do
  case "\$1" in
    -o) dest="\$2"; shift 2 ;;
    -*) shift ;;
    *) url="\$1"; shift ;;
  esac
done
name="\${url##*/}"
src="$fixdir/\$name"
[ -f "\$src" ] || { echo "fake-curl: unknown asset \$name" >&2; exit 22; }
cp "\$src" "\$dest"
CURL
  chmod +x "$path"
}

# Прогон скрипта на фикстуре. $1 = фикстура, $2 = staging, $3 = куда кладём,
# $4 = файл цифр (пусто — берём из фикстуры).
run_sut() {
  local fixdir="$1" stage="$2" dest="$3" digests="${4:-}"; shift 4 2>/dev/null || shift $#
  local fake_curl="$fixdir/fake-curl.sh"
  make_fake_curl "$fake_curl" "$fixdir"
  MATRICA_UPDATES_DIR="$dest" \
    MATRICA_ANDROID_DIR="$dest/android" \
    MATRICA_AUTO_RELEASE_STAGE="$stage" \
    DIGESTS_FILE="${digests:-$fixdir/digests.txt}" \
    CURL="$fake_curl" \
    bash "$SUT" "$VERSION" "$@" 2>&1
}

placed() { ls -1 "$1" 2>/dev/null | sort | tr '\n' ' '; }

# 1. Согласованный APK — выкат проходит, файл на месте под именем релиза.
FIX="$ROOT/f1"; make_fixture "$FIX"; STAGE="$ROOT/s1-stage"; DEST="$ROOT/d1-dest"
mkdir -p "$DEST/android"
out="$(run_sut "$FIX" "$STAGE" "$DEST")"; code=$?
if [ "$code" -eq 0 ]; then ok "согласованный APK — выкат прошёл"; else fail "согласованный APK — отказ: $out"; fi
if [ -f "$DEST/android/$APK_NAME" ]; then ok "APK лежит под именем релиза ($APK_NAME)"; else fail "APK не на месте: $(placed "$DEST/android")"; fi
if cmp -s "$FIX/$ASSET_NAME" "$DEST/android/$APK_NAME"; then ok "содержимое — тот самый файл, что скачан"; else fail "содержимое не то"; fi

# 2. ГЛАВНЫЙ СЦЕНАРИЙ: в staging лежат ДВА файла — свежий и старый (от 21.11).
#    Старый лежит в общей папке, как и было на боевом боксе. Выкат обязан
#    положить СВЕЖИЙ (тот, что скачан этим прогоном), а не «первый по алфавиту».
FIX="$ROOT/f2"; make_fixture "$FIX"; STAGE="$ROOT/s2-stage"; DEST="$ROOT/d2-dest"
mkdir -p "$DEST/android" "$STAGE"
# Старый APK: заглавная буква в имени — в C-локали он идёт РАНЬШЕ строчного,
# то есть ровно тот файл, который прежний скрипт выбирал первым.
printf 'STALE' > "$STAGE/MatricaRMZ-3.160.0.apk"
printf 'STALE2' > "$STAGE/Aaa-old.apk"
out="$(run_sut "$FIX" "$STAGE" "$DEST")"; code=$?
if [ "$code" -eq 0 ]; then ok "два файла в staging — выкат прошёл"; else fail "два файла в staging — отказ: $out"; fi
if cmp -s "$FIX/$ASSET_NAME" "$DEST/android/$APK_NAME" 2>/dev/null; then
  ok "положен СВЕЖИЙ APK (скачанный этим прогоном), а не старый из staging"
else
  fail "положен не тот файл — это и есть исходный дефект"
fi
if grep -q "sha256 скачанного APK совпал" <<<"$out"; then ok "в логе — сверка sha256 до переноса"; else fail "в логе нет отметки о сверке: $out"; fi

# 3. Цифра ассета не совпадает с файлом (обрезка/подмена) — НЕ переносим.
FIX="$ROOT/f3"; make_fixture "$FIX"; STAGE="$ROOT/s3-stage"; DEST="$ROOT/d3-dest"
mkdir -p "$DEST/android"
printf 'WRONG' >> "$FIX/$ASSET_NAME"
out="$(run_sut "$FIX" "$STAGE" "$DEST")"; code=$?
if [ "$code" -ne 0 ]; then ok "несовпадение sha256 — отказ"; else fail "несовпадение sha256 прошло: $out"; fi
if [ -z "$(placed "$DEST/android")" ]; then ok "при отказе в каталог обновлений ничего не попало"; else fail "при отказе в каталоге: $(placed "$DEST/android")"; fi

# 4. Цифры ассета НЕТ (digest недоступен) — сверять нечем ⇒ НЕ переносим.
#    Это проверка на fail-OPEN: прежний код при пустом digest'е всё равно
#    переносил файл (и врал в логе, что sha256 сошёлся).
FIX="$ROOT/f4"; make_fixture "$FIX"; STAGE="$ROOT/s4-stage"; DEST="$ROOT/d4-dest"
mkdir -p "$DEST/android" "$FIX"
printf '  %s\n' "$ASSET_NAME" > "$FIX/digests-empty.txt"
out="$(run_sut "$FIX" "$STAGE" "$DEST" "$FIX/digests-empty.txt")"; code=$?
if [ "$code" -ne 0 ]; then ok "нет цифры ассета — отказ (сверка не fail-open)"; else fail "без цифры ассета файл всё равно положили: $out"; fi
if [ -z "$(placed "$DEST/android")" ]; then ok "без цифры ассета в каталог обновлений ничего не попало"; else fail "без цифры ассета в каталоге: $(placed "$DEST/android")"; fi

# 5. Перенос атомарен: временного файла рядом с целью не остаётся.
FIX="$ROOT/f5"; make_fixture "$FIX"; STAGE="$ROOT/s5-stage"; DEST="$ROOT/d5-dest"
mkdir -p "$DEST/android"
out="$(run_sut "$FIX" "$STAGE" "$DEST")"; code=$?
if [ -z "$(ls -1A "$DEST/android" | grep -v "^${APK_NAME}$" || true)" ]; then
  ok "в каталоге обновлений только целевой APK — временных файлов не осталось"
else
  fail "в каталоге обновлений мусор: $(ls -1A "$DEST/android")"
fi

# 6. --verify-only: разложенный файл со сходящейся цифрой — ок; с чужой — отказ.
FIX="$ROOT/f6"; make_fixture "$FIX"; STAGE="$ROOT/s6-stage"; DEST="$ROOT/d6-dest"
mkdir -p "$DEST/android"
cp "$FIX/$ASSET_NAME" "$DEST/android/$APK_NAME"
out="$(run_sut "$FIX" "$STAGE" "$DEST" "" --verify-only)"; code=$?
if [ "$code" -eq 0 ]; then ok "--verify-only: сходящийся файл принят"; else fail "--verify-only: сходящийся файл отвергнут: $out"; fi
printf 'TAMPERED' > "$DEST/android/$APK_NAME"
out="$(run_sut "$FIX" "$STAGE" "$DEST" "" --verify-only)"; code=$?
if [ "$code" -ne 0 ]; then ok "--verify-only: подменённый файл отвергнут"; else fail "--verify-only: подменённый файл принят: $out"; fi

echo
echo "Итог: $PASS ок, $FAILED провалов."
[ "$FAILED" -eq 0 ]
