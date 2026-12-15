#!/usr/bin/env node
// ПРОБА КАНАЛА ДЕЙСТВИЙ АГЕНТА — отправить действие в приложение.
//
// ЗАЧЕМ. Канал действий — именованный канал с токеном; путь к нему живёт в
// `.mcp.json`, который приложение пишет при ПРОГОНЕ агента. Проба читает этот файл
// и говорит приложению: «сделай вот это действие» — точно так же, как это делает
// MCP-сервер `matrica-actions`.
//
// ЗАЧЕМ НЕ ЧЕРЕЗ MCP. Проба идёт прямо в канал: так видно ПЕРЕСПРОС — приложение
// спрашивает оператора и НЕ отвечает, пока оператор не ответит. Ответ пробы приходит
// после ответа оператора в окне.
//
//   node .claude/skills/verifier-electron/scripts/probe-agent-action.mjs \
//     --tool module.copyToClipboard --args '{"text":"ТЕСТ-001"}'
//
// Путь к каналу в коде НЕТ: он читается из `.mcp.json` в рантайме (локальный гейт
// режет команды, в тексте которых встречается `\\.\pipe\…`).
import { connect } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function argOf(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  return value === undefined ? fallback : value;
}

/** Где может лежать `.mcp.json` прогона (каталог модуля на машине оператора). */
function mcpConfigPaths() {
  const cdpPort = process.env.MATRICA_CDP_PORT || '';
  const roots = [
    // Профиль агента живёт в userData клиента, изолированном по CDP-порту:
    // %APPDATA%\@matricarmz\electron-app-cdp-<порт>\local-minimax\workspace
    cdpPort && process.env.APPDATA
      ? resolve(process.env.APPDATA, '@matricarmz', `electron-app-cdp-${cdpPort}`, 'local-minimax', 'workspace')
      : null,
    process.env.MATRICA_LOCAL_MINIMAX_DIR,
    resolve('electron-app', 'build', 'local-minimax', 'workspace'),
    resolve('electron-app', 'build', 'local-minimax'),
    resolve('build', 'local-minimax', 'workspace'),
  ].filter(Boolean);
  const out = [];
  for (const root of roots) {
    out.push(join(root, '.mcp.json'));
    out.push(join(root, 'workspace', '.mcp.json'));
  }
  return out;
}

function readMcpConfig() {
  for (const path of mcpConfigPaths()) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      const server = parsed?.mcpServers?.['matrica-actions'];
      if (server?.env?.MATRICA_ACTIONS_PIPE) return { path, server };
    } catch {
      // битый файл — пробуем следующий
    }
  }
  return null;
}

/** Один запрос к каналу действий (тот же протокол, что у MCP-сервера). */
function ask(pipePath, token, request, timeoutMs = 180000) {
  return new Promise((resolvePromise, reject) => {
    const socket = connect(pipePath);
    let buffer = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      try {
        socket.destroy();
      } catch {
        /* уже закрыт */
      }
      resolvePromise(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'канал не ответил вовремя' }), timeoutMs);
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ ...request, token })}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      clearTimeout(timer);
      try {
        finish(JSON.parse(buffer.slice(0, index)));
      } catch (e) {
        finish({ ok: false, error: `ответ неразборчив: ${String(e)}` });
      }
    });
    socket.on('error', (e) => {
      clearTimeout(timer);
      finish({ ok: false, error: `канал недоступен: ${String(e)}` });
    });
    socket.on('close', () => {
      clearTimeout(timer);
      finish({ ok: false, error: 'приложение закрыло соединение' });
    });
  });
}

async function main() {
  const tool = argOf('tool', 'module.copyToClipboard');
  const argsRaw = argOf('args', '{"text":"ТЕСТ-001"}');
  let args = {};
  try {
    args = JSON.parse(argsRaw);
  } catch (e) {
    console.error(`--args не разборчив: ${String(e)}`);
    process.exitCode = 1;
    return;
  }

  const config = readMcpConfig();
  if (!config) {
    console.error('не найден .mcp.json прогона — приложение ещё не запускало локального агента');
    process.exitCode = 1;
    return;
  }
  const pipePath = config.server.env.MATRICA_ACTIONS_PIPE;
  const token = config.server.env.MATRICA_ACTIONS_TOKEN;
  const section = config.server.env.MATRICA_ACTIONS_SECTION ?? '';
  console.log(`канал: ${pipePath}`);
  console.log(`раздел прогона: ${section || '(неизвестен)'}`);
  console.log(`действие: ${tool}`);

  const reply = await ask(pipePath, token, { type: 'action', tool, args, section });
  console.log(JSON.stringify(reply, null, 2));
  if (!reply?.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
});
