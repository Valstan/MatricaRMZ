#!/usr/bin/env node
/**
 * Сторож связей модулей MatricaRMZ.
 *
 * Задача: когда у модуля меняется его «контракт обмена» (поля sync-таблиц или
 * экспорты shared-домена), все модули, которые этот контракт читают, обязаны
 * подтвердить, что изменение ими просмотрено: код обновлён или осознанно не
 * требует правки. Без подтверждения гейт красный — «молча добавили поле, а
 * связанные модули о нём не знают» больше не проходит.
 *
 * Мировая практика, из которой это собрано:
 *  - consumer-driven contract testing (Pact): потребитель фиксирует, что он
 *    ждёт от поставщика; здесь роль «ожиданий» играет подтверждение просмотра;
 *  - API Extractor / API report: публичная поверхность пакета снимается в
 *    отчёт, его изменение видно в диффе и требует осознанного действия;
 *  - affected graph (Nx/Turborepo/Bazel): изменился поставщик — проверяются
 *    зависимые узлы; здесь граф строится из реальных импортов и ссылок на
 *    таблицы, а не ведётся руками;
 *  - compatibility gate (Buf/Avro/OpenAPI diff): ломающее/расширяющее изменение
 *    контракта не проезжает молча.
 *
 * Карта связей — `docs/module-links.json` (модули, их `owns`, контракты,
 * подтверждения `acks`). Снимок подтверждённых контрактов —
 * `docs/module-contracts.json`.
 *
 * Команды:
 *   node scripts/module-watchdog/watchdog.mjs                 # проверка
 *   node scripts/module-watchdog/watchdog.mjs --json          # отчёт в JSON
 *   node scripts/module-watchdog/watchdog.mjs ack --from <id> [--to <id>] --note "..."
 *   node scripts/module-watchdog/watchdog.mjs ack --all --note "..."
 *   node scripts/module-watchdog/watchdog.mjs --root DIR      # другая копия репо
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', '..');
const MAP_REL = 'docs/module-links.json';
const BASELINE_REL = 'docs/module-contracts.json';
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-web',
  'out',
  'build',
  'coverage',
  '.worktrees',
  '.claude',
  '.github',
  'docs',
  'mailbox',
  'evidence',
  'deploy',
  'bench',
  '.dsh-meow',
  'resources',
  'logs',
]);
const SKIP_FILE_RE = /(\.test\.|\.spec\.|\.d\.ts$|__tests__)/;

const toPosix = (p) => p.split(sep).join('/');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function readJson(root, rel, fallback) {
  const full = join(root, rel);
  if (!existsSync(full)) return fallback;
  const text = readFileSync(full, 'utf8');
  if (!text.trim()) return fallback;
  return JSON.parse(text);
}

function writeJson(root, rel, value) {
  writeFileSync(join(root, rel), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function loadMap(root) {
  const raw = readJson(root, MAP_REL, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`нет или не разобран ${MAP_REL}`);
  }
  return {
    ...raw,
    version: 1,
    modules: Array.isArray(raw.modules) ? raw.modules : [],
    links: Array.isArray(raw.links) ? raw.links : [],
    acks: raw.acks && typeof raw.acks === 'object' && !Array.isArray(raw.acks) ? raw.acks : {},
  };
}

function listSourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        walk(join(dir, name));
      } else if (entry.isFile()) {
        if (!SOURCE_EXTENSIONS.has(extname(name))) continue;
        if (SKIP_FILE_RE.test(name)) continue;
        out.push(toPosix(relative(root, join(dir, name))));
      }
    }
  };
  walk(root);
  return out.sort();
}

function ownsFile(module, file) {
  return (module.owns ?? []).some((raw) => {
    const p = toPosix(raw);
    if (p.endsWith('/')) return file.startsWith(p);
    // Путь с расширением — конкретный файл; без расширения — начало имени
    // (каталог `productionProgram` и файлы `productionProgramService.ts` и т.п.).
    if (/\.[A-Za-z0-9]+$/.test(p)) return file === p;
    return file === p || file.startsWith(p);
  });
}

function moduleForFile(file, modules) {
  for (const module of modules) {
    if (ownsFile(module, file)) return module;
  }
  return null;
}

// ── Разбор экспортов TypeScript ───────────────────────────────────────────

function unwrapExpression(node) {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function normalizeTypeText(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s*([<>{}()[\].,;:=|&?])\s*/g, '$1')
    .trim();
}

