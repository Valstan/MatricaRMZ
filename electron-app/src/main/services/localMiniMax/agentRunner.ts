// Запуск MiniMax Code на машине оператора — МОЛЧА.
//
// Требования (план #62, п. 9):
//   * ни одного окна, даже окна терминала — `windowsHide: true` и НЕ `detached`:
//     `detached: true` убивает процесс вместе с родителем (грабля M214);
//   * stdout нужен для разбора `exec.result`, поэтому stdio — трубы, а не 'ignore';
//   * свои каталоги (MCODE_CONFIG_DIR/MINIMAX_DATA_DIR) — профиль агента;
//   * прокси-переменные вычищаются: мёртвый 127.0.0.1:10809 роняет и установку, и вход;
//   * потолок кучи V8 — клиентская машина парка не должна уходить в OOM.
//
// MCP-конфиг проекта `.mcp.json` лежит в рабочем каталоге прогона: рантайм MiniMax
// Code подхватывает его сам (общее правило с Desktop/ACP) — так агент получает
// read-only доступ к локальной реплике базы завода.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';

import type { AgentProfile } from './agentProfile.js';
import { TOKEN_REGION } from './agentProfile.js';

export const AGENT_MODEL = 'minimax/MiniMax-M3.1-Flash';
/**
 * Сколько шагов агенту дать.
 *
 * Агент работает с БАЗОЙ ЗАВОДА: чтобы ответить, он смотрит схему (db_schema),
 * потом таблицу (db_table), потом читает данные (db_query) — и только потом
 * отвечает. Восьми шагов на это не хватало: живой прогон 30.11.2026 упал с
 * «limit_exceeded» — модель отвечала, но не уложилась (31k input, 3.3k output,
 * ответ не сформирован). Двадцати четырёх хватает и на составной вопрос
 * («найди номера и подготовь список»): схема, таблица, запросы, действие.
 */
export const AGENT_MAX_STEPS = 24;
/**
 * Потолок прогона.
 *
 * Шаг — это вызов модели плюс инструмент, и на базе завода шаг стоит ~15 с
 * (замер 30.11.2026: 16 шагов — 247 с). Потолок 4 минуты обрывал прогон на
 * середине; шесть минут — это «агент думает», а не «агент завис».
 */
export const AGENT_TIMEOUT_MS = 6 * 60_000;
/** Потолок кучи V8: клиентская машина парка — не бокс с 1,5 ГБ, но и не сервер. */
const NODE_MAX_OLD_SPACE_MB = 512;

/**
 * Системный промпт агента: он и задаёт форму ответа ( `--output-schema` рантайм не
 * держит — ADR-0017). Отвечать нужно по данным завода, а не по памяти: за данные
 * ходит в базу через MCP-инструменты.
 *
 * ⚠️ **Имена инструментов — ровно те, что даёт рантайм**: `mcp__<сервер>__<инструмент>`.
 * Промт раньше называл их «matrica-db (db_schema, db_table, db_query)», и агент
 * искал инструмент с именем `db_schema` — не находил и тратил шаги на поиск
 * (живой прогон 30.11.2026: девять вызовов tool_search подряд, лимит шагов
 * исчерпан, ответа нет).
 *
 * СПИСОК ДЕЙСТВИЙ СЮДА НЕ ВПИСАН. Он приходит из общего реестра программы
 * (`agentTools/registry.ts`) и подставляется в промпт прогона — иначе список разошёлся
 * бы с реестром молча, и модель звала бы несуществующий инструмент (ADR-0011).
 */
export const AGENT_SYSTEM_PROMPT_BASE = [
  'Ты — ИИваныч, помощник завода «Матрица РМЗ». Отвечаешь оператору на русском.',
  'Данные завода лежат в локальной базе. Бери их ТОЛЬКО этими инструментами, называй их прямо, не ищи:',
  'mcp__matrica-db__db_schema — список таблиц; mcp__matrica-db__db_table — колонки и первые строки таблицы; mcp__matrica-db__db_query — SELECT-запрос (только чтение).',
  'Отвечай по фактам из базы: цифры, названия, остатки, сроки. Не выдумывай.',
  'Не копись: один вопрос — один-два вызова инструментов. Если данных не хватает — ответь по тому, что есть, и скажи, чего не хватает.',
  'Формат: короткий ответ по существу, можно списком. Без вступлений вроде «конечно» и без service-фраз.',
].join('\n');

