import React from 'react';

// Кнопка «Нейросеть» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { NomenclatureDirectoryPage } from './NomenclatureDirectoryPage.js';
import { SERVICES_PRESET } from './nomenclatureDirectoryPresets.js';

export function ServicesPage(props: {
  onOpen: (id: string) => Promise<void>;
  onOpenNomenclatureCatalog?: () => void;
  onCreateDeferred?: () => void;
  canCreate: boolean;
  canDelete: boolean;
  canViewMasterData: boolean;
}) {
  return (
    <NomenclatureDirectoryPage
      onOpen={props.onOpen}
      {...(props.onOpenNomenclatureCatalog ? { onOpenNomenclatureCatalog: props.onOpenNomenclatureCatalog } : {})}
      {...(props.onCreateDeferred ? { onCreateDeferred: props.onCreateDeferred } : {})}
      canCreate={props.canCreate}
      canView={props.canViewMasterData}
      noAccessText="Недостаточно прав для просмотра услуг."
      {...SERVICES_PRESET}
      // Раздел кнопки «Нейросеть» задаёт сама обёртка раздела («Услуги»): кнопка стоит
      // в тулбаре справочника (`secondaryAction` — тот же тулбар), поэтому на странице она одна.
      secondaryAction={<AiSectionButton section="services" />}
    />
  );
}
