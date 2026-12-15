import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// СТОРОЖ границы «нейросеть на клиенте» (промт КАРМАНА #176, разрез 2).
//
// Пять правил, каждое — про конкретный способ обойти границу:
//
//  1. Инструмент объявлен только в общем реестре (не в странице, не в отдельном
//     модуле под каждый раздел).
//  2. У каждого инструмента есть право и раздел — иначе действие ушло бы мимо прав.
//  3. Агент не пишет в реплику мимо моста: канал БД — только чтение.
//  4. Канал БД не умеет действий (иначе read-only мост перестал бы быть read-only).
//  5. В реестре нет НИ ОДНОГО собственного текста отказа: отказ говорит гейт
//     программы, а не реестр (иначе у правил появятся две формулировки).
//
// Сторож читает код текстом: правило держится НАПИСАНИЕМ, а не тестом поведения —
// иначе следующая правка тихо вернёт вторую копию правила.

const here = dirname(fileURLToPath(import.meta.url));

function src(rel: string): string {
  return readFileSync(join(here, rel), 'utf8').replace(/\r\n/g, '\n');
}

const REGISTRY = src('agentTools/registry.ts');
const GATE = src('agentTools/gate.ts');
const TYPES = src('agentTools/types.ts');
const AUDIT = src('agentTools/audit.ts');
const PREPARED = src('agentTools/preparedAdd.ts');
const TOOL = src('agentTools/prepareAddByNumbers.ts');
const TOOL_OUTPUT = src('agentTools/prepareOutput.ts');
const TOOL_CLIPBOARD = src('agentTools/copyToClipboard.ts');
const CONFIRMATION = src('confirmation.ts');
const RUNNER = src('agentRunner.ts');
const ACTION_BRIDGE = src('actionBridge.ts');
const DB_BRIDGE = src('dbBridge.ts');
const ENGINE = src('localMiniMaxEngine.ts');
const DB_MCP = src('../../../../resources/local-minimax/matrica-db-mcp.mjs');
const ACTIONS_MCP = src('../../../../resources/local-minimax/matrica-actions-mcp.mjs');
const SECTION_GATE = src('../../ipc/sectionGate.ts');
const SHARED_AUDIT_OBJECT = src('../../../../../shared/src/domain/auditObject.ts');
const SHARED_AUDIT_ACTION = src('../../../../../shared/src/labels/auditAction.ts');
const SHARED_ADD_BY_NUMBERS = src('../../../../../shared/src/domain/productionProgramAddByNumbers.ts');
const DIALOG = src('../../../renderer/src/ui/components/ProductionProgramAddEnginesByNumbersDialog.tsx');
const PAGE = src('../../../renderer/src/ui/pages/ProductionProgramPage.tsx');
const APP = src('../../../renderer/src/ui/App.tsx');
const AI_CHAT = src('../../../renderer/src/ui/components/AiAgentChat.tsx');
const SHARED_AGENT_TOOLS = src('../../../../../shared/src/domain/agentTools.ts');
const SHARED_AI_SECTION_CONTEXT = src('../../../../../shared/src/domain/aiSectionContext.ts');
const AI_SECTION_BUTTON = src('../../../renderer/src/ui/ai/AiSectionButton.tsx');

/** Тексты отказа, которые принадлежат гейтам программы — их в реестре быть не должно. */
const GATE_REFUSAL_TEXTS = [
  'permission denied',
  'нет права',
  'Нет доступа к разделу',
  'view mode',
  'Раздел «',
  'обратитесь к администратору',
];

