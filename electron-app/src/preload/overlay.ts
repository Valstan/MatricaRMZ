import { contextBridge, ipcRenderer } from 'electron';

import type {
  ValentinkiOverlayBounds,
  ValentinkiOverlayMenuToggleKey,
  ValentinkiOverlayWidgetLayout,
} from '@matricarmz/shared';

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
  setMenuOpen: (open: boolean) => {
    ipcRenderer.send('valentinki-overlay:menu-open', open);
  },
  openCalendar: () => {
    ipcRenderer.send('valentinki-overlay:open-calendar');
  },
  setSetting: (key: ValentinkiOverlayMenuToggleKey, value: boolean) => {
    ipcRenderer.send('valentinki-overlay:set-setting', { key, value });
  },
};

contextBridge.exposeInMainWorld('matricaValentinkiOverlay', overlayApi);
