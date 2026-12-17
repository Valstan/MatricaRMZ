// Проверка поставки «Валентинок» перед выкаткой: версия, которая уедет в релиз, должна
// совпадать с опубликованной у соседнего агента «Компик», И опубликованная сборка должна
// знать режим «Автоматически (смена раз в минуту)».
//
// Зачем: поставка «Валентинок» едет в клиенте под паролем (ADR-0004), и собирает её
// `beforePack` → `build-valentinki-zip.mjs`. Тот при недоступной сети едет с прошлой
// проверенной копии — и этого достаточно для локальной сборки, но **не для релиза**:
// релиз со старой сборкой уехал бы молча, а владелец увидел бы на парке «режим
// „Автоматически“ не работает» без всякой причины.
//
// Проверок тут две, и обе обязательны:
//
//  1. **Свежесть.** Версия и sha256 в манифесте, который едет в сборку, должны совпадать с
//     опубликованными. Расхождение — ненулевой код выхода (красная сборка честнее релиза со
//     сломанным оформлением).
//  2. **Возможности.** Опубликованная сборка должна знать режим «Автоматически (смена раз в
//     минуту)»: его строка лежит в бинаре программы как UTF-16. Проверяем опубликованный
//     установщик — **номер версии угадывать не надо** (у «Компик» он не наш): в опубликованной
//     1.8.0 режима нет, и клиент, наложивший дефолт, получил бы «Волны» вместо «Автоматически».
//
// Запуск: node electron-app/scripts/check-valentinki-supply.mjs
//   [--supply <путь к valentinki-supply.json>]  (по умолчанию — build/valentinki/)
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url))
const defaultSupply = path.resolve(here, '..', 'build', 'valentinki', 'valentinki-supply.json')

/**
 * Общие сведения о релизах «Валентинок» — **один источник** с клиентом и сборщиком.
 *
 * Раньше адрес манифеста и строка режима «Автоматически» были написаны здесь отдельно от
 * клиента: проверка поставки искала в бинаре не тот текст, о котором говорил клиент.
 * Теперь все читают `valentinki-release-meta.json` рядом с этим скриптом.
 */
const releaseMeta = JSON.parse(readFileSync(path.join(here, 'valentinki-release-meta.json'), 'utf8'))
const MANIFEST_URL = releaseMeta.manifestUrl

/**
 * Строка режима «Автоматически (смена раз в минуту)» в бинаре программы.
 *
 * Почему строка, а не номер версии: версия «Компик» — его собственная, и любая проверка
 * «версия ≥ N» в нашем коде устареет молча. А возможность — это свойство файла: она либо
 * есть, либо нет, и проверить её можно на любой машине без знания чужих релизов.
 *
 * Сама строка — в общем файле `valentinki-release-meta.json`: клиент ищет в бинаре ту же
 * строку, что и эта проверка.
 */
const AUTO_NEON_MARKER = releaseMeta.autoNeonMarker

/**
 * Ключи настроек, на которых держится «случайный» фейерверк (заказ владельца 07.12.2026).
 *
 * Клиент управляет ими из настроек аккаунта и накладывает дефолтом при постановке:
 *  * `fwinterval` — как часто запускать салют (дефолт владельца — раз в полчаса);
 *  * `fwrandom`  — «рандомизировать всё»: палитра, форма вспышки, размер и яркость
 *                  меняются от салюта к салюту;
 *  * `fwsame`    — «повторять один и тот же салют» (дефолт — выключено).
 *
 * Если опубликованная сборка этих ключей не знает, то клиент напишет в файл программы
 * значения, которых она не читает, — и парк получит «фейерверки как есть», молча. Поэтому
 * проверка обязана быть в машине: релиз без них не идёт.
 */
const FIREWORK_KEY_MARKERS = ['fwinterval', 'fwrandom', 'fwsame']

/** Есть ли строка в бинаре (строки .NET лежат в UTF-16). */
function hasUtf16Marker(bytes, marker) {
  const needle = Buffer.from(marker, 'utf16le')
  outer: for (let i = 0; i <= bytes.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (bytes[i + j] !== needle[j]) continue outer
    }
    return true
  }
  return false
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : ''
}

const supplyPath = path.resolve(arg('--supply') || defaultSupply)

