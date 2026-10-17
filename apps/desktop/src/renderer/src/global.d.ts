import type { GelscopeApi } from '../../shared/ipc';

declare global {
  interface Window {
    /** API tipada expuesta por preload (contextBridge). Es lo único que el renderer puede usar. */
    gelscope: GelscopeApi;
  }
}

export {};