function hasExportModifier(node) {
  return (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function addFunctionSurface(name, node, sourceFile, items, names) {
  items.add(`fn:${name}`);
  names.add(name);
  for (const param of node.parameters ?? []) {
    const paramName = param.name?.getText(sourceFile) ?? '';
    if (paramName) items.add(`fn:${name}.param:${normalizeTypeText(paramName)}`);
  }
  if (node.type) {
    items.add(`fn:${name}.returns:${normalizeTypeText(node.type.getText(sourceFile))}`);
  }
}

function collectObjectProperties(node, prefix, sourceFile, items) {
  for (const property of node.properties ?? []) {
    if (ts.isSpreadAssignment(property)) continue;
    const nameNode = property.name;
    if (!nameNode) continue;
    const name = normalizeTypeText(nameNode.getText(sourceFile));
    if (!name) continue;
    items.add(`${prefix}.${name}`);
    if (ts.isPropertyAssignment(property)) {
      const value = unwrapExpression(property.initializer);
      if (value && ts.isObjectLiteralExpression(value)) {
        collectObjectProperties(value, `${prefix}.${name}`, sourceFile, items);
      }
    }
  }
}

function collectMembers(members, prefix, sourceFile, items) {
  for (const member of members ?? []) {
    const nameNode = member.name;
    if (!nameNode) continue;
    const name = normalizeTypeText(nameNode.getText(sourceFile));
    if (!name) continue;
    items.add(`${prefix}.${name}`);
    if (member.type) collectTypeMembers(member.type, `${prefix}.${name}`, sourceFile, items);
  }
}

function collectTypeMembers(typeNode, prefix, sourceFile, items) {
  if (!typeNode) return;
  if (ts.isTypeLiteralNode(typeNode)) {
    collectMembers(typeNode.members, prefix, sourceFile, items);
    return;
  }
  if (ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode)) {
    for (const member of typeNode.types) collectTypeMembers(member, prefix, sourceFile, items);
    return;
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    collectTypeMembers(typeNode.type, prefix, sourceFile, items);
    return;
  }
  if (ts.isTypeReferenceNode(typeNode)) {
    const typeName = typeNode.typeName.getText(sourceFile);
    if (['Readonly', 'Partial', 'Required'].includes(typeName) && typeNode.typeArguments?.[0]) {
      collectTypeMembers(typeNode.typeArguments[0], prefix, sourceFile, items);
    }
  }
}

function resolveRelativeModule(root, fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(join(root, fromFile)), spec);
  const candidates = [base];
  if (/\.(m|c)?js$/.test(base)) {
    const stem = base.replace(/\.(m|c)?js$/, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  } else {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.cts`);
  }
  candidates.push(join(base, 'index.ts'), join(base, 'index.tsx'));
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return toPosix(relative(root, candidate));
    }
  }
  return null;
}

function extractExportsFromSource(root, fileRel, visited) {
  const abs = join(root, fileRel);
  if (!existsSync(abs)) throw new Error(`нет файла ${fileRel}`);
  if (visited.has(fileRel)) return { items: new Set(), names: new Set() };
  visited.add(fileRel);
  const text = readFileSync(abs, 'utf8');
  const sourceFile = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const items = new Set();
  const names = new Set();

  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && hasExportModifier(statement)) {
      addFunctionSurface(statement.name.text, statement, sourceFile, items, names);
      continue;
    }
    if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const name = declaration.name.getText(sourceFile);
        names.add(name);
        const init = unwrapExpression(declaration.initializer);
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          addFunctionSurface(name, init, sourceFile, items, names);
        } else {
          items.add(`const:${name}`);
          if (init && ts.isObjectLiteralExpression(init)) {
            collectObjectProperties(init, `const:${name}`, sourceFile, items);
          }
        }
      }
      continue;
    }
    if (ts.isTypeAliasDeclaration(statement) && hasExportModifier(statement)) {
      const name = statement.name.text;
      names.add(name);
      items.add(`type:${name}`);
      collectTypeMembers(statement.type, `type:${name}`, sourceFile, items);
      continue;
    }
    if (ts.isInterfaceDeclaration(statement) && hasExportModifier(statement)) {
      const name = statement.name.text;
      names.add(name);
      items.add(`interface:${name}`);
      collectMembers(statement.members, `interface:${name}`, sourceFile, items);
      continue;
    }
    if (ts.isEnumDeclaration(statement) && hasExportModifier(statement)) {
      const name = statement.name.text;
      names.add(name);
      items.add(`enum:${name}`);
      for (const member of statement.members) {
        items.add(`enum:${name}.${normalizeTypeText(member.name.getText(sourceFile))}`);
      }
      continue;
    }
    if (ts.isClassDeclaration(statement) && statement.name && hasExportModifier(statement)) {
      const name = statement.name.text;
      names.add(name);
      items.add(`class:${name}`);
      collectMembers(statement.members, `class:${name}`, sourceFile, items);
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      items.add('export:default');
      names.add('default');
      continue;
    }
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const name = element.name.getText(sourceFile);
          names.add(name);
          items.add(`export:${name}`);
        }
      } else if (clause && ts.isNamespaceExport(clause)) {
        const name = clause.name.getText(sourceFile);
        names.add(name);
        items.add(`export:${name}`);
      } else if (!clause && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const target = resolveRelativeModule(root, fileRel, statement.moduleSpecifier.text);
        if (target) {
          const nested = extractExportsFromSource(root, target, visited);
          for (const item of nested.items) items.add(item);
          for (const name of nested.names) names.add(name);
        }
      }
    }
  }

  return { items, names };
}

// ── Контракт синхронизации ────────────────────────────────────────────────

function balanced(source, openIndex, open, close) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, i);
    }
  }
  return source.slice(openIndex + 1);
}

function dtoNames(source) {
  return [...source.matchAll(/dto:\s*'([^']+)'/g)].map((m) => m[1]);
}

function loadSyncContract(root, contract) {
  const registryRel = contract.source;
  const tablesRel = contract.tablesSource ?? 'shared/src/sync/tables.ts';
  const registry = readFileSync(join(root, registryRel), 'utf8');
  const tablesSource = readFileSync(join(root, tablesRel), 'utf8');

  const tablesStart = tablesSource.indexOf('export const SyncTableName = {');
  if (tablesStart < 0) throw new Error(`в ${tablesRel} не найден SyncTableName`);
  const tablesBlock = tablesSource.slice(tablesStart, tablesSource.indexOf('}', tablesStart));
  const tableKeyToName = new Map();
  for (const m of tablesBlock.matchAll(/^\s{2}(\w+):\s*'([^']+)'/gm)) {
    tableKeyToName.set(m[1], m[2]);
  }

  const baseStart = registry.indexOf('const BASE_FIELDS');
  if (baseStart < 0) throw new Error(`в ${registryRel} не найден BASE_FIELDS`);
  const baseOpen = registry.indexOf('[', registry.indexOf('=', baseStart));
  const baseFields = dtoNames(balanced(registry, baseOpen, '[', ']'));

  const fieldsByConstant = new Map();
  const fieldsRe = /const (\w+_FIELDS)(?::[^=]+)?\s*=\s*(withBase\(|\[)/g;
  for (const m of registry.matchAll(fieldsRe)) {
    const isArray = m[2] === '[';
    const open = (m.index ?? 0) + m[0].length - 1;
    const body = balanced(registry, open, isArray ? '[' : '(', isArray ? ']' : ')');
    fieldsByConstant.set(m[1], [...baseFields, ...dtoNames(body)]);
  }

  const entries = new Map();
  const entryRe = /syncName:\s*SyncTableName\.(\w+),((?:(?!\n {2}\{)[\s\S])*?)fields:\s*(\w+),/g;
  for (const m of registry.matchAll(entryRe)) entries.set(m[1], m[3]);

  const tables = [];
  const items = new Set();
  for (const [key, fieldsConst] of entries) {
    const name = tableKeyToName.get(key) ?? key;
    const fields = fieldsByConstant.get(fieldsConst) ?? [];
    tables.push({ key, name, fields });
    items.add(`sync:${name}`);
    for (const field of fields) items.add(`sync:${name}.${field}`);
  }

  return { items, tables, importNames: new Set() };
}

// ── HTTP-маршруты сервера ────────────────────────────────────────────────

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeHttpPath(prefix, routePath) {
  let full = `${prefix ?? ''}${routePath === '/' ? '' : routePath}`;
  if (!full.startsWith('/')) full = `/${full}`;
  full = full.replace(/\/{2,}/g, '/');
  if (full.length > 1 && full.endsWith('/')) full = full.slice(0, -1);
  return full;
}

/**
 * Разбор маршрутов Express: `app.use('<префикс>', router)` в файле приложения
 * + `router.get/post/...('<путь>', ...)` в файлах роутеров. В контракт попадают
 * только смонтированные маршруты — «полный путь + метод».
 */
function loadHttpContract(root, contract) {
  const appRel = toPosix(contract.source);
  const routesDirRel = toPosix(contract.routesDir ?? join(dirname(appRel), 'routes'));
  if (!existsSync(join(root, appRel))) throw new Error(`нет файла ${appRel}`);
  const app = readFileSync(join(root, appRel), 'utf8');

  const routerImports = new Map();
  const importRe = /import\s+([^;]*?)\s+from\s+['"](\.[^'"]+)['"]/g;
  for (const m of app.matchAll(importRe)) {
    const clause = m[1] ?? '';
    const resolved = resolveRelativeModule(root, appRel, m[2] ?? '');
    if (!resolved || !resolved.startsWith(`${routesDirRel}/`)) continue;
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const clean = part.trim().replace(/^type\s+/, '');
        if (!clean) continue;
        const [original, alias] = clean.split(/\s+as\s+/);
        routerImports.set((alias || original).trim(), resolved);
      }
    }
    const beforeBrace = clause.split(/[{*]/)[0].trim().replace(/^type\s+/, '');
    if (/^[A-Za-z_$][\w$]*$/.test(beforeBrace)) routerImports.set(beforeBrace, resolved);
  }

  const mounts = [];
  for (const m of app.matchAll(/\b([A-Za-z_$][\w$]*)\.use\s*\(/g)) {
    const openIndex = (m.index ?? 0) + m[0].length - 1;
    const args = balanced(app, openIndex, '(', ')');
    const prefixMatch = args.match(/^\s*['"]([^'"]+)['"]/);
    const prefix = prefixMatch ? prefixMatch[1] : '';
    let router = null;
    for (const id of routerImports.keys()) {
      if (new RegExp(`\\b${escapeRegExp(id)}\\b`).test(args)) {
        router = id;
        break;
      }
    }
    if (!router) continue;
    mounts.push({ prefix, router, file: routerImports.get(router) });
  }

  const routes = [];
  const sourcePaths = new Set([appRel]);
  const routeFiles = [...new Set(mounts.map((mount) => mount.file))];
  for (const file of routeFiles) {
    sourcePaths.add(file);
    if (!existsSync(join(root, file))) continue;
    const text = readFileSync(join(root, file), 'utf8');
    const fileMounts = mounts.filter((mount) => mount.file === file);
    const mountedRouters = new Set(fileMounts.map((mount) => mount.router));
    const registrations = [];
    const re = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|options|head)\(\s*['"]([^'"]+)['"]/g;
    for (const m of text.matchAll(re)) {
      if (!mountedRouters.has(m[1])) continue;
      registrations.push({ router: m[1], method: m[2].toUpperCase(), path: m[3] });
    }
    for (const mount of fileMounts) {
      for (const reg of registrations) {
        if (reg.router !== mount.router) continue;
        routes.push({ method: reg.method, full: normalizeHttpPath(mount.prefix, reg.path) });
      }
    }
  }

  const unique = new Map();
  for (const route of routes) unique.set(`${route.method} ${route.full}`, route);
  const list = [...unique.values()].sort(
    (a, b) => a.full.localeCompare(b.full) || a.method.localeCompare(b.method),
  );
  return {
    items: new Set(list.map((route) => `http:${route.method} ${route.full}`)),
    routes: list,
    sourcePaths,
  };
}

// ── IPC-каналы клиента ────────────────────────────────────────────────────

/** Файлы контракта под каталогом (рекурсивно) или сам файл — без тестов. */
function listContractFiles(root, rel) {
  const abs = join(root, rel);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [toPosix(rel)];
  const out = [];
  const walk = (dirRel) => {
    const dirAbs = join(root, dirRel);
    for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const childRel = `${dirRel}/${entry.name}`.replace(/\/+/g, '/');
      if (entry.isDirectory()) walk(childRel);
      else if (entry.isFile()) {
        if (!SOURCE_EXTENSIONS.has(extname(entry.name))) continue;
        if (SKIP_FILE_RE.test(entry.name)) continue;
        out.push(childRel);
      }
    }
  };
  walk(toPosix(rel));
  return out.sort();
}

function loadIpcContract(root, contract) {
  const sourceRel = toPosix(contract.source);
  if (!existsSync(join(root, sourceRel))) throw new Error(`нет источника ${sourceRel}`);
  const files = listContractFiles(root, sourceRel);
  const channels = new Set();
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const m of text.matchAll(/ipcMain\.(?:handle|handleOnce|on|once)\(\s*['"]([^'"]+)['"]/g)) {
      channels.add(m[1]);
    }
  }
  const sorted = [...channels].sort();
  return {
    items: new Set(sorted.map((channel) => `ipc:${channel}`)),
    channels: new Set(sorted),
    sourcePaths: new Set(files),
  };
}

// ── Поставщики контрактов ────────────────────────────────────────────────

function buildProviders(root, modules, issues) {
  const providers = new Map();
  for (const module of modules) {
    const contracts = Array.isArray(module.contracts) ? module.contracts : [];
    if (contracts.length === 0) continue;
    const items = new Set();
    const names = new Set();
    const tables = [];
    const sourcePaths = new Set();
    let sync = false;
    let http = false;
    let ipc = false;
    let httpRoutes = [];
    const ipcChannels = new Set();

    for (const contract of contracts) {
      try {
        if (contract.kind === 'sync-tables') {
          const parsed = loadSyncContract(root, contract);
          for (const item of parsed.items) items.add(item);
          for (const table of parsed.tables) tables.push(table);
          sync = true;
          const tablesRel = contract.tablesSource ?? 'shared/src/sync/tables.ts';
          // Потребитель может импортировать не только SyncTableName, но и схему
          // строки из dto.ts / erpDto.ts — такие файлы тоже читают контракт.
          const importSurface = [
            contract.source,
            tablesRel,
            'shared/src/sync/dto.ts',
            'shared/src/sync/erpDto.ts',
          ];
          for (const file of importSurface) {
            sourcePaths.add(toPosix(file));
            if (!existsSync(join(root, file))) continue;
            const exported = extractExportsFromSource(root, file, new Set());
            for (const name of exported.names) names.add(name);
          }
        } else if (contract.kind === 'ts-exports') {
          const exported = extractExportsFromSource(root, contract.source, new Set());
          for (const item of exported.items) items.add(item);
          for (const name of exported.names) names.add(name);
          sourcePaths.add(toPosix(contract.source));
        } else if (contract.kind === 'http-routes') {
          const parsed = loadHttpContract(root, contract);
          for (const item of parsed.items) items.add(item);
          httpRoutes = parsed.routes;
          http = true;
          for (const path of parsed.sourcePaths) sourcePaths.add(path);
        } else if (contract.kind === 'ipc-channels') {
          const parsed = loadIpcContract(root, contract);
          for (const item of parsed.items) items.add(item);
          for (const channel of parsed.channels) ipcChannels.add(channel);
          ipc = true;
          for (const path of parsed.sourcePaths) sourcePaths.add(path);
        } else {
          issues.push({
            type: 'contract-kind-unknown',
            module: module.id,
            detail: `неизвестный вид контракта: ${String(contract.kind)}`,
          });
        }
      } catch (error) {
        issues.push({
          type: 'contract-source-missing',
          module: module.id,
          detail: `${contract.source ?? '(без источника)'}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    const sorted = [...items].sort();
    providers.set(module.id, {
      module,
      items: sorted,
      fingerprint: sha256(sorted.join('\n')),
      names,
      tables,
      sourcePaths,
      sync,
      http,
      ipc,
      httpRoutes,
      ipcChannels,
    });
  }
  return providers;
}

// ── Автообнаружение потребителей ─────────────────────────────────────────

function extractImports(text) {
  const refs = [];
  const importRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const m of text.matchAll(importRe)) {
    const clause = m[1] ?? '';
    const spec = m[2] ?? '';
    const names = new Set();
    let namespace = false;
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const cleaned = part.trim().replace(/^type\s+/, '');
        if (!cleaned) continue;
        const original = cleaned.split(/\s+as\s+/)[0]?.trim();
        if (original) names.add(original);
      }
    }
    if (/\*\s+as\s+\w+/.test(clause)) namespace = true;
    const beforeBrace = clause.split(/[{*]/)[0]?.trim().replace(/^type\s+/, '');
    if (beforeBrace && /^[A-Za-z_$][\w$]*$/.test(beforeBrace)) names.add('default');
    refs.push({ spec, names, namespace });
  }
  for (const m of text.matchAll(/import\s+['"]([^'"]+)['"]/g)) {
    refs.push({ spec: m[1], names: new Set(), namespace: false });
  }
  for (const m of text.matchAll(/export\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    const names = new Set();
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/, '');
      if (!cleaned) continue;
      const original = cleaned.split(/\s+as\s+/)[0]?.trim();
      if (original) names.add(original);
    }
    refs.push({ spec: m[2], names, namespace: false });
  }
  for (const m of text.matchAll(/export\s+\*\s+(?:as\s+\w+\s+)?from\s+['"]([^'"]+)['"]/g)) {
    refs.push({ spec: m[1], names: new Set(), namespace: true });
  }
  for (const m of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    refs.push({ spec: m[1], names: new Set(), namespace: true });
  }
  return refs;
}

