import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Модуль подтверждения тянет Electron ради вещания в окна.
const writeText = vi.fn();
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: { writeText: (text: string) => writeText(text) },
}));

import type { IpcContext } from '../../ipc/ipcContext.js';
import {
  AGENT_CONFIRMATION_DECLINED,
  answerOperatorConfirmation,
  clearPendingConfirmations,
  pendingConfirmations,
  requestOperatorConfirmation,
} from './confirmation.js';
import { agentToolsForSection, effectiveToolSection, runAgentTool } from './agentTools/registry.js';
import { buildAgentSystemPrompt, mcpToolName } from './agentRunner.js';

function ctxStub(): IpcContext {
  return {
    // Права — любые: гейт действия проверяет именно наличие права, а не список.
    currentPermissions: async () => new Proxy({}, { get: () => true }),
    currentViewer: async () => ({ login: '', role: '' }),
    currentActor: async () => 'operator',
    mode: () => ({ mode: 'live' as const }),
    dataDb: () => {
      throw new Error('в тесте базы нет');
    },
  } as unknown as IpcContext;
}

beforeEach(() => {
  writeText.mockClear();
  clearPendingConfirmations();
});

afterEach(() => {
  clearPendingConfirmations();
  vi.useRealTimers();
});

describe('переспрос оператора (окно подтверждения)', () => {
  it('ответ «да» возвращает согласие', async () => {
    const pending = requestOperatorConfirmation({ tool: 'module.copyToClipboard', titleRu: 'Копировать?', bodyRu: 'текст' });
    const [request] = pendingConfirmations();
    expect(request?.id).toBeTruthy();
    expect(answerOperatorConfirmation({ id: request!.id, approved: true })).toBe(true);
    await expect(pending).resolves.toBe(true);
  });

  it('ответ «нет» возвращает отказ', async () => {
    const pending = requestOperatorConfirmation({ tool: 'module.copyToClipboard', titleRu: 'Копировать?', bodyRu: 'текст' });
    const [request] = pendingConfirmations();
    expect(answerOperatorConfirmation({ id: request!.id, approved: false })).toBe(true);
    await expect(pending).resolves.toBe(false);
  });

  it('оператор молчит — действие НЕ выполняется (fail-closed)', async () => {
    vi.useFakeTimers();
    const pending = requestOperatorConfirmation({ tool: 'module.copyToClipboard', titleRu: 'Копировать?', bodyRu: 'текст' });
    vi.advanceTimersByTime(5 * 60_000 + 1000);
    await expect(pending).resolves.toBe(false);
    expect(pendingConfirmations()).toHaveLength(0);
  });

  it('ответ на несуществующий запрос — честный отказ, а не «успех»', () => {
    expect(answerOperatorConfirmation({ id: 'нет-такого', approved: true })).toBe(false);
  });
});

describe('действие с подтверждением', () => {
  it('оператор отказал — действие не выполняется, модель получает отказ', async () => {
    const result = await runAgentTool(ctxStub(), 'module.copyToClipboard', { text: 'номера' }, {
      section: null,
      confirm: async () => false,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain(AGENT_CONFIRMATION_DECLINED);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('оператор согласился — действие выполняется', async () => {
    const result = await runAgentTool(ctxStub(), 'module.copyToClipboard', { text: 'номера' }, {
      section: null,
      confirm: async () => true,
    });
    expect(result.ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith('номера');
  });

  it('действие без подтверждения выполняется сразу', async () => {
    const result = await runAgentTool(ctxStub(), 'module.prepareOutput', { title: 'Список', text: 'строка' }, {
      section: null,
    });
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.summary).toContain('Подготовлено');
  });

  it('инструмент чужого раздела в этом разделе недоступен', async () => {
    const result = await runAgentTool(ctxStub(), 'productionProgram.prepareAddByNumbers', {}, { section: 'warehouse' });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('недоступен в этом разделе');
  });
});

describe('описание доступных действий модуля', () => {
  it('в разделе ПП есть и инструмент ПП, и общие инструменты', () => {
    const ids = agentToolsForSection('production_program').map((tool) => tool.id);
    expect(ids).toContain('productionProgram.prepareAddByNumbers');
    expect(ids).toContain('module.prepareOutput');
    expect(ids).toContain('module.copyToClipboard');
  });

  it('в чужом разделе инструмента ПП нет — а общие есть', () => {
    const ids = agentToolsForSection('warehouse').map((tool) => tool.id);
    expect(ids).not.toContain('productionProgram.prepareAddByNumbers');
    expect(ids).toContain('module.prepareOutput');
  });

  it('общий инструмент выполняется под разделом оператора, свой — под своим', () => {
    const general = agentToolsForSection('warehouse').find((tool) => tool.id === 'module.prepareOutput')!;
    const own = agentToolsForSection('production_program').find(
      (tool) => tool.id === 'productionProgram.prepareAddByNumbers',
    )!;
    expect(effectiveToolSection(general, 'warehouse')).toBe('warehouse');
    expect(effectiveToolSection(own, 'warehouse')).toBe('production_program');
  });

  it('промпт прогона перечисляет действия СВОЕГО раздела и правило подтверждения', () => {
    const prompt = buildAgentSystemPrompt({
      sectionTitle: 'Двигатели',
      actions: [
        { name: 'module.copyToClipboard', descriptionRu: 'Копирует текст.', requiresConfirm: true },
      ],
    });
    expect(prompt).toContain('Двигатели');
    expect(prompt).toContain('module_copyToClipboard');
    expect(prompt).toContain('нужен ответ оператора');
    expect(prompt).toContain('короткий итог');
  });

  it('в промпте имя инструмента — ТАК, как его зовёт рантайм (точка → подчёркивание)', () => {
    // Живой прогон 10.12.2026: реестр отдал `module.prepareOutput`, а рантайм показал
    // модели `module_prepareOutput` (в MCP-имени точка недопустима). Промпт с точкой
    // звал бы несуществующий инструмент.
    expect(mcpToolName('module.prepareOutput')).toBe('module_prepareOutput');
    expect(mcpToolName('productionProgram.prepareAddByNumbers')).toBe(
      'productionProgram_prepareAddByNumbers',
    );
    const prompt = buildAgentSystemPrompt({
      sectionTitle: 'Двигатели',
      actions: [{ name: 'module.prepareOutput', descriptionRu: 'Готовит данные.', requiresConfirm: false }],
    });
    expect(prompt).toContain('module_prepareOutput');
    expect(prompt).not.toContain('module.prepareOutput');
  });

  it('в разделе без действий модель получает честную рамку, а не выдуманные инструменты', () => {
    const prompt = buildAgentSystemPrompt({ sectionTitle: 'Мой круг', actions: [] });
    expect(prompt).toContain('действий программы нет');
    expect(prompt).not.toContain('matrica-actions__');
  });
});
