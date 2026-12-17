// Собирает поставку праздничного оформления «Валентинки» — запароленный архив с
// установщиком — и кладёт его в ресурсы клиента (extraResources).
//
// Зачем архив под паролем: установщик «Компик» неподписанный, и Касперский забирает
// неподписанный .exe в момент появления на диске, ещё до того, как для него заведено
// исключение (GOTCHAS M94). Ровно тем же приёмом едет помощник по Касперскому
// (scripts/build-kaspersky-zip.mjs) — способ доставки на клиент один.
//
// Откуда берётся установщик: публичный репозиторий релизов агента «Компик». Манифест
// latest.json лежит в том же репозитории и содержит sha256 — сборка проверяет файл по
// этому хэшу и отказывается ехать с непроверенным.
//
// Почему это в beforePack, а не отдельным шагом CI: архив должен быть в resources при
// ЛЮБОЙ сборке (локальный `pnpm dist` и установщик в CI) — иначе клиент уедет в парк без
// оформления. Хук beforePack стоит до копирования extraResources, поэтому хватает одной
// точки на все пути сборки.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync, mkdirSync, copyFileSync, rmSync, existsSync, statSync, readFileSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sevenBin from '7zip-bin'

const PASSWORD = '111'
const INNER_DIR = 'valentinki' // верхний каталог внутри zip → аккуратная распаковка
const SETUP_FILE = 'Valentinki-Setup.exe'
/** Манифест, который едет и в архив, и рядом с ним в resources: клиенту нужна версия. */
const MANIFEST_FILE = 'valentinki-supply.json'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const outDir = path.resolve(here, '..', 'build', 'valentinki')
const outZip = path.join(outDir, 'valentinki.zip')
const outManifest = path.join(outDir, MANIFEST_FILE)
const cachedSetup = path.join(outDir, SETUP_FILE)

/**
 * Адрес манифеста релизов «Валентинок» — **один источник** с клиентом и проверкой поставки.
 *
 * Раньше он был написан в трёх местах; правка одного из них тихо расходила сборку с клиентом.
 * Теперь все трое читают `valentinki-release-meta.json` рядом с этим скриптом.
 */
const MANIFEST_URL = JSON.parse(readFileSync(path.join(here, 'valentinki-release-meta.json'), 'utf8')).manifestUrl

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`)
  return await res.text()
}

async function fetchToFile(url, dest) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(dest, buf)
  return buf.length
}

/** Манифест релизов «Компик»: версия, ссылка и sha256 установщика. */
async function remoteManifest() {
  const raw = await fetchText(MANIFEST_URL)
  const m = JSON.parse(raw)
  for (const key of ['version', 'file', 'url', 'sha256']) {
    if (!m?.[key]) throw new Error(`в манифесте ${MANIFEST_URL} нет поля ${key}`)
  }
  return m
}

/** Манифест, который уже лежит в сборке (кэш прошлой сборки). */
function cachedManifest() {
  if (!existsSync(outManifest)) return null
  try {
    return JSON.parse(readFileSync(outManifest, 'utf8'))
  } catch {
    return null
  }
}

mkdirSync(outDir, { recursive: true })

let manifest = null
let source = 'сети'
try {
  manifest = await remoteManifest()
} catch (e) {
  // Сеть недоступна — берём прошлую сборку, если она есть: ломать сборку клиента из-за
  // релизов соседнего агента нельзя. Свежего установщика в парк уедет только проверенный.
  const cached = cachedManifest()
  if (!cached || !existsSync(cachedSetup)) {
    throw new Error(`build-valentinki-zip: не удалось взять манифест релизов «Компик»: ${String(e)}`)
  }
  console.warn(`build-valentinki-zip: сеть недоступна (${String(e)}) — еду прошлой сборкой ${cached.version}`)
  manifest = cached
  source = 'кэша'
}

// Установщик берём из сети только когда он действительно другой: повторная сборка не
// должна ни качать, ни трогать файл заново.
const cachedSha = existsSync(cachedSetup) ? sha256(cachedSetup) : ''
let setupReady = cachedSha !== '' && cachedSha === manifest.sha256
if (!setupReady) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'valentinki-setup-'))
  try {
    const size = await fetchToFile(manifest.url, path.join(tmp, SETUP_FILE))
    if (manifest.size && size !== Number(manifest.size)) {
      throw new Error(`размер ${size} б, а в манифесте ${manifest.size} б`)
    }
    const got = sha256(path.join(tmp, SETUP_FILE))
    if (got !== manifest.sha256) {
      throw new Error(`sha256 ${got}, а в манифесте ${manifest.sha256}`)
    }
    copyFileSync(path.join(tmp, SETUP_FILE), cachedSetup)
    setupReady = true
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// Манифест для клиента: версия и ожидаемый хэш. Установщик едет под паролем, манифест —
// обычный JSON: в нём нет ничего, что стоило бы прятать от антивируса.
const supplyManifest = {
  version: manifest.version,
  file: SETUP_FILE,
  sha256: manifest.sha256,
  size: manifest.size ?? statSync(cachedSetup).size,
  source: manifest.url,
}
writeFileSync(outManifest, JSON.stringify(supplyManifest, null, 2), 'utf8')

// 7za дописывает в существующий архив — чистим выход, чтобы пересборка не тащила старые записи.
if (existsSync(outZip)) rmSync(outZip)

const stage = mkdtempSync(path.join(tmpdir(), 'valentinki-zip-'))
try {
  const inner = path.join(stage, INNER_DIR)
  mkdirSync(inner)
  copyFileSync(cachedSetup, path.join(inner, SETUP_FILE))
  copyFileSync(outManifest, path.join(inner, MANIFEST_FILE))

  // cwd = stage, чтобы архив хранил пути как "valentinki/<file>".
  execFileSync(
    sevenBin.path7za,
    ['a', '-tzip', '-mem=ZipCrypto', `-p${PASSWORD}`, '-bso0', '-bsp0', outZip, INNER_DIR],
    { cwd: stage, stdio: ['ignore', 'inherit', 'inherit'] },
  )
} finally {
  rmSync(stage, { recursive: true, force: true })
}

const size = statSync(outZip).size
if (size <= 0) throw new Error(`build-valentinki-zip: получился пустой архив ${outZip}`)
console.log(
  `build-valentinki-zip: ${outZip} (${size} б, ZipCrypto, «Валентинки» ${supplyManifest.version} из ${source})`,
)