function resolveImportToFile(root, fromFile, spec) {
  if (spec.startsWith('.')) return resolveRelativeModule(root, fromFile, spec);
  if (spec === '@matricarmz/shared') return 'shared/src/index.ts';
  if (spec.startsWith('@matricarmz/shared/')) {
    const rest = spec.slice('@matricarmz/shared/'.length);
    const candidate = rest.startsWith('dist/') ? rest.replace(/^dist\//, 'src/') : rest;
    return resolveRelativeModule(root, 'shared/src/index.ts', `./${candidate.replace(/^src\//, '')}`);
  }
  return null;
}

function referencesProvider(root, file, text, refs, provider) {
  if (provider.sync) {
    for (const table of provider.tables) {
      if (
        text.includes(`SyncTableName.${table.key}`) ||
        text.includes(`'${table.name}'`) ||
        text.includes(`"${table.name}"`) ||
        text.includes(`\`${table.name}\``)
      ) {
        return true;
      }
    }
  }
  for (const ref of refs) {
    const resolved = resolveImportToFile(root, file, ref.spec);
    if (resolved && provider.sourcePaths.has(resolved)) return true;
    if (ref.names.size > 0 && [...ref.names].some((name) => provider.names.has(name))) return true;
    if (ref.namespace) {
      for (const name of provider.names) {
        if (name === 'default') continue;
        if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) return true;
      }
    }
  }
  return false;
}

