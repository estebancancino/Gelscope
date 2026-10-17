// Puente seguro: expone al renderer solo la API tipada (contextIsolation: true, nodeIntegration: false).
import { contextBridge, ipcRenderer } from 'electron';
import { API_METHODS, fromIpcResult, ipcChannel, type GelscopeApi, type IpcResult } from '../shared/ipc';

const api = Object.fromEntries(
  API_METHODS.map((name) => [
    name,
    async (...args: unknown[]) =>
      fromIpcResult((await ipcRenderer.invoke(ipcChannel(name), ...args)) as IpcResult<unknown>),
  ]),
) as unknown as GelscopeApi;

contextBridge.exposeInMainWorld('gelscope', api);
