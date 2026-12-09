// РЕЕСТР КЛИЕНТСКИХ ИНСТРУМЕНТОВ АГЕНТА — один на всю программу.
//
// ЗАЧЕМ ОБЩИЙ РЕЕСТР. Инструмент — это «право + действие». Если у каждого раздела
// будет свой список, то правила разойдутся: в одном разделе право проверяется, в
// другом нет; и формулировка отказа у каждого своя. Значит — ОДИН реестр на
// программу, и новая кнопка в новом разделе стоит копейки: новая запись в этом
// файле (промт КАРМАНА #176, п. 11).
//
// ГДЕ ЖИВЁТ РЕЕСТР. В main: гейт разделов есть только в main, и в renderer пришлось бы
// завести вторую копию прав.
//
// ЧТО ТАКОЕ ИНСТРУМЕНТ. `{id, titleRu, requires, section, level, handler}` плюс канал,
// которому действие соответствует: обработчик оборачивается ТЕМ ЖЕ гейтом раздела
// (`createSectionIpcGate(ctx).wrap(channel, …)`), каким накрыты IPC-каналы. Иначе
// действие из именованного канала прошло бы мимо гейта разделов.
//
// ПРАВА АГЕНТА. У агента СВОИХ прав нет и быть не должно: право действия = право
// сессии оператора, авторитет — сервер. Раздел — тот же, что у канала действия.
//
// ТЕКСТЫ ОТКАЗА. В этом файле их нет: право отказывает `ipcContext`, раздел —
// `sectionGate`, режим просмотра — `ipcContext.viewModeWriteError`. Своя формулировка
// отказа здесь = вторая копия правила (ADR-0011).

import { agentToolUnknownText, type AccessSection } from '@matricarmz/shared';

import type { IpcContext } from '../../../ipc/ipcContext.js';
import { createSectionIpcGate } from '../../../ipc/sectionGate.js';
import { AGENT_CONFIRMATION_DECLINED, requestOperatorConfirmation } from '../confirmation.js';
import { gateAgentTool } from './gate.js';
import { copyToClipboard } from './copyToClipboard.js';
import { prepareAddByNumbers } from './prepareAddByNumbers.js';
import { prepareOutput } from './prepareOutput.js';
import type { AgentToolArgs, AgentToolDefinition, AgentToolResult } from './types.js';

export type {
  AgentToolArgs,
  AgentToolConfirm,
  AgentToolDefinition,
  AgentToolLevel,
  AgentToolResult,
  AgentToolSection,
} from './types.js';

/**
 * РЕЕСТР. Один на программу.
 *
 * Порядок не значит: набор инструментов один на всю программу, а не по разделам.
 */
export const AGENT_TOOLS: readonly AgentToolDefinition[] = [prepareAddByNumbers, prepareOutput, copyToClipboard];

/** Инструмент по имени. null — такого инструмента нет. */
export function findAgentTool(toolId: string): AgentToolDefinition | null {
  const id = String(toolId ?? '').trim();
  if (!id) return null;
  return AGENT_TOOLS.find((tool) => tool.id === id) ?? null;
}

/**
 * Инструменты, доступные в разделе.
 *
 * ЧТО ЭТО ДАЁТ. Модели уходит список действий ИМЕННО ЕЁ раздела: инструмент раздела плюс
 * общие инструменты (`section: '*'`). Так «описание доступных действий модуля» — не текст,
 * написанный руками в промпте, а сам реестр: одна копия правила (ADR-0011).
 *
 * Раздел — null (оператор написал вопрос без кнопки раздела): доступны все инструменты.
 */
export function agentToolsForSection(section: AccessSection | null): AgentToolDefinition[] {
  if (!section) return [...AGENT_TOOLS];
  return AGENT_TOOLS.filter((tool) => tool.section === '*' || tool.section === section);
}

/** Описание инструментов для MCP-сервера (тот же реестр — второй копии нет). */
export function agentToolMcpTools(section?: AccessSection | null): Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}> {
  return agentToolsForSection(section ?? null).map((tool) => ({
    name: tool.id,
    description: tool.descriptionRu,
    inputSchema: tool.inputSchema,
  }));
}

/**
 * Раздел, в котором действие фактически выполняется.
 *
 * Инструмент раздела (`section: 'production_program'`) работает в своём разделе всегда.
 * Общий инструмент (`section: '*'`) работает в разделе, ИЗ КОГОГО ОПЕРАТОР ПРИШЁЛ: иначе
 * право и правило раздела были бы отвязаны от того, что оператор видит на экране.
 *
 * null — раздел прогона неизвестен (оператор написал вопрос руками, без кнопки раздела):
 * тогда общее действие идёт без гейта раздела, но с гейтом прав.
 */