/**
 * Строковые литералы файла: нужны для сопоставления HTTP-путей и IPC-каналов.
 * Шаблонные строки сворачиваются в одну строку с символом `§` на месте
 * подстановки — по нему `httpConsumer` узнаёт динамический сегмент пути.
 */
function extractFileLiterals(file, text) {
  const kind = file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const strings = new Set();
  const paths = new Set();
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      strings.add(node.text);
      if (node.text.startsWith('/')) paths.add(node.text);
    } else if (ts.isTemplateExpression(node)) {
      let value = node.head.text;
      for (const span of node.templateSpans) value += `§${span.literal.text}`;
      if (value.startsWith('/')) paths.add(value);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { strings, paths };
}

function splitHttpPath(value) {
  return String(value)
    .split(/[?#]/)[0]
    .split('/')
    .filter(Boolean);
}

/**
 * Совпадает ли строка-кандидат потребителя с маршрутом. Сегмент маршрута
 * `:param`/`*` — любой; статический сегмент совпадает буквально или с
 * приклеенной подстановкой (`part-lots§` для `/warehouse/part-lots${...}`).
 */
function matchHttpRoute(routeFull, candidate) {
  const routeSegments = splitHttpPath(routeFull);
  const candidateSegments = splitHttpPath(candidate);
  if (routeSegments.length !== candidateSegments.length) return false;
  for (let i = 0; i < routeSegments.length; i += 1) {
    const routeSegment = routeSegments[i];
    const candidateSegment = candidateSegments[i];
    if (routeSegment.startsWith(':') || routeSegment === '*') continue;
    if (candidateSegment === routeSegment) continue;
    if (candidateSegment === `${routeSegment}§`) continue;
    if (
      candidateSegment.includes('§') &&
      (candidateSegment.replace(/§/g, '') === routeSegment ||
        candidateSegment.startsWith(routeSegment) ||
        candidateSegment.endsWith(routeSegment))
    ) {
      continue;
    }
    return false;
  }
  return true;
}

function httpRouteGroups(routes) {
  const byFirst = new Map();
  const dynamicFirst = [];
  for (const route of routes) {
    const first = splitHttpPath(route.full)[0] ?? '';
    if (!first || first.startsWith(':') || first === '*') {
      dynamicFirst.push(route);
      continue;
    }
    if (!byFirst.has(first)) byFirst.set(first, []);
    byFirst.get(first).push(route);
  }
  return { byFirst, dynamicFirst };
}

function discoverLinks(root, modules, providers, files) {
  const issues = [];
  const links = new Map();
  const unassigned = new Set();
  const fileInfo = files.map((file) => {
    const module = moduleForFile(file, modules);
    const text = readFileSync(join(root, file), 'utf8');
    return { file, module, text, refs: module ? extractImports(text) : [], literals: null };
  });
  const literalsFor = (info) => {
    if (!info.literals) info.literals = extractFileLiterals(info.file, info.text);
    return info.literals;
  };

  for (const provider of providers.values()) {
    const httpGroups = provider.http ? httpRouteGroups(provider.httpRoutes) : null;
    for (const info of fileInfo) {
      let isConsumer = referencesProvider(root, info.file, info.text, info.refs, provider);
      if (!isConsumer && httpGroups) {
        const { paths } = literalsFor(info);
        for (const path of paths) {
          if (isConsumer) break;
          const first = splitHttpPath(path)[0] ?? '';
          const candidates = [...(httpGroups.byFirst.get(first) ?? []), ...httpGroups.dynamicFirst];
          for (const route of candidates) {
            if (matchHttpRoute(route.full, path)) {
              isConsumer = true;
              break;
            }
          }
        }
      }
      if (!isConsumer && provider.ipc && provider.ipcChannels.size > 0) {
        const { strings } = literalsFor(info);
        for (const value of strings) {
          if (provider.ipcChannels.has(value)) {
            isConsumer = true;
            break;
          }
        }
      }
      if (!isConsumer) continue;
      if (!info.module) {
        unassigned.add(info.file);
        continue;
      }
      if (info.module.id === provider.module.id) continue;
      const key = `${provider.module.id}>${info.module.id}`;
      if (!links.has(key)) {
        links.set(key, { from: provider.module.id, to: info.module.id, evidence: [] });
      }
      links.get(key).evidence.push(info.file);
    }
  }

  for (const link of links.values()) link.evidence.sort();
  return {
    issues,
    links: [...links.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    unassigned: [...unassigned].sort(),
  };
}

// ── Проверка карты ───────────────────────────────────────────────────────

function validateModules(root, modules, issues) {
  const ids = new Set();
  for (const module of modules) {
    if (!module || typeof module !== 'object' || typeof module.id !== 'string' || !module.id.trim()) {
      issues.push({ type: 'map-invalid', detail: 'модуль без id' });
      continue;
    }
    if (ids.has(module.id)) issues.push({ type: 'map-invalid', detail: `дубль модуля ${module.id}` });
    ids.add(module.id);
    if (!Array.isArray(module.owns) || module.owns.length === 0) {
      issues.push({ type: 'map-invalid', module: module.id, detail: `у модуля ${module.id} нет owns` });
    } else {
      for (const path of module.owns) {
        const posix = toPosix(path);
        const isPrefix = !posix.endsWith('/') && !/\.[A-Za-z0-9]+$/.test(posix);
        // Префикс без расширения может не быть каталогом (productionProgram →
        // productionProgramService.ts). Его существование доказывает module-empty.
        if (isPrefix) continue;
        if (!existsSync(join(root, path))) {
          issues.push({ type: 'owns-missing', module: module.id, detail: `путь не существует: ${path}` });
        }
      }
    }
  }
  return new Map(modules.map((module) => [module.id, module]));
}

function validateDeclaredLinks(root, links, modulesById, issues) {
  const seen = new Set();
  for (const link of links) {
    if (!link || typeof link !== 'object') {
      issues.push({ type: 'link-invalid', detail: 'ссылка без объекта' });
      continue;
    }
    const key = `${link.from}>${link.to}`;
    if (!modulesById.has(link.from)) {
      issues.push({ type: 'link-invalid', detail: `ссылка из неизвестного модуля ${link.from}` });
    }
    if (!modulesById.has(link.to)) {
      issues.push({ type: 'link-invalid', detail: `ссылка в неизвестный модуль ${link.to}` });
    }
    if (link.from === link.to) issues.push({ type: 'link-invalid', detail: `ссылка модуля ${link.from} на себя` });
    if (seen.has(key)) issues.push({ type: 'link-invalid', detail: `дубль связи ${key}` });
    seen.add(key);
    if (!Array.isArray(link.evidence) || link.evidence.length === 0) {
      issues.push({ type: 'link-invalid', detail: `у связи ${key} нет evidence` });
      continue;
    }
    for (const file of link.evidence) {
      if (!existsSync(join(root, file))) {
        issues.push({ type: 'evidence-missing', detail: `файл-свидетель ${file} не существует` });
        continue;
      }
      const module = moduleForFile(toPosix(file), [...modulesById.values()]);
      if (module && module.id !== link.to) {
        issues.push({
          type: 'evidence-not-in-consumer',
          detail: `свидетель ${file} принадлежит модулю ${module.id}, а не ${link.to}`,
        });
      }
    }
  }
}

function diffItems(current, base) {
  const currentSet = new Set(current);
  const baseSet = new Set(base ?? []);
  return {
    added: [...currentSet].filter((item) => !baseSet.has(item)).sort(),
    removed: [...baseSet].filter((item) => !currentSet.has(item)).sort(),
  };
}

function runCheck(root) {
  const issues = [];
  let map;
  try {
    map = loadMap(root);
  } catch (error) {
    return {
      ok: false,
      issues: [{ type: 'map-invalid', detail: error instanceof Error ? error.message : String(error) }],
      links: [],
      providers: [],
      modules: [],
    };
  }

  const modules = map.modules;
  const modulesById = validateModules(root, modules, issues);
  validateDeclaredLinks(root, map.links, modulesById, issues);
  const providers = buildProviders(root, modules, issues);
  const files = listSourceFiles(root);

  const owned = new Set();
  for (const file of files) {
    const module = moduleForFile(file, modules);
    if (module) owned.add(module.id);
  }
  for (const module of modules) {
    if (module && module.id && !owned.has(module.id)) {
      issues.push({ type: 'module-empty', module: module.id, detail: `ни один файл не принадлежит модулю ${module.id}` });
    }
  }

  const discovered = discoverLinks(root, modules, providers, files);
  for (const file of discovered.unassigned) {
    issues.push({
      type: 'module-unassigned',
      detail: `файл ${file} ссылается на контракт, но не принадлежит ни одному модулю`,
    });
  }

  const computedLinks = discovered.links;
  const computedKeys = new Set(computedLinks.map((link) => `${link.from}>${link.to}`));
  const declaredKeys = new Set(map.links.map((link) => `${link?.from}>${link?.to}`));
  for (const link of map.links) {
    if (link && !computedKeys.has(`${link.from}>${link.to}`)) {
      issues.push({
        type: 'link-declared-stale',
        provider: link.from,
        consumer: link.to,
        detail: 'связь в карте, но потребитель больше не ссылается на контракт',
      });
    }
  }
  for (const link of computedLinks) {
    if (!declaredKeys.has(`${link.from}>${link.to}`)) {
      issues.push({
        type: 'link-declared-missing',
        provider: link.from,
        consumer: link.to,
        evidence: link.evidence,
        detail: 'новый потребитель контракта — его нет в карте',
      });
    }
  }

  let baseline = { version: 1, providers: {} };
  try {
    const raw = readJson(root, BASELINE_REL, null);
    if (raw && typeof raw === 'object' && raw.providers && typeof raw.providers === 'object') {
      baseline = { version: 1, providers: raw.providers };
    }
  } catch (error) {
    issues.push({ type: 'baseline-invalid', detail: error instanceof Error ? error.message : String(error) });
  }

  const acks = map.acks;
  for (const link of computedLinks) {
    const provider = providers.get(link.from);
    if (!provider) continue;
    const key = `${link.from}>${link.to}`;
    const ack = acks[key];
    if (!ack) {
      issues.push({
        type: 'link-missing-ack',
        provider: link.from,
        consumer: link.to,
        evidence: link.evidence,
        detail: 'потребитель не подтвердил просмотр контракта',
      });
      continue;
    }
    if (ack.fingerprint !== provider.fingerprint) {
      const diff = diffItems(provider.items, baseline.providers[link.from]?.items ?? []);
      issues.push({
        type: 'contract-changed',
        provider: link.from,
        consumer: link.to,
        evidence: link.evidence,
        added: diff.added,
        removed: diff.removed,
        detail: 'контракт поставщика изменился',
      });
    }
  }

  for (const key of Object.keys(acks)) {
    if (!computedKeys.has(key)) {
      issues.push({ type: 'ack-stale', detail: `подтверждение ${key} относится к несуществующей связи` });
    }
  }

  for (const [id, provider] of providers) {
    const providerLinks = computedLinks.filter((link) => link.from === id);
    if (providerLinks.length === 0) {
      issues.push({
        type: 'provider-no-links',
        severity: 'warning',
        provider: id,
        detail: 'у контракта нет потребителей',
      });
      continue;
    }
    const base = baseline.providers[id];
    const hasPending = issues.some(
      (issue) =>
        issue.provider === id && (issue.type === 'link-missing-ack' || issue.type === 'contract-changed'),
    );
    if (!base && !hasPending) {
      issues.push({
        type: 'baseline-missing',
        provider: id,
        detail: `нет базовой подписи контракта в ${BASELINE_REL}`,
      });
    } else if (base && base.fingerprint !== provider.fingerprint && !hasPending) {
      issues.push({
        type: 'baseline-stale',
        provider: id,
        detail: 'базовая подпись контракта отстала от кода',
      });
    }
  }

  const errors = issues.filter((issue) => issue.severity !== 'warning');
  return {
    ok: errors.length === 0,
    issues,
    links: computedLinks,
    providers: [...providers.values()].map((provider) => ({
      id: provider.module.id,
      title: provider.module.title ?? provider.module.id,
      fingerprint: provider.fingerprint,
      items: provider.items.length,
    })),
    modules,
  };
}

// ── Подтверждение просмотра ─────────────────────────────────────────────

function runAck(root, options) {
  const map = loadMap(root);
  const issues = [];
  const modulesById = validateModules(root, map.modules, issues);
  const providers = buildProviders(root, map.modules, issues);
  const files = listSourceFiles(root);
  const discovered = discoverLinks(root, map.modules, providers, files);
  const links = discovered.links;
  const linkByKey = new Map(links.map((link) => [`${link.from}>${link.to}`, link]));

  let targets;
  if (options.all) {
    targets = links;
  } else {
    if (!options.from) throw new Error('укажите --from <модуль> или --all');
    if (!modulesById.has(options.from)) throw new Error(`нет модуля ${options.from}`);
    targets = links.filter((link) => link.from === options.from);
    if (options.to) targets = targets.filter((link) => link.to === options.to);
    if (options.to && targets.length === 0) {
      throw new Error(`нет связи ${options.from}>${options.to}`);
    }
    if (targets.length === 0) throw new Error(`у модуля ${options.from} нет связей с потребителями`);
  }

  const today = new Date().toISOString().slice(0, 10);
  const note = options.note?.trim() || 'просмотрено';
  const nextAcks = {};
  for (const [key, ack] of Object.entries(map.acks)) {
    if (linkByKey.has(key)) nextAcks[key] = ack;
  }
  for (const link of targets) {
    const key = `${link.from}>${link.to}`;
    nextAcks[key] = {
      fingerprint: providers.get(link.from).fingerprint,
      at: today,
      note,
    };
  }

  const nextMap = {
    ...map,
    version: 1,
    modules: map.modules,
    links: links.map((link) => ({ from: link.from, to: link.to, evidence: link.evidence })),
    acks: nextAcks,
  };

  let baseline = { version: 1, providers: {} };
  try {
    const raw = readJson(root, BASELINE_REL, null);
    if (raw && typeof raw === 'object' && raw.providers && typeof raw.providers === 'object') {
      baseline = { version: 1, providers: raw.providers };
    }
  } catch {
    baseline = { version: 1, providers: {} };
  }

  const nextProviders = {};
  for (const [id, provider] of providers) {
    const providerLinks = links.filter((link) => link.from === id);
    if (providerLinks.length === 0) continue;
    const allAcked = providerLinks.every(
      (link) => nextAcks[`${link.from}>${link.to}`]?.fingerprint === provider.fingerprint,
    );
    if (allAcked) {
      nextProviders[id] = { fingerprint: provider.fingerprint, items: provider.items };
    } else if (baseline.providers[id]) {
      nextProviders[id] = baseline.providers[id];
    }
  }

  writeJson(root, MAP_REL, nextMap);
  writeJson(root, BASELINE_REL, { version: 1, providers: nextProviders });

  return {
    ok: true,
    acked: targets.map((link) => `${link.from}>${link.to}`),
    links: links.length,
    providers: Object.keys(nextProviders),
  };
}

// ── Автогенерация строки в карте ─────────────────────────────────────────

function slugFromFile(file) {
  const base = file.split('/').pop().replace(/\.[^.]+$/, '');
  return base
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/**
 * Строка карты для исходника shared-домена. Без аргументов перечисляет
 * неохваченные файлы `shared/src/domain`; с аргументами — готовые JSON-строки.
 * `--write` дописывает строки в `modules` (подтверждение — отдельным `ack`).
 */
function runSuggest(root, options) {
  const map = loadMap(root);
  const covered = new Set();
  for (const module of map.modules) {
    for (const contract of module.contracts ?? []) {
      if (contract && typeof contract.source === 'string') covered.add(toPosix(contract.source));
    }
  }
  const requested = options.files ?? [];
  const targets =
    requested.length > 0
      ? requested.map((file) => toPosix(file).replace(/^\.\//, ''))
      : listContractFiles(root, 'shared/src/domain');
  const existingIds = new Set(map.modules.map((module) => module.id));
  const rows = [];
  const skipped = [];
  for (const file of targets) {
    if (!existsSync(join(root, file))) {
      throw new Error(`нет файла ${file}`);
    }
    if (covered.has(file)) {
      skipped.push({ file, reason: 'уже контракт в карте' });
      continue;
    }
    const base = slugFromFile(file);
    let id = `${base}-contract`;
    let n = 1;
    while (existingIds.has(id)) {
      n += 1;
      id = `${base}-contract-${n}`;
    }
    existingIds.add(id);
    rows.push({
      id,
      title: `Контракт домена ${base}`,
      owns: [file],
      contracts: [{ kind: 'ts-exports', source: file }],
    });
  }
  if (options.write) {
    if (requested.length === 0) {
      throw new Error('--write требует явного списка файлов: не добавляйте все неохваченные разом');
    }
    map.modules.push(...rows);
    writeJson(root, MAP_REL, map);
  }
  return { ok: true, rows, skipped, written: options.write ? rows.length : 0, coveredCount: covered.size };
}

// ── Отчёт ────────────────────────────────────────────────────────────────

function titleOf(modules, id) {
  const module = modules.find((candidate) => candidate.id === id);
  return module?.title ?? id;
}

function formatItemList(items) {
  if (!items || items.length === 0) return '';
  const head = items.slice(0, 12).join(', ');
  return items.length > 12 ? `${head} (+ ещё ${items.length - 12})` : head;
}

function formatReport(result) {
  const errors = result.issues.filter((issue) => issue.severity !== 'warning');
  const warnings = result.issues.filter((issue) => issue.severity === 'warning');
  if (result.issues.length === 0) {
    return `Сторож связей модулей: расхождений нет. Связей: ${result.links.length}, контрактов: ${result.providers.length}.`;
  }

  const lines = [];
  lines.push(
    `Сторож связей модулей: проблем — ${errors.length}, предупреждений — ${warnings.length}.`,
  );

  const groups = new Map();
  for (const issue of errors) {
    const key = issue.provider ?? issue.module ?? '(карта)';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(issue);
  }

  for (const [providerId, list] of groups) {
    lines.push('');
    lines.push(`■ ${titleOf(result.modules, providerId)} (${providerId})`);
    for (const issue of list) {
      const consumer = issue.consumer ? ` → ${titleOf(result.modules, issue.consumer)} (${issue.consumer})` : '';
      switch (issue.type) {
        case 'contract-changed': {
          lines.push(`  - Контракт изменился${consumer}. Связанный модуль обязан проверить изменение.`);
          if (issue.added?.length) lines.push(`    Добавлено: ${formatItemList(issue.added)}`);
          if (issue.removed?.length) lines.push(`    Убрано: ${formatItemList(issue.removed)}`);
          if (issue.evidence?.length) lines.push(`    Свидетельства: ${issue.evidence.join('; ')}`);
          lines.push(
            `    После проверки: node scripts/module-watchdog/watchdog.mjs ack --from ${issue.provider} --to ${issue.consumer} --note "что проверено"`,
          );
          break;
        }
        case 'link-missing-ack':
          lines.push(`  - Модуль${consumer} читает контракт, но просмотр не подтверждён.`);
          if (issue.evidence?.length) lines.push(`    Свидетельства: ${issue.evidence.join('; ')}`);
          lines.push(
            `    Обнови модуль и подтверди: node scripts/module-watchdog/watchdog.mjs ack --from ${issue.provider} --to ${issue.consumer} --note "что проверено"`,
          );
          break;
        case 'link-declared-missing':
          lines.push(`  - Появился новый потребитель${consumer} — его нет в карте связей.`);
          lines.push(
            `    Подтверди: node scripts/module-watchdog/watchdog.mjs ack --from ${issue.provider} --to ${issue.consumer} --note "что проверено"`,
          );
          break;
        case 'link-declared-stale':
          lines.push(`  - Связь в карте устарела${consumer}: потребитель больше не ссылается на контракт.`);
          break;
        case 'ack-stale':
          lines.push(`  - ${issue.detail}. Удали подтверждение или восстанови связь.`);
          break;
        case 'baseline-missing':
        case 'baseline-stale':
          lines.push(`  - ${issue.detail}. Выполни: node scripts/module-watchdog/watchdog.mjs ack --from ${providerId} --note "что проверено"`);
          break;
        case 'owns-missing':
        case 'module-empty':
        case 'contract-source-missing':
        case 'contract-kind-unknown':
        case 'link-invalid':
        case 'evidence-missing':
        case 'evidence-not-in-consumer':
        case 'module-unassigned':
        case 'map-invalid':
        case 'baseline-invalid':
          lines.push(`  - ${issue.detail}`);
          break;
        default:
          lines.push(`  - ${issue.type}: ${issue.detail ?? ''}`);
      }
    }
  }

  if (warnings.length > 0) {
    lines.push('');
    lines.push('Предупреждения:');
    for (const issue of warnings) lines.push(`  - ${issue.provider ?? issue.module ?? ''}: ${issue.detail}`);
  }

  return lines.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const options = { command: 'check', all: false, json: false, help: false };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--all') options.all = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--root') options.root = argv[++i];
    else if (arg === '--from') options.from = argv[++i];
    else if (arg === '--to') options.to = argv[++i];
    else if (arg === '--note') options.note = argv[++i];
    else if (arg === '--write') options.write = true;
    else if (!arg.startsWith('-')) positionals.push(arg);
  }
  if (positionals[0] && ['check', 'ack', 'report', 'suggest'].includes(positionals[0])) {
    options.command = positionals[0];
    if (options.command === 'suggest') options.files = positionals.slice(1);
  }
  options.root = resolve(options.root ?? DEFAULT_ROOT);
  return options;
}

function usage() {
  return [
    'Сторож связей модулей MatricaRMZ',
    '',
    '  node scripts/module-watchdog/watchdog.mjs                 — проверить связи и контракты',
    '  node scripts/module-watchdog/watchdog.mjs --json          — отчёт в JSON',
    '  node scripts/module-watchdog/watchdog.mjs ack --from <модуль> [--to <модуль>] --note "что проверено"',
    '  node scripts/module-watchdog/watchdog.mjs ack --all --note "что проверено"',
    '  node scripts/module-watchdog/watchdog.mjs suggest <файл> — готовая строка карты для shared-домена',
    '  node scripts/module-watchdog/watchdog.mjs suggest <файл> --write — дописать строку в карту (потом ack)',
    '  node scripts/module-watchdog/watchdog.mjs --root <каталог> — проверить другую копию репозитория',
  ].join('\n');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  if (options.command === 'ack') {
    try {
      const result = runAck(options.root, options);
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`Подтверждено связей: ${result.acked.length}.`);
        for (const key of result.acked) console.log(`  ${key}`);
        console.log(`Карта связей: ${MAP_REL}; подписи контрактов: ${BASELINE_REL}.`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    return;
  }

  if (options.command === 'suggest') {
    try {
      const result = runSuggest(options.root, options);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if ((options.files ?? []).length === 0) {
        console.log(`Неохваченных файлов shared/src/domain: ${result.rows.length}.`);
        for (const row of result.rows) console.log(`  ${row.owns[0]}`);
        console.log('Готовая строка для одного файла: suggest <файл> [--write].');
      } else {
        console.log(JSON.stringify(result.rows, null, 2));
        if (result.written > 0) {
          console.log(`Дописано строк в ${MAP_REL}: ${result.written}.`);
          console.log('Подтвердите связи: watchdog ack --from <id> --note "что проверено".');
        } else {
          console.log(`Вставьте строку в ${MAP_REL} → modules, затем: ack --from <id> --note "что проверено".`);
        }
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    return;
  }

  const result = runCheck(options.root);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatReport(result));
  }
  process.exit(result.ok ? 0 : 1);
}

main();
