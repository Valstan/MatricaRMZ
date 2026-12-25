import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const INSTANCES = src('./PartInstancesPage.tsx');
const LOTS = src('./PartLotsPage.tsx');

describe('PartInstancesPage: экземпляр — ярлык внутри партии', () => {
  it('в карточке экземпляра есть выбор партии своей номенклатуры', () => {
    expect(INSTANCES).toContain('data-part-instance-lot');
    expect(INSTANCES).toContain('lot.nomenclatureId === instance.nomenclatureId');
    expect(INSTANCES).toContain('window.matrica.partInstances.setLot({ instanceId: instance.id, lotId: next })');
  });

  it('карточка партии показывает привязанные экземпляры из реплики', () => {
    expect(LOTS).toContain('data-part-lot-instance');
    expect(LOTS).toContain('window.matrica.partInstances.list({ lotId: props.lotId })');
    expect(LOTS).toContain('partInstanceStatusLabel(instance.status)');
  });
});
