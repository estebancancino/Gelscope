// M5 · orquestador del flujo. No guarda ni llama a la red por su cuenta: usa la API tipada
// (que el proceso principal implementa con M1, M3 y M4). Es independiente de React.
import { GelscopeError, ModelServiceError } from '../../shared/errors';
import type { GelscopeApi } from '../../shared/ipc';
import type {
  AnalysisDetail,
  AnalysisMeta,
  AnalysisStatus,
  Defaults,
  ImageInfo,
  JobStatus,
  LaneType,
  ReviewAction,
  Spec,
} from '../../shared/types';
import { applyLabData, type LabData } from './labData';

export interface OrchestratorOptions {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  uuid?: () => string;
  now?: () => Date;
}

export interface RunOptions {
  /** Reutiliza este trabajo (reanudar tras un corte de red) en vez de crear otro. */
  jobId?: string;
  resume?: boolean;
  onProgress?: (s: JobStatus) => void;
  /** Se llama con el jobId ANTES de enviar, para poder cancelar o reintentar aunque el envío falle. */
  onJob?: (jobId: string) => void;
  /** Se llama cuando el servidor ya aceptó el trabajo (desde ahí corresponde reanudar, no reenviar). */
  onSubmitted?: () => void;
  signal?: AbortSignal;
}

export interface LaneProposal {
  separators: number[];
  laneCount: number;
  lanes: { index: number; type: LaneType }[];
}

export class AbortedError extends Error {
  constructor() {
    super('La operación fue cancelada.');
    this.name = 'AbortError';
  }
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new AbortedError());
    }, { once: true });
  });

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'expired']);

