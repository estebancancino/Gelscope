// M1 · cliente de la API de análisis: único punto que habla con la VPS.
// Reintentos con espera creciente sin duplicar (mismo jobId), traducción de problem+json
// a errores con nombre y respeto de Retry-After. Sin autenticación (D-02).
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import {
  GelscopeError,
  ImageTooLargeError,
  InvalidResponseError,
  InvalidSpecError,
  JobConflictError,
  JobExpiredError,
  JobNotFoundError,
  JobNotReadyError,
  ModelServiceError,
  NetworkError,
  ServiceUnavailableError,
  UnsupportedMediaError,
} from '../../shared/errors';
import type {
  AnalysisResult,
  HealthInfo,
  ImageInfo,
  JobAccepted,
  JobMetadata,
  JobStatus,
  ProblemDetails,
  Spec,
  Task,
} from '../../shared/types';
import type { Logger } from '../logger';
import { nullLogger } from '../logger';

export interface ApiClientOptions {
  /** URL base del servidor, p. ej. https://gelscope.example.org (sin /v1). */
  baseUrl: string | (() => string);
  clientVersion?: string;
  /** Reintentos ante errores de red o 502/503/504 (RNF-DIS-02). */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Tiempo máximo por solicitud normal y por subida de imagen. */
  requestTimeoutMs?: number;
  uploadTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
}

type ErrorCtor = new (message?: string, details?: Record<string, unknown>) => GelscopeError;

const PROBLEM_ERRORS: Record<string, ErrorCtor> = {
  image_too_large: ImageTooLargeError,
  unsupported_media: UnsupportedMediaError,
  invalid_spec: InvalidSpecError,
  job_conflict: JobConflictError,
  job_not_found: JobNotFoundError,
  job_not_ready: JobNotReadyError,
  job_expired: JobExpiredError,
  model_error: ModelServiceError,
  service_unavailable: ServiceUnavailableError,
};

/** Respuestas sin problem+json (p. ej. el 413 de Caddy, que responde texto): se traducen por estado HTTP. */
const STATUS_ERRORS: Record<number, ErrorCtor> = {
  409: JobConflictError,
  413: ImageTooLargeError,
  415: UnsupportedMediaError,
  422: InvalidSpecError,
};

const MIME = { tiff: 'image/tiff', png: 'image/png', jpeg: 'image/jpeg' } as const;

const RETRYABLE_STATUS = new Set([502, 503, 504]);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function need(cond: boolean, what: string): asserts cond {
  if (!cond) throw new InvalidResponseError(`Respuesta del servidor no válida: ${what}`);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown, min: number): boolean => Number.isInteger(v) && (v as number) >= min;
const isUnit = (v: unknown): boolean => isNum(v) && v >= 0 && v <= 1;

/** Box del OpenAPI: enteros, x e y ≥ 0, ancho y alto ≥ 1. */
const isBox = (b: unknown): boolean =>
  isObj(b) && isInt(b.x, 0) && isInt(b.y, 0) && isInt(b.width, 1) && isInt(b.height, 1);

const WARNING_CODES = ['no_valid_marker', 'saturated_image', 'blurry_image', 'incomplete_gel'];
const LANE_TYPES = ['marker', 'control', 'sample', 'empty', 'excluded'];
const isStrings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Schema `Spec` del OpenAPI (la spec aplicada que devuelve la API). */
function assertSpec(spec: unknown): void {
  need(isObj(spec), 'appliedSpec');
  need(isUnit(spec.bandThreshold) && isUnit(spec.questionableThreshold), 'appliedSpec.umbrales');
  need(spec.rotationDeg === undefined || (isNum(spec.rotationDeg) && Math.abs(spec.rotationDeg) <= 45), 'appliedSpec.rotationDeg');
  need(spec.crop === undefined || isBox(spec.crop), 'appliedSpec.crop');
  need(spec.noiseZone === undefined || isBox(spec.noiseZone), 'appliedSpec.noiseZone');
  need(spec.laneCount === undefined || (isInt(spec.laneCount, 1) && (spec.laneCount as number) <= 200), 'appliedSpec.laneCount');
  const seps = spec.laneSeparatorsX;
  need(seps === undefined || (Array.isArray(seps) && seps.length <= 200 && seps.every((x) => isInt(x, 0))), 'appliedSpec.laneSeparatorsX');
  const lanes = spec.lanes;
  need(
    lanes === undefined ||
      (Array.isArray(lanes) &&
        lanes.length <= 200 &&
        lanes.every((l) => isObj(l) && isInt(l.index, 1) && LANE_TYPES.includes(l.type as string))),
    'appliedSpec.lanes',
  );
  const m = spec.marker;
  need(
    m === undefined ||
      m === null ||
      (isObj(m) &&
        typeof m.name === 'string' &&
        (m.unit === 'bp' || m.unit === 'kDa') &&
        Array.isArray(m.weights) &&
        m.weights.every((w) => isNum(w) && w > 0)),
    'appliedSpec.marker',
  );
}