/**
 * Имя инструмента ТАК, КАК ЕГО ВИДИТ РАНТАЙМ.
 *
 * Рантайм показывает инструменты как `mcp__<сервер>__<имя>`, а в имени MCP-инструмента
 * точка недопустима — рантайм заменяет её подчёркиванием. Значит реестр (`module.prepareOutput`)
 * рантайм отдаёт как `module_prepareOutput`.
 *
 * ПОЧЕМУ ВАЖНО. Промпт должен называть инструменты РОВНО так, как их зовёт рантайм: иначе
 * модель зовёт несуществующее имя (живой прогон 10.12.2026: реестр отдал
 * `module.prepareOutput`, а модель звала `mcp__matrica-actions__module_prepareOutput` —
 * по списку инструментов рантайма, а не по промпту, и это сработало лишь потому, что
 * список инструментов был перед глазами).
 */
export function mcpToolName(toolId: string): string {
  return String(toolId ?? '').replace(/\./g, '_');
}

/**
 * Действие раздела в виде, который видит модель.
 *
 * `requiresConfirm` — действию нужно подтверждение оператора. Модель должна знать это
 * ЗАРАНЕЕ: вызов такого инструмента приложение перехватывает и спрашивает оператора,
 * а ждать ответа придётся модели (инструмент не вернётся, пока оператор не ответит).
 */
export type AgentActionBrief = {
  /** Имя инструмента в реестре. */
  name: string;
  /** Описание для модели (текст реестра). */
  descriptionRu: string;
  /** Нужно ли подтверждение оператора перед действием. */
  requiresConfirm: boolean;
};

/**
 * Промпт прогона: база + раздел оператора + доступные действия раздела.
 *
 * ЗАЧЕМ РАЗДЕЛ. Владелец (09.12.2026): «нейросеть принимает задание по этому модулю и
 * выполняет стандартные действия, доступные в этом модуле». Значит, модель должна
 * получать описание действий СВОЕГО модуля — а не всех сразу.
 */
export function buildAgentSystemPrompt(params: {
  /** Название раздела, из которого оператор пришёл. */
  sectionTitle?: string | null | undefined;
  /** Действия, доступные в этом разделе. */
  actions?: AgentActionBrief[] | undefined;
}): string {
  const lines: string[] = [AGENT_SYSTEM_PROMPT_BASE];
  const where = params.sectionTitle ? `раздела «${params.sectionTitle}»` : 'текущего раздела';
  lines.push(`Оператор работает в ${where}. Его задание относится к этому разделу.`);
  const actions = params.actions ?? [];
  if (actions.length === 0) {
    lines.push(
      'В этом разделе действий программы нет: ответь по данным из базы и скажи оператору, ' +
        'что конкретно сделать в программе он должен сам.',
    );
  } else {
    lines.push(
      'Действия этого раздела — инструменты сервера matrica-actions. Называй их РОВНО так, ' +
        'как они названы в списке инструментов, не ищи другие:',
    );
    for (const action of actions) {
      const confirm = action.requiresConfirm
        ? ' ПЕРЕД ВЫЗОВОМ нужен ответ оператора: приложение спросит его и дождётся ответа.'
        : '';
      // Имя — ТАК, как его зовёт рантайм (точка в MCP-именах — подчёркивание).
      lines.push(`- ${mcpToolName(action.name)} — ${action.descriptionRu}${confirm}`);
    }
  }
  lines.push(
    'Отказ оператора — это отказ, а не «сделано»: скажи, что действие отменено, и предложи следующий шаг.',
  );
  lines.push(
    'В конце дай короткий итог: что сделано по шагам и что осталось за оператором. Итог — две-три строки.',
  );
  return lines.join('\n');
}

