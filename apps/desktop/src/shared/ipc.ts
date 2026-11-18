// Contrato IPC entre el renderer y el proceso principal. El renderer solo conoce esta API tipada
// (expuesta con contextBridge): nunca toca SQLite, el disco ni la red.
import { deserializeError, serializeError, type SerializedError } from './errors';
import type {
  Analysis,
  AnalysisDetail,
  AnalysisFilters,
  AnalysisMeta,
  AnalysisResult,
  AnalysisStatus,
  AnalysisSummary,
  BackupReport,
  Defaults,
  ExportReport,
  ExportRequest,
  HealthInfo,
  ImageInfo,
  JobAccepted,
  JobState,
  JobStatus,
  Page,
  RestoreReport,
  ReviewDecision,
  ReviewDecisionRecord,
  Spec,
  Task,
} from './types';

export interface RecordJobInput {
  jobId: string;
  analysisId: string;
  task: Task;
  state: JobState;
  stage?: string | null;
  errorCode?: string | null;
}

export interface GelscopeApi {
  // Diálogos del sistema (devuelven null si la persona cancela; no es un fallo)
  selectImageFile(): Promise<string | null>;
  selectFolder(title?: string): Promise<string | null>;
  // M1 · API de análisis
  checkHealth(): Promise<HealthInfo>;
  /** Envía la imagen del análisis. Con task = lanes usa la copia reducida; con full, la completa. */
  submitJob(
    jobId: string,
    task: Task,
    analysisId: string,
    spec?: Spec,
  ): Promise<{ accepted: JobAccepted; scale: number }>;
  getJobStatus(jobId: string): Promise<JobStatus>;
  /** `scale` reescala las coordenadas a la imagen original (copia reducida de task = lanes). */
  getJobResult(jobId: string, scale?: number): Promise<AnalysisResult>;
  cancelJob(jobId: string): Promise<void>;
  // M3 · importación y persistencia
  validateImage(path: string): Promise<ImageInfo>;
  importImage(path: string): Promise<ImageInfo>;
  createAnalysis(image: ImageInfo, meta: AnalysisMeta): Promise<Analysis>;
  saveSpec(analysisId: string, spec: Spec, analyst?: string): Promise<{ stale: boolean }>;
  saveResult(analysisId: string, result: AnalysisResult): Promise<{ resultId: number }>;
  saveDecision(decision: ReviewDecision): Promise<{ id: number }>;
  undoLastDecision(analysisId: string, analyst: string): Promise<ReviewDecisionRecord>;
  listAnalyses(filters?: AnalysisFilters, page?: Page): Promise<AnalysisSummary[]>;
  countAnalyses(filters?: AnalysisFilters): Promise<number>;
  getAnalysis(id: string): Promise<AnalysisDetail>;
  deleteAnalysis(id: string): Promise<void>;
  listAnalystNames(prefix: string): Promise<string[]>;
  setStatus(analysisId: string, status: AnalysisStatus): Promise<void>;
  updateNotes(analysisId: string, patch: { description?: string; notes?: string }): Promise<void>;
  recordJob(job: RecordJobInput): Promise<void>;
  backupHistory(dest: string): Promise<BackupReport>;
  restoreHistory(src: string): Promise<RestoreReport>;
  loadDefaults(): Promise<Defaults>;
  saveDefaults(cfg: Defaults): Promise<void>;
  /** Imagen del análisis como data URL PNG de 8 bits (vista previa o miniatura). */
  getImageDataUrl(analysisId: string, kind: 'preview' | 'thumb'): Promise<string>;
  /** Vista previa de una imagen recién importada (solo rutas dentro de la carpeta administrada). */
  getPreviewDataUrl(previewPath: string): Promise<string>;
  // M4 · exportación
  exportAll(req: ExportRequest): Promise<ExportReport>;
}

type MethodMap = { [K in keyof GelscopeApi]: true };
const METHODS: MethodMap = {
  selectImageFile: true,
  selectFolder: true,
  checkHealth: true,
  submitJob: true,
  getJobStatus: true,
  getJobResult: true,
  cancelJob: true,
  validateImage: true,
  importImage: true,
  createAnalysis: true,
  saveSpec: true,
  saveResult: true,
  saveDecision: true,
  undoLastDecision: true,
  listAnalyses: true,
  countAnalyses: true,
  getAnalysis: true,
  deleteAnalysis: true,
  listAnalystNames: true,
  setStatus: true,
  updateNotes: true,
  recordJob: true,
  backupHistory: true,
  restoreHistory: true,
  loadDefaults: true,
  saveDefaults: true,
  getImageDataUrl: true,
  getPreviewDataUrl: true,
  exportAll: true,
};
export const API_METHODS = Object.keys(METHODS) as (keyof GelscopeApi)[];
export const ipcChannel = (method: string): string => `gelscope:${method}`;

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: SerializedError };

/** Ejecuta *fn* y devuelve un resultado serializable (Electron solo transmite el mensaje de un Error). */
export async function toIpcResult<T>(fn: () => Promise<T> | T): Promise<IpcResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return { ok: false, error: serializeError(e) };
  }
}

/** Devuelve el valor o lanza el error con su nombre original. */
export function fromIpcResult<T>(r: IpcResult<T>): T {
  if (r.ok) return r.value;
  throw deserializeError(r.error);
}