/**
 * Осознанный выпуск без режима «Автоматически» — флаг владельца.
 *
 * По умолчанию проверка **останавливает** релиз: парк без режима получил бы «Волны» и
 * выглядело бы как «не работает». Флаг снимает блокировку осознанно, с громким
 * предупреждением в логе сборки — молча такое пропускать нельзя.
 *
 * Два способа задать: флагом в командной строке или переменной окружения
 * `MATRICA_VALENTINKI_ALLOW_MISSING_AUTO_MODE=1` (так её передаёт CI-сборка с тега —
 * release workflow не умеет передавать аргументы в хук beforePack).
 */
const allowMissingAutoMode =
  process.argv.includes('--allow-missing-auto-mode') ||
  process.env.MATRICA_VALENTINKI_ALLOW_MISSING_AUTO_MODE === '1'

/**
 * Провал проверки: понятный текст и ненулевой код выхода.
 *
 * Выход делаем НЕ через `process.exit` — на Windows это роняет процесс с «Assertion failed»
 * (незакрытый сокет keep-alive), и в CI это читается как падение скрипта, а не как отказ
 * проверки. Поэтому: код выхода через `process.exitCode`, а сам процесс заканчивается сам.
 */
class CheckFailed extends Error {}

function fail(message) {
  console.error(`check-valentinki-supply: ${message}`)
  process.exitCode = 1
  throw new CheckFailed(message)
}

async function main() {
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

  // ── Возможности: знает ли опубликованная сборка режим «Автоматически» ─────────────
  // Установщик берём локальный (тот же файл, что лежит в поставке, — его sha256 уже
  // сверен с опубликованным). Если локальной копии нет — качаем опубликованную.
  const localSetup = path.join(path.dirname(supplyPath), 'Valentinki-Setup.exe')
  let setupBytes = null
  if (existsSync(localSetup)) {
    const buf = readFileSync(localSetup)
    const sha = createHash('sha256').update(buf).digest('hex')
    if (sha === remote.sha256) setupBytes = buf
  }
  if (!setupBytes) {
    try {
      const res = await fetch(remote.url, { signal: AbortSignal.timeout(180_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setupBytes = Buffer.from(await res.arrayBuffer())
    } catch (e) {
      fail(`не удалось взять опубликованный установщик «Компик» (${String(e)}). Возможности сборки не проверены — релиз не идёт.`)
    }
  }

  if (!setupBytes.includes(Buffer.from(AUTO_NEON_MARKER, 'utf16le'))) {
    if (allowMissingAutoMode) {
      // Осознанный выбор владельца: выпустить релиз без режима «Автоматически». Молчать об
      // этом нельзя — предупреждение печатается явно и попадает в лог сборки.
      console.warn(
        `check-valentinki-supply: ВНИМАНИЕ — опубликованная сборка «Валентинок» ${remote.version} не знает режима «Автоматически (смена раз в минуту)». ` +
          `Релиз выпускается с этим решением (--allow-missing-auto-mode): парк получит «Волны». Напишите об этом в теле PR.`,
      )
      return
    }
    fail(
      `опубликованная сборка «Валентинок» ${remote.version} не знает режима «Автоматически (смена раз в минуту)» — ` +
        `парк получит «Волны», и это будет выглядеть как «не работает». Попроси соседа опубликовать сборку с этим режимом ` +
        `и повтори проверку (либо выпускай сознательно: --allow-missing-auto-mode).`,
    )
  }

  // ── Возможности: ключи «случайного» фейерверка ───────────────────────────────
  // Клиент управляет фейерверками из настроек аккаунта и накладывает дефолтом при
  // постановке (раз в полчаса + «рандомизировать всё»). Если опубликованная сборка этих
  // ключей не знает, клиент напишет в файл программы значения, которых она не читает, —
  // и парк получит молчаливое «не как заказано».
  const missingFireworkKeys = FIREWORK_KEY_MARKERS.filter((key) => !hasUtf16Marker(setupBytes, key))
  if (missingFireworkKeys.length > 0) {
    fail(
      `опубликованная сборка «Валентинок» ${remote.version} не знает ключей настроек фейерверка ` +
        `(${missingFireworkKeys.join(', ')}) — «случайный» фейерверк раз в полчаса не получится. ` +
        `Попроси соседа опубликовать сборку с ними и повтори проверку.`,
    )
  }

  console.log(
    `check-valentinki-supply: поставка «Валентинок» ${local.version} — свежая, совпадает с опубликованной; ` +
      `режим «Автоматически (смена раз в минуту)» сборка знает; ключи случайного фейерверка (${FIREWORK_KEY_MARKERS.join(', ')}) — есть.`,
  )
}

try {
  await main()
} catch (e) {
  if (!(e instanceof CheckFailed)) throw e
}
