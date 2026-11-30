# ⏳ Артефакты 3.151.0 на сервер обновлений — шаг владельца 🗓 since:2026-11-30

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «⏳ Ждёт внешнего окна / события»

**Источник:** промт КАРМАНА #266 (30.11.2026) — «Панель отбора в договорах: команды фильтров в одну строку». Правка только в интерфейсе клиента: `electron-app/src/renderer/src/ui/components/FacetFilter.tsx` (ряд панели фильтров). Бэкенд и база не менялись, миграций в релизе нет.

## Что уже сделано (проверено, read-only)

- **Код слит:** PR **#2196** (`9833d94b` в `main`) — ряд команд панели один, перенос на вторую строку только по нехватке ширины окна.
- **Релиз опубликован:** теги `v3.151.0` + `android-v3.151.0` → `9833d94b`; на GitHub — `MatricaRMZ-Setup-3.151.0.exe` (144.6 МБ) + `.exe.blockmap` + `latest.yml`, Android `app-release.apk` (48.8 МБ).
- **Бэкенд на проде — 3.151.0** (выкатывал владелец): `https://127.0.0.1/health` → `{"ok":true,"version":"3.151.0"}`, откат-копия `.deploy-backup/20261130-100326`.

## Что осталось: раздача клиента парку

**Факт на момент закрытия нитки (проверено read-only с бокса):** сервер обновлений отдаёт **3.149.0** — `latest.json` → `"version": "3.149.0"`, в `/opt/matricarmz/updates` лежит `MatricaRMZ-Setup-3.149.0.exe` + его `.blockmap` + `latest.yml`, в `android/` — `MatricaRMZ-3.149.0.apk`. То есть 3.151.0 опубликован на GitHub, но **на бокс артефакты не залиты**, и парк (включая планшеты) остаётся на 3.149.0. Шаг владельца — тот же, что на каждом релизе.

### 1. Инсталлятор + манифест + блокмап (на боксе)

```bash
ssh matricarmz
cd ~/MatricaRMZ
TAG=v3.151.0 bash scripts/prod-ops/fetch-client-artifacts.sh
```

Скрипт сам качает с CDN GitHub **в staging `/home/valstan/upload`** (чистка туда не смотрит), сверяет тройку по двум независимым источникам (манифест `latest.yml` + цифры релиза в GitHub API), переносит `mv` в пределах одной ФС и освежает mtime. **Тег обязателен** — без `TAG=` скрипт качает прошлый релиз. Порядок файлов на месте — `.exe` → его `.blockmap` → `latest.yml` (иначе чистка каталога съест файл, залитый под промежуточным именем — грабли M194/M196).

### 2. APK планшетного парка (номер выпуска в имени обязателен — сервер читает версию из имени файла)

```bash
cd ~/MatricaRMZ
gh release download android-v3.151.0 --pattern "*.apk" -D ~/upload --clobber
mv ~/upload/app-release.apk /opt/matricarmz/updates/android/MatricaRMZ-3.151.0.apk
bash scripts/prod-ops/cleanup-old-apks.sh     # оставить один свежайший — авто, без вопроса владельцу
```

Если на боксе `gh` без авторизации — `curl -sSL --retry 5 -o /home/valstan/upload/app-release.apk https://github.com/Valstan/MatricaRMZ/releases/download/android-v3.151.0/app-release.apk` (с бокса CDN отдаёт нормально, проверено). Рестарт и `latest.yml` для Android не нужны.

### 3. Приёмка

```bash
curl -fsSk https://127.0.0.1/updates/status            # latest.version = 3.151.0, lastError: null
ls -lt /opt/matricarmz/updates/                        # первым MatricaRMZ-Setup-3.151.0.exe + .blockmap + latest.yml
ls -l  /opt/matricarmz/updates/android/                # MatricaRMZ-3.151.0.apk
curl -fsSk "https://127.0.0.1/dispatcher/update-plan?platform=android&current=3.149.0"   # план ведёт на 3.151.0
```

Между переносом `.exe` и приёмкой подожди пересева манифеста (сервер сканирует каталог раз в 60 с) — `latest.json` должен сойтись с `.exe` по размеру, иначе клиент увидит «нет обновления» (M40).

**Место на боксе:** 80 % занято, свободно 1.9 ГБ — на 144 МБ инсталлятора и 48 МБ APK хватает с запасом.

## ⚠️ Алармы после выката бэкенда

Перезапуск бэкенда обнулил **окно анти-флуда тревог «очередь застряла»** (карта живёт в памяти инстанса, 30 минут на машину, у каждого инстанса nginx своя) ⇒ первые ~30 минут после выката возможен повтор тревоги по тем же машинам. Общее состояние анти-флуда между инстансами — отдельная задача: [«Аларм „очередь застряла“ шумит»](alyarm-zastryavshej-ocheredi-flood-mezhdu-instansami.md) (пункт не закрыт).

**Не сделано:** артефакты 3.151.0 на прод не залиты, приёмка раздачи парку не проводилась — это шаг владельца (прод не трогаем).
