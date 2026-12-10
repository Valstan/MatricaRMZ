import React from 'react';
import { Button } from '../components/Button.js';
// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { NomenclatureDirectoryPage } from './NomenclatureDirectoryPage.js';
import { TOOLS_PRESET } from './nomenclatureDirectoryPresets.js';

export function ToolsPage(props: {
  onOpen: (id: string) => Promise<void>;
  onOpenNomenclatureCatalog?: () => void;
  onOpenProperties: () => void;
  canCreate: boolean;
  canDelete: boolean;
}) {
  return (
    <NomenclatureDirectoryPage
      onOpen={props.onOpen}
      {...(props.onOpenNomenclatureCatalog ? { onOpenNomenclatureCatalog: props.onOpenNomenclatureCatalog } : {})}
      canCreate={props.canCreate}
      {...TOOLS_PRESET}
      // Раздел кнопки «Нейросеть» задаёт сама обёртка раздела («Инструменты»): кнопка стоит
      // в тулбаре справочника (`secondaryAction` — тот же тулбар), поэтому на странице она одна.
      secondaryAction={
        <>
          <AiSectionButton section="tools" />
          <Button variant="ghost" onClick={props.onOpenProperties}>
            Справочник свойств
          </Button>
        </>
      }
    />
  );
}
