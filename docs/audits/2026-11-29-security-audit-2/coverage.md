# Отчёт о покрытии

**Покрытие:** 64 из 65 путей · измерения: 7 из 8 покрыты полностью, 1 частично, 0 не покрыты.

| Измерение | Модель | Статус | Пути | Находок |
|---|---|---|---|---|
| unauth-external | a | covered | 12/12 | 11 |
| authz-doors | b | covered | 9/9 | 5 |
| insider-read-api | b | covered | 8/8 | 5 |
| insider-read-export | b | covered | 8/8 | 4 |
| rogue-client | c | covered | 12/12 | 7 |
| data-at-rest | d | partial | 9/11 | 7 |
| supply-chain | e | covered | 8/8 | 10 |
| infra | f | covered | 10/10 | 8 |

**dimensions_done:**
unauth-external, authz-doors, insider-read-api, insider-read-export, rogue-client, supply-chain, infra
**dimensions_failed:**
—
**dimensions_partial:**
data-at-rest

**Фаза опровержения:** подтверждено 6, опровергнуто 0, мёртвых вердиктов 1, не проверено скептиками 44 (порог: 2 из 2).

## Не смотрели и почему
- /etc/matricarmz/matricarmz.env (прод-конфиг) — Прод не трогать, ssh не разрешён (00-brief). Не смог подтвердить фактические значения MATRICA_CORS_ORIGINS, MATRICA_UPDATES_DIR, MATRICA_TORRENT_APPARATUS_ENABLED на проде — от этого зависят находки F-A01, F-A09 и вопрос CORS. (измерение unauth-external)
- Публичная достижимость порта 80 по IP VPS (nginx :80 открытым текстом) — Нет доступа к сети прод/хоста; проверка только по конфигу (F-A08) — фактическая достижимость IP:80 снаружи не подтверждена. (измерение unauth-external)
- electron-app: приём URL обновления и проверка подписи инсталлятора — Вне плана измерения (модель (e) supply-chain); от проверки зависит «вес» F-A07. (измерение unauth-external)
- web-admin/dist: рендеринг тела печатного документа (layoutJson/valuesJson) — Клиентский рендеринг вне моего измерения; влияет на оценку рискаstored-контента в F-A11 (не проверял, что тело экранируется). (измерение unauth-external)
- android-app, scripts/, остальные роутеры backend-api вне списка плана — Покрытие по плану: проверял перечень из промпта + роутеры, у которых в app.ts нет внешнего requireAuth (выявлено пересечением: единственный такой — clientSettings.ts). (измерение unauth-external)
- backend-api/src/routes/ledger.ts — прочитан только обработчик POST /ledger/tx/submit (строки 88-135) и его вызов applyLedgerTxs; поверхности pull (/state/changes, /state/query) не разбирал — они в измерениях insider-read и rogue-client (измерение authz-doors)
- backend-api/src/services/sync/applyPushBatch.ts — прочитан только блок AttributeDefs (строки 879-960) для проверки перезаписи существующего def-а; построчные проверки chat/notes/card_drafts (sync_policy_denied) и остальные обработчики не разбирал — измерение rogue-client (измерение authz-doors)
- backend-api/src/services/emptyCardsService.ts — прочитан только вызов из routes/maintenance.ts:18-28; сам deleteEmptyCards/softDeleteOperation не разбирал — дверь masterdata.edit удаляет карточки видов с чужими правами, но это не подтверждено, поэтому в findings не вынес (измерение authz-doors)
- backend-api/src/services/employeeMergeService.ts — дверь POST /admin/masterdata/employees/merge (adminMasterdata.ts:424-455) закрыта requireAdmin; внутренний mergeEmployeesByFullName не читал (измерение authz-doors)
- backend-api/src/scripts/** — 94 файла скриптов-импортёров; вне плана измерения, в docs/WRITE_DOORS.md:12 помечены как неразобранные (измерение authz-doors)
- electron-app/** — клиентская сторона вне измерения authz-doors (измерение rogue-client) (измерение authz-doors)
- прод/живая БД — ssh запрещён, доступа к прод-базе нет; поэтому не проверено, лежат ли в EAV живые хэши паролей и есть ли легаси-аккаунты роли 'user' — оба факта вынесены в текст находок как неопределённости (измерение authz-doors)
- backend-api/src/routes/warehouse.ts (write-обработчики ~1069-1390: documents plan/post/reverse/cancel, defects/conduct, scrap, repair-fund intake, forecast/assembly-bom) — Читал только карту маршрутов (все 60+ эндпойнтов через requirePermission) и 5 read-эндпойнтов (/stock, /documents, /movements, /analytics/engine-output, /contracts/:id/sections). Глубокий разбор ERP-write-логики вне фокуса измерения (чтение чужих данных) и не успел из-за бюджета сессии. (измерение insider-read-api)
- backend-api/src/services/fileAccessService.ts (computeFileAccess, строки ~200-310) — Подтвердил только точку входа: canAccessFile вызывается на всех id-маршрутах files.ts (meta/preview/url/get/patch/delete). Внутреннюю логику вычисления доступа (linkage-aware проверки) построчно не разбирал — June-аудит закрыл IDOR файлов (#601), переоткрывать не стал. (измерение insider-read-api)
- backend-api/src/routes/chat.ts (тела /send-link 364-455, /send-file 457-545, /mark-read 546-615) — Гейты всех трёх подтвердил по сигнатурам (requireAdminActor / canAccessFile), тела обработчиков не читал — сценарий чтения чужих данных в них не выявлен по маршрутам. (измерение insider-read-api)
- backend-api/src/routes/notes.ts (unshare 397, hide 443, reorder 492) — Прочитал /users, /list, /upsert, /delete, /share. Три оставшихся write-эндпойнта не читал; owner-check в них не подтверждён. (измерение insider-read-api)
- backend-api/src/services/sync/pullReadFilter.ts (полный прогон по всем таблицам) — Проверил только ветки AuditLog / ErpEmployeeChildren / AttributeValues (релевантны измерению). Полный перечень остальных sync-таблиц и их фильтров не разбирал. (измерение insider-read-api)
- backend-api/src/routes/ppe.ts — тела write-роутов (строки 102-823: /norms, /cards/*, /groups/*, /collectives/*, /import/*, /stock-import/*) — разобраны только карта маршрутов, все requirePermission-гейты и тела read-роутов; тела операций записи не читал — измерение про чтение/выгрузку, а гейты записи проверены по сигнатурам (измерение insider-read-export)
- electron-app/src/main/ipc/register/exports.ts — сборщики buildListWorkbook/buildListDocument и listExportService — проверен только слой IPC/пути сохранения и санитайзер имени; код формирования содержимого XLSX/DOCX относится к dimension rogue-client/data-at-rest (измерение insider-read-export)
- electron-app/src/main/services/localMiniMax/karmanPool.ts — не открывал: путь к «Карману» (токен в заголовке) вне поверхностей push/pull и IPC-моста; проверял токен через config.ts/agentProfile.ts, сам клиент пула не разбирал (измерение rogue-client)
- electron-app/src/main/services/localMiniMax/localMiniMaxEngine.ts — читал только по grep-контекстам (сборка конфига, вызов пула, фолбэк DeepSeek); пошаговый разбор цикла вопрос→ответ не делал (измерение rogue-client)
- electron-app/src/main/services/localMiniMax/agentTools/types.ts — не открывал: только типы аргументов инструмента, кода проверки в нём нет (измерение rogue-client)
- electron-app/src/preload/index.ts — прочитан не построчно (1557 строк), а адресно: механизм экспорта (contextBridge, только ipcRenderer — ни fs/spawn/exec), каналы files/sync/fileSearch/agentActions/e2eKeys; строки остальных разделов (reports/parts/ppe/notes) не просматривал (измерение rogue-client)
- backend-api/src/services/sync/ledgerSeqWatch.ts — прочитан полностью, но в вывод не вынес: потолок ожидания есть (60 с) и глобальный rate-limit покрывает эндпойнт; лимит числа одновременных ожидающих не проверял под нагрузкой (прод/стенд не трогал) (измерение rogue-client)
- android-app/dist/** — собранный vite-бандл (генерируемый артефакт): исходники android-app/src прочитаны, в бандле секретов by construction нет, побайтово не проверял (измерение data-at-rest)
- backend-api/src/routes/files.ts (блоки валидации zod-схем и декораторы ~60-140 строк) — для измерения data-at-rest нерелевантно: читал участки загрузки/выдачи/кэша/удаления/имени файла (22-100, 151-215, 220-340, 371-560, 600-660); построчно схемы не разбирал (измерение data-at-rest)
- прод-хост (ssh, /etc/matricarmz/matricarmz.env, /tmp бокса, каталог Яндекс.Диска) — прод-разведка владельцем не разрешена (00-brief.md:20) — все выводы о проде сделаны по коду и конфигам репозитория (измерение data-at-rest)
- electron-app/src/main/services/localMiniMax/{dbBridge,agentRunner,localMiniMaxEngine,config,agentProfile,karmanPool}.test.ts — тестовые файлы: проверял контракты, а не секреты в проде; находок по ним нет (измерение data-at-rest)
- scripts/signing/sign-matrica.tests.ps1 — тест-фикстура локального скрипта подписи, к release-конвейеру отношения не имеет; логика подписи проверена по ci-sign-artifacts.ps1 и README (измерение supply-chain)
- scripts/signing/matrixarmz-rootca.cer — публичная часть корня (не секрет); проверялась только её роль в контуре доверия по README/ADR-0003, содержимое сертификата не разбиралось (измерение supply-chain)
- stub-updater/go.mod — список Go-зависимостей модуля из 2 файлов без внешних импортов (go build/vet в CI проходят); транзитивные зависимости Go здесь не используются (измерение supply-chain)
- pnpm-lock.yaml (полное построчное чтение) — файл ~11k строк; проверен по фокусу измерения: секция overrides, резолюции всех 11 перекрытых пакетов, отсутствие git/tarball/http-зависимостей, наличие integrity-хэшей. Сплошное вычитывание всего графа зависимостей не проводилось (измерение supply-chain)
- electron-app/src/main/services/updateService.ts (полный файл ~3750 строк) — файл прочитан выборочно по символам (sha256/expectedSha/signature/verify/queuePendingUpdate/ensureInstallerReadyForInstall/github/yandex/torrent-ветки); не вычитывались участки UI-прогресса и сетевые хелперы без отношения к целостности (измерение supply-chain)
- deploy/ и scripts/prod-ops/ (кроме двух файлов выше) — вне плана измерения; выборочно открыты только fetch-client-artifacts.sh и deploy-backend.sh, потому что это приёмники артефактов CI (измерение supply-chain)
- prod: живое состояние бокса (ssh-доступ к сервису) — Прод-разведка владельцем не разрешена (бриф 00-brief.md:20 — измерение f работает по конфигам репозитория, без ssh). Не проверял: фактические слушающие сокеты (ss -tlnp), реальные значения User= в установленных юнитах, права/владелец /etc/matricarmz/matricarmz.env и /etc/matricarmz/backup.passphrase на месте, sudoers-правила для `sudo -n systemctl`, фактическое содержимое /etc/nginx/conf.d/matricarmz-backend.conf (`nginx -T`) и отличие от репозиторного шаблона, реальные значения MATRICA_CORS_ORIGINS и MATRICA_MINIMAX_WORKER_TOKEN в продовом env. Соответственно, выводы F-G02/F-G04/F-G05 — остаточные (fail-open дефолты в коде), а не подтверждённые на проде. (измерение infra)
- UFW / iptables / sshd_config.d / fail2ban jail (правила сетевого периметра) — В репозитории этих файлов нет сознательно — docs/SECURITY.md:63-65 прямо фиксирует, что правила UFW, drop-in sshd и jail fail2ban «на сервере, в репо их не дублируем». Проверять негде, кроме прода, а прод-разведка не разрешена. Соответственно, утверждение June-аудита «UFW default DROP» (docs/plans/security-hardening-2026-06.md:14) я переоткрывать не стал — принял как базу и не проверял. (измерение infra)
- electron-app/src/main/index.ts — построчное чтение всех 890 строк — Файл прочитан выборочно, по инфраструктурным поверхностям (дефолтный API-адрес, сетевой bootstrap, навигационные гарды, поиск слушателей/локальных серверов через grep). Слушающих сокетов и иных биндов в самом файле не найдено; построчный разбор всего main-процесса не делал (вне инфраструктурного фокуса). (измерение infra)
- scripts/prod-ops/backup-encrypted.sh — полный разбор логики шифрования/ротации — Открыт по фокусу «выгрузки»: гигиена временных файлов проверена и оказалась в порядке (mktemp -d → каталог 0700, дамп внутри, trap-cleanup, чистка «осиротевших» каталогов от SIGKILL). Сама логика GPG-шифрования и ротации копий на диске не разбиралась — это измерение «данные at rest», не моё. (измерение infra)

**Пути вне покрытия:**
- android-app
