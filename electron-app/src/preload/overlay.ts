import { contextBridge, ipcRenderer } from 'electron';

import type { ValentinkiOverlayBounds, ValentinkiOverlayWidgetLayout } from '@matricarmz/shared';

const overlayApi = {
  reportBounds: (bounds: ValentinkiOverlayBounds) => {
    ipcRenderer.send('valentinki-overlay:bounds', bounds);
  },
  commitLayout: (layout: ValentinkiOverlayWidgetLayout) => {
    ipcRenderer.send('valentinki-overlay:layout', layout);
  },
  beginInteraction: () => {
    ipcRenderer.send('valentinki-overlay:interaction', true);
  },
  endInteraction: () => {
    ipcRenderer.send('valentinki-overlay:interaction', false);
  },
  setPointerInside: (inside: boolean) => {
    ipcRenderer.send('valentinki-overlay:pointer-inside', inside);
  },
};

contextBridge.exposeInMainWorld('matricaValentinkiOverlay', overlayApi);
