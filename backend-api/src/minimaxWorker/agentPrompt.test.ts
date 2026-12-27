import { describe, expect, it } from 'vitest';

import { ANSWER_CONTRACT, buildAgentSystemPrompt } from './agentPrompt.js';

describe('buildAgentSystemPrompt', () => {
  it('запрещает агенту звать свои инструменты среды', () => {
    const prompt = buildAgentSystemPrompt({
      systemBlocks: [{ type: 'text', text: 'Правила бэкенда' }],
      tools: [
        {
          name: 'advise_engine_data_import',
          description: 'Совет по переносу',
          input_schema: { type: 'object', properties: { disposition: { type: 'string' } }, required: ['disposition'] },
        },
      ],
    });

    expect(prompt).toContain('НЕ вызывай свои инструменты');
    expect(prompt).toContain('только кандидаты для поля tool_use');
    expect(prompt).toContain('advise_engine_data_import');
    expect(prompt).toContain(ANSWER_CONTRACT);
  });
});