export type AgentRunRequest = {
  /** Исполняемый файл MiniMax Code (JS-вход или .exe; shim .cmd разрешается). */
  mcodePath: string;
  /** Рантайм Node.js рядом с модулем — им запускается JS-вход MiniMax Code. */
  nodePath?: string;
  /** Профиль агента (каталоги и токен-стор). */
  profile: AgentProfile;
  /** Рабочий каталог прогона: тут .mcp.json и входные файлы. */
  workspaceDir: string;
  /** Текст вопроса оператора. */
  question: string;
  /** Название раздела, из которого оператор пришёл (для промпта прогона). */
  sectionTitle?: string | null;
  /** Действия, доступные в этом разделе (для промпта прогона). */
  actions?: AgentActionBrief[];
  /** Имя MCP-моста к базе (ключ в .mcp.json) и команда запуска моста. */
  dbMcp?: { name: string; command: string; args: string[]; env: Record<string, string> } | null;
  /** Имя MCP-моста действий (ключ в .mcp.json) и команда запуска моста. */
  actionsMcp?: { name: string; command: string; args: string[]; env: Record<string, string> } | null;
  timeoutMs?: number;
  maxSteps?: number;
  model?: string;
};

export type AgentRunResult =
  | { ok: true; answer: string; details: Record<string, unknown> }
  | { ok: false; reason: string; message: string; details: Record<string, unknown> };

/** Расширения, которые Node запускает сам как скрипт. */
const SCRIPT_EXTENSIONS = ['.js', '.mjs', '.cjs'];
/** Обёртки npm для Windows — Node их исполнять отказывается (EINVAL без shell). */
const CMD_EXTENSIONS = ['.cmd', '.bat'];

/**
 * Настоящий вход MiniMax Code.
 *
 * npm на Windows кладёт рядом shim `mcode.cmd`, а Node такие файлы запускать
 * отказывается (без `shell` — EINVAL, а `shell` открыл бы окно консоли).
 * Значит «запуск по абсолютному пути к исполняемому файлу» надо понимать
 * буквально: ищем JS-вход (сначала одноимённый файл рядом, потом путь внутри
 * shim) и запускаем его рантайм-node, который едет с модулем.
 */
export function resolveMcodeEntry(mcodePath: string): string {
  const ext = extname(mcodePath).toLowerCase();
  if (SCRIPT_EXTENSIONS.includes(ext)) return mcodePath;
  if (!CMD_EXTENSIONS.includes(ext)) return mcodePath;

  const base = mcodePath.slice(0, mcodePath.length - ext.length);
  for (const candidate of SCRIPT_EXTENSIONS.map((e) => `${base}${e}`)) {
    if (existsSync(candidate)) return candidate;
  }
  return readShimTarget(mcodePath) ?? mcodePath;
}

/**
 * Путь на JS-вход внутри shim npm.
 *
 * Shim npm на Windows ссылается на пакет ДВУХЗАМЕННЫМ путём: сначала `SET dp0=%~dp0`,
 * потом уже `"%dp0%\node_modules\…\cli.js"`. Разбор знает только `%~dp0` — и путь
 * `%dp0%\…` не подставлялся, вход не находился, и клиент запускал `.cmd` как
 * исполняемый файл ⇒ `spawn EINVAL`, агент не стартовал (живой прогон 28.11.2026).
 */
function readShimTarget(cmdPath: string): string | null {
  let text = '';
  try {
    text = readFileSync(cmdPath, 'utf8');
  } catch {
    return null;
  }
  const dir = dirname(cmdPath);
  const quoted = text.match(/"[^"]+"/g) ?? [];
  for (const raw of quoted) {
    // `%~dp0` — каталог шима, `%dp0%` — та же величина через переменную shim'а.
    const value = raw
      .slice(1, -1)
      .replace(/%~dp0/g, dir)
      .replace(/%dp0%/g, dir)
      .trim();
    if (!value) continue;
    // Путь внутри shim написан обратными слэшами (стиль Windows) — на POSIX их
    // надо превратить в прямые, иначе resolve получит несуществующий путь.
    const native = process.platform === 'win32' ? value : value.replace(/\\/g, '/');
    if (!SCRIPT_EXTENSIONS.includes(extname(native).toLowerCase())) continue;
    // resolve нормализует «..» (shim npm ссылается на пакет через «%dp0\..\»).
    const absolute = resolve(dir, native);
    if (existsSync(absolute)) return absolute;
  }
  return null;
}

