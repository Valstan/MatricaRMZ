import React from 'react';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { NomenclatureDirectoryPage } from './NomenclatureDirectoryPage.js';
import { PARTS_PRESET } from './nomenclatureDirectoryPresets.js';

export function PartsPage(props: {
  onOpen: (id: string) => Promise<void>;
  onOpenNomenclatureCatalog?: () => void;
  canCreate: boolean;
  canDelete: boolean;
}) {
  return (
    <NomenclatureDirectoryPage
      onOpen={props.onOpen}
      {...(props.onOpenNomenclatureCatalog ? { onOpenNomenclatureCatalog: props.onOpenNomenclatureCatalog } : {})}
      canCreate={props.canCreate}
      {...PARTS_PRESET}
      // Раздел кнопки «Нейросеть» задаёт сама обёртка раздела («Детали»): кнопка стоит
      // в тулбаре справочника (`secondaryAction` — тот же тулбар), поэтому на странице она одна.
      secondaryAction={<AiSectionButton section="parts" />}
    />
  );
}
