// Proceso principal de Electron: M1, M3, M4, IPC y logger.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { join } from 'node:path';
import { API_METHODS, ipcChannel, toIpcResult } from '../shared/ipc';
import { createApiClient } from './api-client';
import { createHandlers } from './handlers';
import { createLogger } from './logger';
import { LocalStore } from './m3/store';

async function main(): Promise<void> {
  // Carpeta de datos alternativa (pruebas E2E y uso portátil).
  if (process.env['GELSCOPE_DATA_DIR']) app.setPath('userData', process.env['GELSCOPE_DATA_DIR']);
  await app.whenReady();
  const dataDir = app.getPath('userData');
  const logger = createLogger({ logsDir: join(dataDir, 'logs'), module: 'main' });
  const store = LocalStore.open({ dataDir, logger: logger.child('m3') });
  void store
    .cleanupOrphanImages()
    .catch((e) => logger.warn('limpieza de imágenes huérfanas fallida', { error: e }));
  const api = createApiClient({
    baseUrl: () => store.loadDefaults().apiUrl,
    clientVersion: app.getVersion(),
    logger: logger.child('m1'),
  });
  const handlers = createHandlers({
    store,
    api,
    logger,
    dialogs: {
      async selectImageFile() {
        const r = await dialog.showOpenDialog({
          title: 'Seleccionar imagen de gel',
          properties: ['openFile'],
          filters: [{ name: 'Imágenes de gel', extensions: ['tif', 'tiff', 'png', 'jpg', 'jpeg'] }],
        });
        return r.canceled ? null : r.filePaths[0];
      },
      async selectFolder(title) {
        const r = await dialog.showOpenDialog({
          title: title ?? 'Seleccionar carpeta',
          properties: ['openDirectory', 'createDirectory'],
        });
        return r.canceled ? null : r.filePaths[0];
      },
    },
  });
  for (const name of API_METHODS) {
    ipcMain.handle(ipcChannel(name), (_e, ...args: unknown[]) =>
      toIpcResult(() => (handlers[name] as (...a: unknown[]) => unknown)(...args)),
    );
  }

  const win = new BrowserWindow({
    width: 1366,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    title: 'Gelscope',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(join(__dirname, '../renderer/index.html'));

  app.on('window-all-closed', () => {
    store.close();
    app.quit();
  });
}

main().catch((e) => {
  console.error(e);
  app.exit(1);
});
