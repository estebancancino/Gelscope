// Proceso principal de Electron: M1, M3, M4, IPC y logger.
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import { join } from 'node:path';
import { API_METHODS, ipcChannel, toIpcResult } from '../shared/ipc';
import { createApiClient } from './api-client';
import { createHandlers } from './handlers';
import { createLogger } from './logger';
import { LocalStore } from './m3/store';

async function main(): Promise<void> {
  // Carpeta de datos alternativa (pruebas E2E y uso portátil).
  if (process.env['GELSCOPE_DATA_DIR']) app.setPath('userData', process.env['GELSCOPE_DATA_DIR']);
  // Una sola instancia por carpeta de datos: dos instancias se pisarían la limpieza de imágenes y la conciliación.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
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
  // Conciliación: lo que quedó «procesando» por un cierre abrupto vuelve a su estado y se cancela en el servidor.
  const stale = store.reconcileInterrupted();
  if (stale.analyses || stale.jobIds.length) logger.warn('conciliación al iniciar', { analyses: stale.analyses, jobs: stale.jobIds.length });
  for (const id of stale.jobIds) {
    void api.cancelJob(id).catch((e) => logger.warn('no se pudo cancelar el trabajo remoto huérfano', { jobId: id, error: e }));
  }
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
  // El renderer no necesita cámara, ubicación, notificaciones ni ningún otro permiso del navegador.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  for (const name of API_METHODS) {
    ipcMain.handle(ipcChannel(name), (e, ...args: unknown[]) => {
      // Solo el marco principal de nuestra ventana puede llamar a la API (no un iframe ni otra página).
      if (e.senderFrame !== e.sender.mainFrame || e.sender !== win.webContents) {
        return toIpcResult(() => {
          throw new Error('Llamada no autorizada.');
        });
      }
      return toIpcResult(() => (handlers[name] as (...a: unknown[]) => unknown)(...args));
    });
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
  const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']; // solo en desarrollo
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(join(__dirname, '../renderer/index.html'));

  app.on('window-all-closed', () => {
    store.close();
    app.quit();
  });
}

main().catch((e) => {
  console.error(e);
  // Sin este aviso la app «no abre» sin explicación (p. ej. base de datos corrupta o migración fallida).
  dialog.showErrorBox('Gelscope no pudo iniciar', e instanceof Error ? e.message : String(e));
  app.exit(1);
});
