// Implementación de la API tipada del renderer sobre M1, M3 y M4 (sin dependencias de Electron,
// para poder probarla con Vitest).
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { NotFoundError, ValidationError } from '../shared/errors';
import type { GelscopeApi } from '../shared/ipc';
import { rescaleResult, rescaleSpec } from '../shared/rescale';
import type { ApiClient } from './api-client';
import type { Logger } from './logger';
import { createReducedCopy } from './m3/images';
import type { LocalStore } from './m3/store';
import { exportAll } from './m4/export';

export interface Dialogs {
  selectImageFile(): Promise<string | null>;
  selectFolder(title?: string): Promise<string | null>;
}

export interface HandlerDeps {
  store: LocalStore;
  api: ApiClient;
  dialogs: Dialogs;
  logger: Logger;
}

export function createHandlers({ store, api, dialogs, logger }: HandlerDeps): GelscopeApi {
  const scales = new Map<string, number>();
  const originals = new Map<string, { width: number; height: number }>();
  return {
    selectImageFile: () => dialogs.selectImageFile(),
    selectFolder: (title) => dialogs.selectFolder(title),
    checkHealth: () => api.checkHealth(),

    async submitJob(jobId, task, analysisId, spec) {
      const detail = store.getAnalysis(analysisId);
      let image = detail.image;
      let scale = 1;
      if (task === 'lanes') {
        const reduced = await createReducedCopy(image);
        image = reduced.info;
        scale = reduced.scale;
        scales.set(jobId, scale);
        originals.set(jobId, { width: detail.image.width, height: detail.image.height });
      }
      const useSpec = spec ?? detail.spec;
      if (task === 'full' && !useSpec) throw new ValidationError('Falta la especificación del análisis.');
      // La propuesta de carriles se calcula sobre la copia reducida: la especificación (recorte,
      // zona de ruido, separadores) viaja en coordenadas de esa copia; el resultado se reescala al volver.
      const sentSpec = useSpec && scale !== 1 ? rescaleSpec(useSpec, 1 / scale) : useSpec;
      const accepted = await api.submitJob(jobId, task, image, undefined, sentSpec);
      store.recordJob({ jobId, analysisId, task, state: accepted.state });
      if (task === 'full') store.setStatus(analysisId, 'processing');
      return { accepted, scale };
    },
    getJobStatus: (jobId) => api.getJobStatus(jobId),
    async getJobResult(jobId, scale) {
      const result = await api.getJobResult(jobId);
      return rescaleResult(result, scale ?? scales.get(jobId) ?? 1, originals.get(jobId));
    },
    cancelJob: (jobId) => api.cancelJob(jobId),

    validateImage: (p) => store.validateImage(p),
    importImage: (p) => store.importImage(p),
    createAnalysis: async (image, meta) => store.createAnalysis(image, meta),
    saveSpec: async (id, spec, analyst) => store.saveSpec(id, spec, analyst),
    saveResult: async (id, result) => store.saveResult(id, result),
    saveDecision: async (d) => store.saveDecision(d),
    undoLastDecision: async (id, analyst) => store.undoLastDecision(id, analyst),
    listAnalyses: async (f, p) => store.listAnalyses(f, p),
    countAnalyses: async (f) => store.countAnalyses(f),
    getAnalysis: async (id) => store.getAnalysis(id),
    deleteAnalysis: (id) => store.deleteAnalysis(id),
    listAnalystNames: async (prefix) => store.listAnalystNames(prefix),
    setStatus: async (id, status) => store.setStatus(id, status),
    updateNotes: async (id, patch) => store.updateNotes(id, patch),
    recordJob: async (job) => store.recordJob(job),
    backupHistory: (dest) => store.backupHistory(dest),
    restoreHistory: (src) => store.restoreHistory(src),
    loadDefaults: async () => store.loadDefaults(),
    saveDefaults: async (cfg) => store.saveDefaults(cfg),
    async getImageDataUrl(analysisId, kind) {
      const { image } = store.getAnalysis(analysisId);
      const file = join(dirname(image.localPath), kind === 'thumb' ? 'thumb.png' : 'preview.png');
      try {
        return `data:image/png;base64,${(await readFile(file)).toString('base64')}`;
      } catch {
        logger.warn('no se encontró la vista previa', { analysisId });
        throw new NotFoundError('No se encontró la imagen del análisis.');
      }
    },
    async getPreviewDataUrl(previewPath) {
      // El renderer solo puede leer vistas previas generadas por Gelscope.
      const abs = resolve(previewPath);
      const inside = abs.startsWith(resolve(store.imagesDir) + sep);
      if (!inside || !['preview.png', 'thumb.png'].includes(basename(abs))) {
        throw new ValidationError('Ruta de vista previa no permitida.');
      }
      try {
        return `data:image/png;base64,${(await readFile(abs)).toString('base64')}`;
      } catch {
        throw new NotFoundError('No se encontró la vista previa.');
      }
    },
    exportAll: (req) => exportAll(req, store, logger),
  };
}
