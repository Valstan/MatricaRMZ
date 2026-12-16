// electron-builder beforePack hook. Runs before the app is packed, which is before
// extraResources are copied — so anything generated here into build/ is picked up by
// the extraResources declared in package.json.
//
// It builds the password-protected Kaspersky-helper archive (see
// scripts/build-kaspersky-zip.mjs for the why). Unlike the watchdog — built by a
// dedicated CI step because it needs the Go toolchain — the archive needs only Node
// and the 7zip-bin dev-dependency, present in every build path, so a single hook here
// covers local `pnpm dist` and the CI installer job without a separate step to forget.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

/**
 * Релизная сборка — та, что уедет на парк.
 *
 * В CI это сборка с тега (`GITHUB_REF` → `refs/tags/…`); локально — по явному
 * `MATRICA_VALENTINKI_GATE=1`. Для тестовых и PR-сборок гейт выключен: падать из-за
 * чужого релиза там нельзя.
 */
function isReleaseBuild() {
  const gate = process.env.MATRICA_VALENTINKI_GATE
  if (gate === '1') return true
  if (gate === '0') return false
  return (process.env.GITHUB_REF || '').startsWith('refs/tags/')
}

exports.default = async function beforePack() {
  const script = path.join(__dirname, '..', 'scripts', 'build-kaspersky-zip.mjs')
  // Fail the build loudly if the archive cannot be produced: shipping an installer
  // that silently lacks the helper is worse than a red build.
  execFileSync(process.execPath, [script], { stdio: 'inherit' })

  // Праздничное оформление «Валентинки» — та же схема доставки: запароленный архив с
  // установщиком едет в resources и распаковывается на машине клиента. Сборщик сам берёт
  // установщик из релизов «Компик» и сверяет sha256 с манифестом.
  const valentinkiScript = path.join(__dirname, '..', 'scripts', 'build-valentinki-zip.mjs')
  execFileSync(process.execPath, [valentinkiScript], { stdio: 'inherit' })

  // Гейт поставки — РОВНО на ту сборку, что сейчас уедет в resources.
  //
  // Почему проверка здесь, а не только отдельным шагом CI: сборщик при недоступной сети
  // берёт прошлую копию, то есть в релиз могла бы уехать поставка, которую никто не
  // проверял (отдельный шаг CI проверял бы копию, собранную ДО, а перед упаковкой сборщик
  // пересобирает архив заново). Здесь проверяется ровно то, что пакуется.
  //
  // Только для сборок с тегом: тестовый прогон и PR-сборка не должны падать из-за чужого
  // релиза (опубликованная сборка может не знать режима «Автоматически»).
  if (isReleaseBuild()) {
    const checkScript = path.join(__dirname, '..', 'scripts', 'check-valentinki-supply.mjs')
    execFileSync(process.execPath, [checkScript], { stdio: 'inherit' })
  }

  // Карта функций программы: экран «Карта функций» читает данные карты из файла
  // `docs/feature-map/modules.json` (его собирает отдельная нитка и сверяет с кодом).
  // В программу файл едет копией в resources — как есть, без пересборки: иначе карта
  // в установленной программе разошлась бы с тем, что лежит в репозитории.
  //
  // Файла ещё нет — кладём пустой массив: экран покажет пустое состояние, а сборка не
  // падает (extraResources требует, чтобы файл на месте был).
  const featureMapSource = path.join(__dirname, '..', '..', 'docs', 'feature-map', 'modules.json')
  const featureMapDir = path.join(__dirname, 'feature-map')
  fs.mkdirSync(featureMapDir, { recursive: true })
  const featureMapTarget = path.join(featureMapDir, 'modules.json')
  if (fs.existsSync(featureMapSource)) {
    fs.copyFileSync(featureMapSource, featureMapTarget)
  } else {
    fs.writeFileSync(featureMapTarget, '[]\n', 'utf8')
    console.warn('[beforePack] файла карты функций нет (docs/feature-map/modules.json) — кладём пустую карту')
  }

  // Рантайм локального звена MiniMax (D-243/D-244): рантайм MiniMax Code с Node.js
  // и конфиг клиентской комнаты «Кармана». Настоящий пакет кладёт CI (в нём токен
  // комнаты — секрет, в git ему не место); локальная сборка без него получает пустой
  // конфиг, и клиент честно пишет «локальный модуль не настроен», считая сервер.
  const runtimeDir = path.join(__dirname, 'local-minimax')
  fs.mkdirSync(path.join(runtimeDir, 'bin'), { recursive: true })
  const configPath = path.join(runtimeDir, 'config.json')
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ karmanUrl: '', karmanToken: '', project: 'matricarmz-clients', deepseekApiKey: '' }, null, 2),
      'utf8',
    )
  }
}
