// Проверка поставки «Валентинок» перед выкаткой: версия, которая уедет в релиз, должна
// совпадать с опубликованной у соседнего агента «Компик».
//
// Зачем: поставка «Валентинок» едет в клиенте под паролем (ADR-0004), и собирает её
// `beforePack` → `build-valentinki-zip.mjs`. Тот при недоступной сети едет с прошлой
// проверенной копии — и этого достаточно для локальной сборки, но **не для релиза**:
// релиз со старой сборкой «Валентинок» уехал бы молча, а владелец увидел бы на парке
// «режим „Автоматически“ не работает» без всякой причины.
//
// Правило простое: версия и sha256 в манифесте, который едет в сборку, должны совпадать с
// опубликованными. Расхождение — ненулевой код выхода (красная сборка честнее релиза со
// сломанным оформлением).
//
// Запуск: `node electron-app/scripts/check-valentinki-supply.mjs`
//   [--supply <путь к valentinki-supply.json>]  (по умолчанию — build/valentinki/)
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MANIFEST_URL = 'https://raw.githubusercontent.com/Valstan/kompik-releases/main/latest.json'
const here = path.dirname(fileURLToPath(import.meta.url))
const defaultSupply = path.resolve(here, '..', 'build', 'valentinki', 'valentinki-supply.json')

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : ''
}

const supplyPath = path.resolve(arg('--supply') || defaultSupply)

function fail(message) {
  console.error(`check-valentinki-supply: ${message}`)
  process.exit(1)
}

if (!existsSync(supplyPath)) {
  fail(`манифест поставки не найден: ${supplyPath}. Сборка без поставки — это сборка без оформления.`)
}

let local
try {
  local = JSON.parse(readFileSync(supplyPath, 'utf8'))
} catch (e) {
  fail(`не удалось прочитать манифест поставки ${supplyPath}: ${String(e)}`)
}
if (!local?.version || !local?.sha256) {
  fail(`в манифесте поставки (${supplyPath}) нет версии или sha256 — проверить свежесть нечем.`)
}

let remote
try {
  const res = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  remote = JSON.parse(await res.text())
} catch (e) {
  // Свежесть не проверить нельзя — молча пропустить нельзя: релиз уедет со старой сборкой.
  fail(`не удалось взять манифест релизов «Компик» (${String(e)}). Свежесть поставки не проверена — релиз не идёт.`)
}
if (!remote?.version || !remote?.sha256) {
  fail(`в опубликованном манифесте «Компик» нет версии или sha256: ${MANIFEST_URL}`)
}

if (local.version !== remote.version || local.sha256 !== remote.sha256) {
  fail(
    `поставка в сборке устарела: в сборке ${local.version} (sha256 ${local.sha256.slice(0, 12)}…), ` +
      `опубликовано ${remote.version} (sha256 ${remote.sha256.slice(0, 12)}…). ` +
      `Обнови поставку (собери клиент заново — сборщик возьмёт свежую) и повтори проверку.`,
  )
}

console.log(
  `check-valentinki-supply: поставка «Валентинок» ${local.version} — свежая, совпадает с опубликованной.`,
)