export function createOrchestrator(api: GelscopeApi, opts: OrchestratorOptions = {}) {
  const sleep = opts.sleep ?? defaultSleep;
  const uuid = opts.uuid ?? (() => crypto.randomUUID());
  const now = opts.now ?? (() => new Date());
  /** Estado del análisis antes de enviar, para restaurarlo si se cancela o falla. */
  const previousStatus = new Map<string, AnalysisStatus>();
  /** Cancelaciones en curso o ya hechas, por jobId: cancelar dos veces no debe pisar el estado (B-3). */
  const cancellations = new Map<string, Promise<void>>();

  /**
   * startAnalysis (RF-01 a RF-04): valida, importa y crea el análisis. Con `lab` guarda además los datos del
   * laboratorio en la especificación (D-88), sin cambiar la firma de `createAnalysis`.
   */
  async function startAnalysis(source: string | ImageInfo, meta: AnalysisMeta, lab?: LabData) {
    const image = typeof source === 'string' ? await api.importImage(source) : source;
    const analysis = await api.createAnalysis(image, meta);
    if (lab && Object.values(lab).some((v) => v !== undefined)) {
      const { spec } = await api.getAnalysis(analysis.id);
      await api.saveSpec(analysis.id, applyLabData(spec, lab), meta.analyst);
    }
    return { analysis, image };
  }

  /** pollJob (RF-07): consulta respetando Retry-After; cancelable con `signal`. */
  async function pollJob(jobId: string, onProgress?: (s: JobStatus) => void, signal?: AbortSignal): Promise<JobStatus> {
    for (;;) {
      if (signal?.aborted) throw new AbortedError();
      const status = await api.getJobStatus(jobId);
      onProgress?.(status);
      if (TERMINAL.has(status.state)) return status;
      const wait = Math.min(10_000, Math.max(300, (status.retryAfterSeconds ?? 1) * 1000));
      await sleep(wait, signal);
    }
  }

  async function finishFailed(analysisId: string, jobId: string, task: 'lanes' | 'full', status: JobStatus): Promise<never> {
    await api.recordJob({ jobId, analysisId, task, state: status.state, errorCode: status.error?.code ?? null }).catch(() => undefined);
    const prev = previousStatus.get(jobId);
    if (task === 'full' && prev) await api.setStatus(analysisId, prev).catch(() => undefined);
    if (status.state === 'failed') {
      throw new ModelServiceError(status.error?.detail || 'El servidor no pudo procesar la imagen.', { code: status.error?.code, terminal: true });
    }
    throw new GelscopeError(status.state === 'expired' ? 'El trabajo expiró en el servidor.' : 'El trabajo fue cancelado.', { terminal: true });
  }

  /**
   * runFullAnalysis (RF-06, RF-07): envía, hace polling, guarda el resultado y solo entonces borra
   * la copia remota (RF-27). Con `resume` retoma el mismo trabajo sin duplicarlo (RNF-DIS-02).
   */
  async function runFullAnalysis(analysisId: string, o: RunOptions = {}): Promise<AnalysisDetail> {
    const jobId = o.jobId ?? uuid();
    o.onJob?.(jobId); // el llamador conoce el id antes de enviar (M1, M2)
    if (!o.resume) {
      cancellations.delete(jobId); // un envío nuevo con este id reemplaza cualquier cancelación anterior
      if (!previousStatus.has(jobId)) {
        const before = await api.getAnalysis(analysisId);
        previousStatus.set(jobId, before.analysis.status === 'processing' ? 'draft' : before.analysis.status);
      }
      await api.submitJob(jobId, 'full', analysisId); // reintento con el mismo jobId: idempotente (RF-06)
      if (o.signal?.aborted) {
        // Se canceló mientras se subía la imagen: el servidor ya lo aceptó, hay que borrarlo.
        await cancelAnalysis(analysisId, jobId);
        throw new AbortedError();
      }
    }
    o.onSubmitted?.();
    const status = await pollJob(jobId, o.onProgress, o.signal);
    if (status.state !== 'completed') return finishFailed(analysisId, jobId, 'full', status);
    const result = await api.getJobResult(jobId);
    // Se canceló durante la descarga: no se guarda ni se vuelve a Resultados (RF-07).
    if (o.signal?.aborted || cancellations.has(jobId)) {
      await cancelAnalysis(analysisId, jobId);
      throw new AbortedError();
    }
    await api.saveResult(analysisId, result);
    // La copia remota se borra solo después de guardar localmente.
    await api.cancelJob(jobId).catch(() => undefined);
    previousStatus.delete(jobId);
    return api.getAnalysis(analysisId);
  }

  /** requestLaneProposal (RF-08, RF-11): task = lanes sobre la copia reducida. */
  async function requestLaneProposal(analysisId: string, spec: Spec, o: Omit<RunOptions, 'jobId' | 'resume'> = {}): Promise<LaneProposal> {
    const jobId = uuid();
    o.onJob?.(jobId);
    try {
      await api.submitJob(jobId, 'lanes', analysisId, spec);
      if (o.signal?.aborted) throw new AbortedError();
      const status = await pollJob(jobId, o.onProgress, o.signal);
      if (status.state !== 'completed') return await finishFailed(analysisId, jobId, 'lanes', status);
      const result = await api.getJobResult(jobId);
      await api.recordJob({ jobId, analysisId, task: 'lanes', state: 'completed' }).catch(() => undefined);
      const seps = result.appliedSpec.laneSeparatorsX ?? result.lanes.slice(1).map((l) => l.box.x);
      return {
        separators: seps,
        laneCount: result.lanes.length,
        lanes: result.lanes.map((l) => ({ index: l.index, type: l.type })),
      };
    } catch (e) {
      if (e instanceof AbortedError) await api.cancelJob(jobId).catch(() => undefined);
      throw e;
    } finally {
      await api.cancelJob(jobId).catch(() => undefined);
    }
  }

  /** cancelAnalysis (RF-07): cancela en el servidor y deja el análisis como estaba. */
  function cancelAnalysis(analysisId: string, jobId: string): Promise<void> {
    const running = cancellations.get(jobId);
    if (running) return running; // idempotente: la segunda llamada espera a la primera y no hace nada más
    const work = (async () => {
      await api.cancelJob(jobId).catch(() => undefined); // si no hay red, el servidor lo purga solo
      await api.recordJob({ jobId, analysisId, task: 'full', state: 'cancelled' }).catch(() => undefined);
      const prev = previousStatus.get(jobId) ?? 'draft';
      await api.setStatus(analysisId, prev);
      previousStatus.delete(jobId);
    })();
    cancellations.set(jobId, work);
    return work;
  }

  /** reviewItem (RF-16): confirma, descarta o corrige; devuelve el análisis actualizado. */
  async function reviewItem(analysisId: string, itemId: string, action: ReviewAction, analyst: string, value?: unknown): Promise<AnalysisDetail> {
    await api.saveDecision({ itemId, action, newValue: value, analyst, decidedAt: now().toISOString() });
    return api.getAnalysis(analysisId);
  }

  /** undoLastDecision (RF-16). */
  async function undoLastDecision(analysisId: string, analyst: string): Promise<AnalysisDetail> {
    await api.undoLastDecision(analysisId, analyst);
    return api.getAnalysis(analysisId);
  }

  const loadDefaults = (): Promise<Defaults> => api.loadDefaults();
  const saveDefaults = (cfg: Defaults): Promise<void> => api.saveDefaults(cfg);

  return { startAnalysis, pollJob, runFullAnalysis, requestLaneProposal, cancelAnalysis, reviewItem, undoLastDecision, loadDefaults, saveDefaults };
}

export type Orchestrator = ReturnType<typeof createOrchestrator>;

/** Pendientes de revisión y total de elementos señalados, para el contador de RF-16. */
export function reviewProgress(detail: AnalysisDetail): { reviewed: number; total: number } {
  let total = 0;
  let reviewed = 0;
  for (const lane of detail.result?.lanes ?? []) {
    const laneFlagged = lane.reviewStatus !== 'automatico';
    if (laneFlagged) {
      total++;
      if (lane.reviewStatus !== 'pendiente') reviewed++;
    }
    for (const b of lane.bands) {
      if (b.questionable || b.reviewStatus !== 'automatico') {
        total++;
        if (b.reviewStatus !== 'pendiente') reviewed++;
      }
    }
  }
  return { reviewed, total };
}