/** Valida el resultado contra el esquema `AnalysisResult` del OpenAPI (campos, tipos y límites). */
export function assertAnalysisResult(v: unknown): asserts v is AnalysisResult {
  need(isObj(v), 'resultado');
  need(typeof v.jobId === 'string', 'jobId');
  need(v.task === 'lanes' || v.task === 'full', 'task');
  need(isObj(v.model) && typeof v.model.name === 'string' && typeof v.model.version === 'string', 'model');
  need(isObj(v.image) && isInt(v.image.width, 1) && isInt(v.image.height, 1), 'image');
  assertSpec(v.appliedSpec);
  need(Array.isArray(v.lanes), 'lanes');
  need(Array.isArray(v.warnings), 'warnings');
  for (const w of v.warnings as unknown[]) {
    need(isObj(w) && WARNING_CODES.includes(w.code as string) && typeof w.message === 'string', 'advertencia');
  }
  const sm = v.summary;
  need(
    isObj(sm) &&
      isInt(sm.laneCount, 0) &&
      isInt(sm.bandCount, 0) &&
      isInt(sm.questionableCount, 0) &&
      (sm.markerLaneIndex === undefined || sm.markerLaneIndex === null || isInt(sm.markerLaneIndex, 1)),
    'summary',
  );
  for (const lane of v.lanes as unknown[]) {
    need(isObj(lane), 'carril');
    need(isInt(lane.index, 1) && isBox(lane.box), 'carril.index/box');
    need(LANE_TYPES.includes(lane.type as string), 'carril.type');
    need(['present', 'absent', 'empty', 'excluded'].includes(lane.signal as string), 'carril.signal');
    need(isUnit(lane.confidence) && typeof lane.questionable === 'boolean', 'carril.confidence');
    need(isStrings(lane.reasons) && Array.isArray(lane.bands), 'carril.bands');
    for (const band of lane.bands as unknown[]) {
      need(isObj(band), 'banda');
      need(typeof band.id === 'string' && isBox(band.box), 'banda.id/box');
      need(isNum(band.yCenter) && isUnit(band.confidence), 'banda.yCenter/confidence');
      need(typeof band.questionable === 'boolean' && isStrings(band.reasons), 'banda.questionable');
      const mw = band.molecularWeight;
      need(
        mw === null || (isObj(mw) && isNum(mw.value) && (mw.unit === 'bp' || mw.unit === 'kDa')),
        'banda.molecularWeight',
      );
    }
  }
}

interface Resolved {
  baseUrl: string | (() => string);
  clientVersion: string;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  requestTimeoutMs: number;
  uploadTimeoutMs: number;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  logger: Logger;
}

interface RequestInitEx {
  body?: () => Promise<FormData>;
  timeoutMs?: number;
  jobId?: string;
}

export class ApiClient {
  private readonly o: Resolved;

  constructor(opts: ApiClientOptions) {
    this.o = {
      baseUrl: opts.baseUrl,
      clientVersion: opts.clientVersion ?? '0.1.0',
      maxRetries: opts.maxRetries ?? 4,
      baseDelayMs: opts.baseDelayMs ?? 500,
      maxDelayMs: opts.maxDelayMs ?? 30_000,
      requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
      uploadTimeoutMs: opts.uploadTimeoutMs ?? 300_000,
      fetchImpl: opts.fetchImpl ?? fetch,
      sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      logger: opts.logger ?? nullLogger,
    };
  }

  private url(path: string): string {
    const base = typeof this.o.baseUrl === 'function' ? this.o.baseUrl() : this.o.baseUrl;
    return `${base.replace(/\/+$/, '')}/v1${path}`;
  }

  /** Traduce una respuesta con error (application/problem+json) a un error con nombre. */
  private async toError(res: Response, jobId?: string): Promise<GelscopeError> {
    let problem: Partial<ProblemDetails> = {};
    try {
      problem = (await res.json()) as Partial<ProblemDetails>;
    } catch {
      /* cuerpo vacío o que no es JSON */
    }
    const details = { status: res.status, code: problem.code, jobId: problem.jobId ?? jobId };
    const Ctor = problem.code ? PROBLEM_ERRORS[problem.code] : undefined;
    if (Ctor) return new Ctor(problem.detail || undefined, details);
    if (res.status === 503) return new ServiceUnavailableError(undefined, details);
    const ByStatus = STATUS_ERRORS[res.status];
    if (ByStatus) return new ByStatus(undefined, details);
    return new InvalidResponseError(`El servidor respondió con el estado ${res.status}.`, details);
  }

  private retryDelay(attempt: number, retryAfter: string | null): number {
    const header = retryAfter === null ? NaN : Number(retryAfter);
    if (Number.isFinite(header) && header >= 0) return Math.min(header * 1000, this.o.maxDelayMs);
    return Math.min(this.o.baseDelayMs * 2 ** attempt, this.o.maxDelayMs);
  }

