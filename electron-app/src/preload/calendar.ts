import { contextBridge, ipcRenderer } from 'electron';

const calendarApi = {
  close: () => {
    ipcRenderer.send('valentinki-calendar:close');
  },
  resize: (width: number, height: number) => {
    ipcRenderer.send('valentinki-calendar:resize', { width, height });
  },
  print: () => {
    ipcRenderer.send('valentinki-calendar:print');
  },
  saveFile: (payload: {
    defaultName: string;
    content: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => ipcRenderer.invoke('valentinki-calendar:save-file', payload),
};

contextBridge.exposeInMainWorld('matricaValentinkiCalendar', calendarApi);