describe('граница «нейросеть на клиенте» — сторож', () => {
  it('инструмент объявлен только в общем реестре', () => {
    // Реестр — единственное место, где объявляют инструмент: ни в страницах, ни в
    // отдельных модулях «под раздел». Список MCP — тоже из реестра, второй копии нет.
    expect(REGISTRY).toContain('export const AGENT_TOOLS');
    expect(REGISTRY).toContain('agentToolMcpTools');
    expect(ACTIONS_MCP).toContain("type: 'tools'");
    // В MCP-сервере нет СВОЕГО списка инструментов — он спрашивает у приложения.
    expect(ACTIONS_MCP).not.toContain('productionProgram.prepareAddByNumbers');
    // Список инструментов собирается в одном месте: ни в гейте, ни в мосте, ни в
    // обработчике своего списка нет.
    expect(GATE).not.toContain('AGENT_TOOLS');
    expect(ACTION_BRIDGE).not.toContain('AGENT_TOOLS =');
    expect(TOOL).not.toContain('AGENT_TOOLS');
  });

  it('у каждого инструмента есть право и раздел', () => {
    expect(TYPES).toContain('requires: PermissionCode[]');
    expect(TYPES).toContain('section: AgentToolSection');
    expect(TYPES).toContain('level: AgentToolLevel');
    // Право агента = право сессии оператора: своих прав у агента нет.
    expect(REGISTRY).not.toMatch(/agent\.[a-z_]+\s*[:=]\s*'/);
    expect(TOOL).toContain('requires: [PermissionCode.ProductionProgramEdit]');
  });

  it('описание действий раздела — из реестра, а не из промпта руками', () => {
    // Промпт прогона перечисляет действия РЕЕСТРА: список в промпте и список в MCP
    // разошлись бы молча, и модель звала бы несуществующий инструмент.
    expect(RUNNER).toContain('buildAgentSystemPrompt');
    expect(RUNNER).not.toContain('productionProgram.prepareAddByNumbers');
    expect(REGISTRY).toContain('agentToolsForSection');
    expect(ENGINE).toContain('agentToolsForSection');
  });

  it('окно подтверждения — одно на программу, и ответ ведёт действие', () => {
    // Правило «перед ответственным действием спросить оператора» живёт в ОДНОМ месте:
    // в инструментах — только объявление «нужно подтверждение», а сама логика — в гейте.
    expect(TYPES).toContain('confirm?: AgentToolConfirm');
    expect(REGISTRY).toContain('confirmAgentTool');
    expect(CONFIRMATION).toContain('requestOperatorConfirmation');
    // Отказ оператора — отказ, а не «сделано».
    expect(REGISTRY).toContain('AGENT_CONFIRMATION_DECLINED');
    // Подтверждение объявляют те действия, которые ответственны перед оператором.
    expect(TOOL_CLIPBOARD).toContain('confirm:');
    expect(TOOL).toContain('confirm:');
  });

  it('в реестре и в инструментах нет ни одного собственного текста отказа', () => {
    const files = { REGISTRY, GATE, TYPES, AUDIT, PREPARED, TOOL, TOOL_OUTPUT, TOOL_CLIPBOARD };
    for (const [name, text] of Object.entries(files)) {
      for (const phrase of GATE_REFUSAL_TEXTS) {
        expect(text, `${name}: свой текст отказа «${phrase}»`).not.toContain(phrase);
      }
    }
    // Отказы гейта — те же самые, что у дверей программы.
    expect(GATE).toContain('requirePermOrResult');
    expect(GATE).toContain('checkSectionAccess');
    expect(GATE).toContain('viewModeWriteError');
  });

  it('агент не пишет в реплику мимо моста', () => {
    // Мост к базе — только чтение: никаких инструментов записи там нет.
    expect(DB_BRIDGE).toContain('createSqliteReader');
    expect(DB_BRIDGE).not.toContain('runAgentTool');
    expect(DB_BRIDGE).not.toContain('AGENT_TOOLS');
    expect(DB_MCP).not.toContain("type: 'action'");
    expect(DB_MCP).not.toContain('saveRows');
  });

  it('канал БД не умеет действий', () => {
    // Мост БД знает только два типа запроса: список таблиц и чтение.
    expect(DB_BRIDGE).toContain("request.type === 'schema'");
    expect(DB_BRIDGE).toContain("request.type !== 'query'");
    expect(DB_BRIDGE).not.toContain("request.type === 'action'");
    // Действия идут отдельным каналом — отдельный токен, отдельный MCP-сервер.
    expect(ACTION_BRIDGE).toContain("request.type !== 'action'");
    expect(ACTION_BRIDGE).not.toContain('startLocalDbBridge');
    // В конфиге MCP прогона — два сервера: чтение и действия отдельно.
    expect(RUNNER).toContain('matrica-actions');
    expect(RUNNER).toContain('buildMcpConfig(req.dbMcp, req.actionsMcp)');
  });

  it('действие оборачивается тем же гейтом раздела, что и дверь', () => {
    expect(REGISTRY).toContain('createSectionIpcGate(ctx).wrap(');
    expect(REGISTRY).toContain('tool.channel');
    // Гейт разделов умеет проверять доступ ВНЕ IPC — один экспорт наружу.
    expect(SECTION_GATE).toContain('export async function checkSectionAccess');
  });

  it('след агентского действия в журнале: семейство agent.* и актёр-оператор', () => {
    expect(AUDIT).toContain("source: 'agent'");
    expect(TOOL).toContain('agent.production_program.prepare_add_by_numbers');
    expect(SHARED_AUDIT_OBJECT).toContain("['agent.', 'Нейросеть']");
    expect(SHARED_AUDIT_ACTION).toContain('agent.production_program.prepare_add_by_numbers');
    // Аудит — ДО записи: сначала след, потом действие.
    expect(TOOL.indexOf('await auditAgentAction(')).toBeLessThan(
      TOOL.indexOf('rememberPreparedAdd(batch)'),
    );
  });

  it('правило дублей живёт в домене, а не в модалке и не в логике агента', () => {
    expect(SHARED_ADD_BY_NUMBERS).toContain('productionProgramAddByNumbersAlreadyInProgram');
    expect(SHARED_ADD_BY_NUMBERS).toContain('productionProgramAddByNumbersRows');
    // Модалка зовёт домен, а не содержит правило сама.
    expect(DIALOG).toContain('productionProgramAddByNumbersReport');
    expect(DIALOG).toContain('productionProgramAddByNumbersRows');
    expect(DIALOG).not.toContain('productionProgramEngineProblem');
    expect(DIALOG).not.toContain('productionProgramEngineMatch');
    // И действие агента не переписывает правило: оно готовит список, а добавляет
    // оператор через существующее окно.
    expect(TOOL).not.toContain('productionProgramAddByNumbersRows');
  });

  it('кнопка нейросети в ПП: контекст — в тексте вопроса, список — в существующем окне', () => {
    // Кнопка рядом с «Добавить списком» (разрез 3). Разрез 4 перевёл её на ОБЩУЮ
    // кнопку программы (`AiSectionButton`) — второй копии кнопки быть не должно.
    expect(PAGE).toContain('ai-add-by-numbers');
    expect(PAGE).toContain('AiSectionButton');
    // Контекст раздела собирает ДОМЕН, а не страница (иначе у каждого раздела
    // появилась бы своя формулировка).
    expect(SHARED_AGENT_TOOLS).toContain('export function productionProgramAiQuestion');
    expect(SHARED_AI_SECTION_CONTEXT).toContain('productionProgramAiQuestion');
    // Второго чата не заводим: открывается та же вкладка «ИИваныч», текст вопроса
    // ложится в поле ввода.
    expect(APP).toContain('openAiChatWith');
    expect(AI_CHAT).toContain('prefillText');
    // Готовый список открывает СУЩЕСТВУЮЩЕЕ окно «Добавить списком» — не новое.
    expect(PAGE).toContain('agentActions.onPreparedAdd');
    expect(PAGE).toContain('setAddByNumbersOpen(true)');
    // Кнопки нет там, где нет канала действий (планшет: локального модуля нет) —
    // проверка общая для всех разделов.
    expect(AI_SECTION_BUTTON).toContain('useAiToolsAvailable');
  });
});