  /**
   * Envía la solicitud con reintentos. Reintenta errores de red y 502/503/504 respetando
   * Retry-After; nunca cambia el jobId, así que el servidor no duplica el trabajo (RNF-DIS-02).
   */
  private async request(method: string, path: string, init: RequestInitEx = {}): Promise<Response> {
    const retries = this.o.maxRetries;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await this.o.fetchImpl(this.url(path), {
          method,
          headers: { Accept: 'application/json, application/problem+json' },
          body: init.body ? await init.body() : undefined,
          signal: AbortSignal.timeout(init.timeoutMs ?? this.o.requestTimeoutMs),
        });
        if (RETRYABLE_STATUS.has(res.status) && attempt < retries) {
          const delay = this.retryDelay(attempt, res.headers.get('retry-after'));
          this.o.logger.warn(`${method} ${path} respondió ${res.status}; reintento ${attempt + 1}`, {
            jobId: init.jobId,
            delayMs: delay,
          });
          await res.arrayBuffer().catch(() => undefined);
          await this.o.sleep(delay);
          continue;
        }
        return res;
      } catch (e) {
        lastError = e;
        if (attempt < retries) {
          const delay = this.retryDelay(attempt, null);
          this.o.logger.warn(`${method} ${path} falló por red; reintento ${attempt + 1}`, {
            jobId: init.jobId,
            delayMs: delay,
            error: e,
          });
          await this.o.sleep(delay);
        }
      }
    }
    throw new NetworkError(undefined, { cause: String((lastError as Error)?.message ?? lastError) });
  }

  private async json<T>(res: Response, jobId?: string): Promise<T> {
    if (!res.ok) throw await this.toError(res, jobId);
    try {
      return (await res.json()) as T;
    } catch {
      throw new InvalidResponseError();
    }
  }

  /** checkHealth (RNF-DIS-02). */
  async checkHealth(): Promise<HealthInfo> {
    const res = await this.request('GET', '/health');
    const h = await this.json<HealthInfo>(res);
    need(isObj(h) && isObj(h.model) && isObj(h.limits) && Array.isArray(h.acceptedFormats), 'health');
    return h;
  }

  /**
   * submitJob (RF-06): crea el trabajo. Repetir con el mismo jobId e imagen no lo duplica (200).
   * `spec` es obligatoria con task = full.
   */
  async submitJob(
    jobId: string,
    task: Task,
    image: ImageInfo,
    metadata?: Partial<JobMetadata>,
    spec?: Spec,
  ): Promise<JobAccepted> {
    if (task === 'full' && !spec) {
      throw new InvalidSpecError('La especificación es obligatoria para el análisis completo.');
    }
    const meta: JobMetadata = {
      imageSha256: image.sha256,
      format: image.format,
      width: image.width,
      height: image.height,
      clientVersion: this.o.clientVersion,
      ...metadata,
    };
    const build = async (): Promise<FormData> => {
      const form = new FormData();
      form.set('jobId', jobId);
      form.set('task', task);
      // metadata y spec van como campos de texto con JSON: un Blob llevaría `filename` y el
      // servidor lo trataría como archivo en vez de campo de formulario.
      form.set('metadata', JSON.stringify(meta));
      if (spec) form.set('spec', JSON.stringify(spec));
      const file = await openAsBlob(image.localPath);
      form.set('image', file.slice(0, file.size, MIME[image.format]), basename(image.localPath));
      return form;
    };
    const res = await this.request('POST', '/jobs', { body: build, timeoutMs: this.o.uploadTimeoutMs, jobId });
    const accepted = await this.json<JobAccepted>(res, jobId);
    need(isObj(accepted) && typeof accepted.jobId === 'string' && typeof accepted.state === 'string', 'JobAccepted');
    this.o.logger.info('trabajo enviado', { jobId, task, status: res.status });
    return accepted;
  }

  /** getJobStatus (RF-07): incluye `retryAfterSeconds` con la cabecera Retry-After. */
  async getJobStatus(jobId: string): Promise<JobStatus> {
    const res = await this.request('GET', `/jobs/${encodeURIComponent(jobId)}`, { jobId });
    const status = await this.json<JobStatus>(res, jobId);
    need(isObj(status) && typeof status.state === 'string' && typeof status.progress === 'number', 'JobStatus');
    const header = res.headers.get('retry-after');
    const ra = header === null ? NaN : Number(header);
    return Number.isFinite(ra) ? { ...status, retryAfterSeconds: ra } : status;
  }

  /** getJobResult (RF-08 a RF-15): resultado validado contra el esquema. */
  async getJobResult(jobId: string): Promise<AnalysisResult> {
    const res = await this.request('GET', `/jobs/${encodeURIComponent(jobId)}/result`, { jobId });
    const body = await this.json<unknown>(res, jobId);
    assertAnalysisResult(body);
    return body;
  }

  /** cancelJob (RF-07, RF-27): idempotente; un 404 equivale a "ya no hay datos remotos". */
  async cancelJob(jobId: string): Promise<void> {
    const res = await this.request('DELETE', `/jobs/${encodeURIComponent(jobId)}`, { jobId });
    if (res.status === 404) return;
    await this.json(res, jobId);
    this.o.logger.info('trabajo cancelado/eliminado en el servidor', { jobId });
  }
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  return new ApiClient(opts);
}
