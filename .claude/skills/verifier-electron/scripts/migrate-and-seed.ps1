# Applies Drizzle migrations to the local DB and populates dev fixtures.
# Run after setup-env + setup-db.
#
# -Stand <имя> — именованный стенд: своя БД (matricarmz_dev_<имя>), как у start-backend.ps1
# и start-electron.ps1. Без него скрипт работает по .env.dev (стенд main).
param(
    [string]$Stand = ''
)

. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '_common.ps1')

$repo = Get-RepoRoot
$envPath = Join-Path $repo 'backend-api\.env.dev'
if (-not (Test-Path $envPath)) {
    throw "$envPath missing - run setup-env.ps1 first"
}

# ⚠️ Import-DotEnv ПЕРЕЗАПИСЫВАЕТ переменные окружения, а .env.dev написан под стенд `main`
# (PGDATABASE=matricarmz_dev). Раньше скрипт молча накатывал миграции и сиды в ОБЩУЮ
# dev-БД — той, что использует чужой стенд на 3001 (2026-12-21, нитка «Карточка
# продукции»). Поэтому явный выбор БД здесь главнее всего остального: сначала решаем,
# в какую БД идём, и только потом импортируем окружение.
$explicitDb = ''
if ($Stand) {
    $explicitDb = Get-StandDb -Stand $Stand
} elseif ($env:PGDATABASE) {
    $explicitDb = $env:PGDATABASE
}

Import-DotEnv -Path $envPath
if ($explicitDb) {
    # Возвращаем явный выбор поверх импорта: import не должен решать, в какую БД идти.
    $env:PGDATABASE = $explicitDb
    Write-Output "[migrate] база по выбору стенда: $($env:PGDATABASE)"
}
Set-Location $repo

# ПОРЯДОК: миграции ПЕРВЫМИ. Прежде bootstrap стоял впереди — потому что
# миграция 0024 падала на чистой базе без заранее заведённых entity_types, и
# базу поднимали из дампа прода. Но сам bootstrap пишет в таблицы, которые
# создаёт миграция 0000, так что на ДЕЙСТВИТЕЛЬНО чистой базе он падал первым.
# С 2026-08-29 (PR #715) 0024 переживает пустую базу, и порядок стал прямым:
# миграции создают таблицы, bootstrap наполняет справочные типы.
Write-Output '[migrate] backend-api db:migrate'
& corepack pnpm --filter '@matricarmz/backend-api' db:migrate
if ($LASTEXITCODE -ne 0) { throw "db:migrate exit ${LASTEXITCODE}" }

Write-Output '[bootstrap] ensure entity_types + attribute_defs'
& corepack pnpm --filter '@matricarmz/backend-api' dev:bootstrap-types
if ($LASTEXITCODE -ne 0) { throw "dev:bootstrap-types exit ${LASTEXITCODE}" }

Write-Output '[seed] permissions'
& corepack pnpm --filter '@matricarmz/backend-api' perm:seed
if ($LASTEXITCODE -ne 0) { throw "perm:seed exit ${LASTEXITCODE}" }

Write-Output '[seed] dev fixtures (verify user + TEST-BRAND + TEST-PART + TEST-001)'
& corepack pnpm --filter '@matricarmz/backend-api' dev:seed-fixtures
if ($LASTEXITCODE -ne 0) { throw "dev:seed-fixtures exit ${LASTEXITCODE}" }

Write-Output ''
Write-Output '=== migrate+seed done ==='
Write-Output 'Next: start-backend.ps1 then start-electron.ps1'