export type AgentCommand = {
  /** Что запускаем. */
  command: string;
  /** Аргументы запуска (для JS-входа первым идёт сам скрипт). */
  args: string[];
};

/**
 * Команда запуска агента. JS-вход запускается рантайм-node рядом с модулем
 * (`node.exe` из extraResources), а не системным Node — на машине парка его нет,
 * и не `electron.exe` (это запустило бы приложение, а не скрипт).
 */
export function resolveAgentCommand(params: {
  mcodePath: string;
  nodePath?: string;
  args: string[];
}): AgentCommand {
  const entry = resolveMcodeEntry(params.mcodePath);
  const ext = extname(entry).toLowerCase();
  if (SCRIPT_EXTENSIONS.includes(ext)) {
    const node = params.nodePath && existsSync(params.nodePath) ? params.nodePath : '';
    if (!node) {
      return { command: entry, args: params.args };
    }
    return { command: node, args: [entry, ...params.args] };
  }
  return { command: entry, args: params.args };
}

/**
 * Конфиг MCP проекта: рантайм MiniMax Code читает `.mcp.json` из рабочего каталога.
 *
 * ДВА СЕРВЕРА, А НЕ ОДИН. «matrica-db» — чтение реплики (read-only), «matrica-actions» —
 * действия программы (отдельный канал со своим токеном). Смешивать их нельзя: мост к
 * базе read-only по замыслу, и действия не должны проходить по нему (решение
 * владельца, промт КАРМАНА #176).
 */