export function effectiveToolSection(
  tool: AgentToolDefinition,
  runSection: AccessSection | null,
): AccessSection | null {
  if (tool.section !== '*') return tool.section;
  return runSection;
}

/**
 * Спросить оператора и дождаться ответа.
 *
 * `requester` — подмена спрашивающего (тесты). По умолчанию — общий окно подтверждения
 * программы: одно на все инструменты, иначе у каждого инструмента появилась бы своя
 * копия этого правила (ADR-0011).
 */
export async function confirmAgentTool(
  _ctx: IpcContext,
  tool: AgentToolDefinition,
  args: AgentToolArgs,
  requester?: (tool: AgentToolDefinition, args: AgentToolArgs) => Promise<boolean>,
): Promise<boolean> {
  if (!tool.confirm) return true;
  if (requester) return await requester(tool, args);
  const approved = await requestOperatorConfirmation({
    tool: tool.id,
    titleRu: tool.confirm.titleRu,
    bodyRu: tool.confirm.bodyRu,
    detailsRu: agentToolDetails(args),
  });
  return approved;
}

/**
 * Короткое пояснение для окна подтверждения: что именно действие собирается сделать.
 *
 * Общее правило (аргументы → строки) — одна на программу; свои формулировки у инструментов
 * разошлись бы (ADR-0011).
 */
export function agentToolDetails(args: AgentToolArgs): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const flat = text.replace(/\s+/g, ' ').trim();
    if (!flat) continue;
    parts.push(`${key}: ${flat.length > 400 ? `${flat.slice(0, 400)}…` : flat}`);
  }
  return parts.join('; ');
}

/**
 * Выполнить действие агента.
 *
 * ПОРЯДОК: доступность в разделе → гейт (право → раздел → режим просмотра) →
 * ПОДТВЕРЖДЕНИЕ ОПЕРАТОРА → действие.
 *
 * ПОЧЕМУ ТАК. Гейт идёт первым: нечего спрашивать оператора о действии, которое всё
 * равно откажет право. Подтверждение — после гейта и перед действием: это ровно то, что
 * просил владелец («переспрашивать … и ждёт ответа»). Отказ оператора уходит модели
 * ОТКАЗОМ, а не «сделано» (решение совета 27.11.2026: отказ не проглатывается).
 */
export async function runAgentTool(
  ctx: IpcContext,
  toolId: string,
  args: AgentToolArgs,
  options?: {
    section?: AccessSection | null;
    /** Подмена спрашивающего оператора (тесты). */
    confirm?: (tool: AgentToolDefinition, args: AgentToolArgs) => Promise<boolean>;
  },
): Promise<AgentToolResult> {
  const tool = findAgentTool(toolId);
  if (!tool) return { ok: false, error: agentToolUnknownText(toolId) };
  const runSection = options?.section ?? null;
  // Инструмент другого раздела в этом разделе недоступен: оператор пришёл из своего
  // модуля, и «по этому модулю» — значит по ЕГО модулю.
  if (runSection && tool.section !== '*' && tool.section !== runSection) {
    return { ok: false, error: `инструмент недоступен в этом разделе: ${tool.titleRu}` };
  }
  const section = effectiveToolSection(tool, runSection);
  const gate = await gateAgentTool(ctx, tool, section);
  if (!gate.ok) return gate;
  const approved = await confirmAgentTool(ctx, tool, args ?? {}, options?.confirm);
  if (!approved) {
    return { ok: false, error: AGENT_CONFIRMATION_DECLINED };
  }
  try {
    // Общий инструмент не имеет своего IPC-канала — гейт раздела для него уже проверен
    // выше (тем же `checkSectionAccess`). У инструмента раздела обработчик
    // оборачивается ТЕМ ЖЕ гейтом, что и дверь, — иначе действие из именованного канала
    // прошло бы мимо гейта разделов.
    if (tool.section === '*') {
      return await tool.handler(ctx, args ?? {});
    }
    const wrapped = createSectionIpcGate(ctx).wrap(
      tool.channel ?? '',
      (_event: unknown, payload: AgentToolArgs) => tool.handler(ctx, payload ?? {}),
    );
    return await wrapped({}, args ?? {});
  } catch (e) {
    // Отказ гейта приходит исключением (как в IPC) — текст тот же, гейтовый.
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