export function buildMcpConfig(
  dbMcp: AgentRunRequest['dbMcp'],
  actionsMcp?: AgentRunRequest['actionsMcp'],
): string {
  const servers: Record<string, { command: string; args: string[]; env: Record<string, string> }> = {};
  if (dbMcp) servers[dbMcp.name] = { command: dbMcp.command, args: dbMcp.args, env: dbMcp.env };
  if (actionsMcp) {
    servers[actionsMcp.name] = { command: actionsMcp.command, args: actionsMcp.args, env: actionsMcp.env };
  }
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

/**
 * Аргументы `mcode exec`. Порядок и набор — как у живого прогона Сарафана:
 * разрешения выключены, ответ пишется в файл, формат разбора — json.
 */
export function buildAgentArgs(req: {
  answerFile: string;
  systemPromptFile: string;
  payloadFile: string;
  timeoutMs: number;
  maxSteps: number;
  model: string;
}): string[] {
  return [
    'exec',
    '--permission',
    'off',
    '--output-format',
    'json',
    '--output-last-message',
    req.answerFile,
    '--system-prompt-file',
    req.systemPromptFile,
    '--max-steps',
    String(req.maxSteps),
    '--mode',
    'standard',
    '--timeout',
    `${Math.round(req.timeoutMs / 1000)}s`,
    '--model',
    req.model,
    '--file',
    req.payloadFile,
  ];
}

/** Окружение прогона: свои каталоги, чистка прокси, потолок кучи. */
export function buildAgentEnv(profile: AgentProfile, logFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
    delete env[key];
  }
  env.MCODE_CONFIG_DIR = profile.configDir;
  env.MINIMAX_DATA_DIR = profile.dataDir;
  env.MAVIS_DATA_DIR = profile.dataDir;
  env.MCODE_LOG_FILE = logFile;
  // Регион аккаунта: 'cn' или 'en'. Рантайм ищет вход по нему — если тут 'prod',
  // рантайм возьмёт свой регион и входа не увидит («Sign in to MiniMax»).
  env.MCODE_REGION = TOKEN_REGION;
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --dns-result-order=ipv4first --max-old-space-size=${NODE_MAX_OLD_SPACE_MB}`.trim();
  return env;
}

/** Разбор stdout: последняя строка с `type: "exec.result"` — это итог прогона. */
export function parseExecResult(stdout: string): Record<string, any> | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? '').trim();
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && parsed.type === 'exec.result') return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Прогон агента. Возвращает ответ или честную причину отказа: «молчать» оператору
 * нельзя — вопрос либо получает ответ, либо уходит дальше по цепочке.
 */
export async function runAgent(req: AgentRunRequest): Promise<AgentRunResult> {
  const timeoutMs = req.timeoutMs ?? AGENT_TIMEOUT_MS;
  const maxSteps = req.maxSteps ?? AGENT_MAX_STEPS;
  const model = req.model ?? AGENT_MODEL;
  const workspaceDir = req.workspaceDir;
  mkdirSync(workspaceDir, { recursive: true });

  const answerFile = join(workspaceDir, 'answer.txt');
  const systemPromptFile = join(workspaceDir, 'system-prompt.txt');
  const payloadFile = join(workspaceDir, 'question.md');
  const logFile = join(req.profile.dataDir, 'mcode.log');
  writeFileSync(systemPromptFile, buildAgentSystemPrompt({ sectionTitle: req.sectionTitle, actions: req.actions }), 'utf8');
  writeFileSync(payloadFile, req.question, 'utf8');
  writeFileSync(join(workspaceDir, '.mcp.json'), buildMcpConfig(req.dbMcp, req.actionsMcp), 'utf8');

  const args = buildAgentArgs({ answerFile, systemPromptFile, payloadFile, timeoutMs, maxSteps, model });
  const env = buildAgentEnv(req.profile, logFile);
  // Запуск по абсолютному пути к исполняемому файлу: JS-вход MiniMax Code идёт
  // через рантайм-node модуля, shim npm (.cmd) не исполняется Node вовсе.
  const command = resolveAgentCommand({
    mcodePath: req.mcodePath,
    ...(req.nodePath ? { nodePath: req.nodePath } : {}),
    args,
  });

  return await new Promise<AgentRunResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const child = spawn(command.command, command.args, {
      cwd: workspaceDir,
      env,
      windowsHide: true,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, reason: 'timeout', message: 'локальный агент не ответил вовремя', details: { timeoutMs } });
    }, timeoutMs + 15_000);

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (e) => {
      finish({ ok: false, reason: 'spawn_failed', message: `не удалось запустить локальный агент: ${String(e)}`, details: {} });
    });
    child.on('close', (code) => {
      const payload = parseExecResult(stdout);
      if (!payload) {
        finish({
          ok: false,
          reason: 'no_result',
          message: 'локальный агент не вернул результат',
          details: { exitCode: code, stderr: stderr.slice(-400) },
        });
        return;
      }
      if (payload.status === 'succeeded') {
        let answer = String(payload.output ?? '');
        if (!answer && existsSync(answerFile)) answer = readFileSync(answerFile, 'utf8');
        if (!answer && payload.result) answer = String(payload.result);
        if (!answer.trim()) {
          finish({ ok: false, reason: 'empty_response', message: 'локальный агент ответил пустотой', details: { exitCode: code } });
          return;
        }
        finish({ ok: true, answer: answer.trim(), details: { exitCode: code, model: payload.model?.modelId, usage: payload.usage } });
        return;
      }
      const error = payload.error ?? {};
      finish({
        ok: false,
        // Причина прогона — в статусе результата: у «limit_exceeded» нет поля
        // error, и без статуса отказ превращался в «exec_failed / агент отказал»
        // (живой прогон 30.11.2026 — в логе было не видно, что кончились шаги).
        reason: String(error.type ?? payload.status ?? 'exec_failed'),
        message: String(error.message ?? 'локальный агент отказал'),
        details: { exitCode: code, status: payload.status, stderr: stderr.slice(-400) },
      });
    });
  });
}
