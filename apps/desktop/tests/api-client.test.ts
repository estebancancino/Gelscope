// M1 · cliente API contra un servidor HTTP local que imita docs/openapi.yaml.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from '../src/main/api-client';
import {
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
} from '../src/shared/errors';
import type { ImageInfo } from '../src/shared/types';
import { cleanupTmp, makeResult, tmpDir, writePng } from './helpers';

const JOB = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90';

interface Recorded {
  method: string;
  url: string;
  contentType: string;
  body: Buffer;
}

type Handler = (req: IncomingMessage, res: ServerResponse, rec: Recorded, n: number) => void;

let server: Server;
let baseUrl = '';
let handler: Handler = (_q, res) => res.end();
let recorded: Recorded[] = [];
let image: ImageInfo;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rec: Recorded = {
        method: req.method ?? '',
        url: req.url ?? '',
        contentType: String(req.headers['content-type'] ?? ''),
        body: Buffer.concat(chunks),
      };
      recorded.push(rec);
      handler(req, res, rec, recorded.length);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const p = join(tmpDir(), 'gel.png');
  await writePng(p);
  const { validateImage } = await import('../src/main/m3/images');
  image = await validateImage(p);
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  cleanupTmp();
});

afterEach(() => {
  recorded = [];
  handler = (_q, res) => res.end();
});

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const problem = (res: ServerResponse, status: number, code: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/problem+json', ...headers });
  res.end(JSON.stringify({ type: `https://gelscope/errors/${code}`, title: code, status, code }));
};

function client(extra: Partial<Parameters<typeof createApiClient>[0]> = {}) {
  const sleeps: number[] = [];
  const c = createApiClient({
    baseUrl,
    maxRetries: 3,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { c, sleeps };
}

const SPEC = { bandThreshold: 0.5, questionableThreshold: 0.7 };
const accepted = { jobId: JOB, state: 'queued', queuePosition: 0, expiresAt: '2026-10-16T11:00:00-03:00' };

describe('checkHealth', () => {
  it('lee la salud bajo /v1/health', async () => {
    handler = (_q, res) =>
      json(res, 200, {
        status: 'ok', apiVersion: '1.0.0', model: { name: 'gelscope-classic', version: '0.1.0', loaded: true },
        acceptedFormats: ['image/png'], limits: { maxImageBytes: 52428800, jobTtlSeconds: 3600 }, queue: { pending: 0, running: 0 },
      });
    const h = await client().c.checkHealth();
    expect(h.model.name).toBe('gelscope-classic');
    expect(recorded[0].url).toBe('/v1/health');
  });

  it('conserva status degraded y warning (D-67)', async () => {
    handler = (_q, res) =>
      json(res, 200, {
        status: 'degraded', warning: 'No se pudo cargar el modelo', apiVersion: '1.0.0',
        model: { name: 'gelscope-classic', version: '0.1.0', loaded: true },
        acceptedFormats: ['image/png'], limits: { maxImageBytes: 52428800, jobTtlSeconds: 3600 }, queue: { pending: 0, running: 0 },
      });
    const h = await client().c.checkHealth();
    expect(h.status).toBe('degraded');
    expect(h.warning).toBe('No se pudo cargar el modelo');
  });

  it('503 persistente → ServiceUnavailableError tras los reintentos', async () => {
    handler = (_q, res) => problem(res, 503, 'service_unavailable', { 'retry-after': '3' });
    const { c, sleeps } = client({ maxRetries: 2 });
    await expect(c.checkHealth()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(recorded).toHaveLength(3);
    expect(sleeps).toEqual([3000, 3000]); // respeta Retry-After
  });
});

describe('errores sin problem+json (p. ej. Caddy)', () => {
  it.each([
    [413, ImageTooLargeError],
    [415, UnsupportedMediaError],
    [409, JobConflictError],
    [422, InvalidSpecError],
  ])('el estado %i se traduce a un error con nombre aunque el cuerpo sea texto', async (status, Ctor) => {
    handler = (_q, res) => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end('request body too large');
    };
    await expect(client().c.submitJob(JOB, 'full', image, undefined, SPEC)).rejects.toBeInstanceOf(Ctor);
  });
});

describe('submitJob (RF-06)', () => {
  it('envía multipart con jobId, task, metadata, spec e imagen', async () => {
    handler = (_q, res) => json(res, 202, accepted, { location: `/v1/jobs/${JOB}` });
    const out = await client().c.submitJob(JOB, 'full', image, undefined, SPEC);
    expect(out).toEqual(accepted);
    const rec = recorded[0];
    expect(rec).toMatchObject({ method: 'POST', url: '/v1/jobs' });
    expect(rec.contentType).toMatch(/^multipart\/form-data; boundary=/);
    const text = rec.body.toString('latin1');
    expect(text).toContain(`name="jobId"\r\n\r\n${JOB}`);
    expect(text).toContain('name="task"\r\n\r\nfull');
    expect(text).toContain('name="spec"');
    expect(text).toContain(`"imageSha256":"${image.sha256}"`);
    expect(text).toContain('"format":"png"');
    expect(text).toContain('name="image"; filename="gel.png"');
    expect(text).toContain('Content-Type: image/png');
    expect(text).not.toMatch(/name="(metadata|spec)"; filename/); // son campos, no archivos
    expect(rec.body.length).toBeGreaterThan(image.width); // lleva los bytes de la imagen
  });

  it('task = full exige especificación', async () => {
    await expect(client().c.submitJob(JOB, 'full', image)).rejects.toBeInstanceOf(InvalidSpecError);
    expect(recorded).toHaveLength(0);
  });

  it('task = lanes no necesita especificación', async () => {
    handler = (_q, res) => json(res, 202, accepted);
    await client().c.submitJob(JOB, 'lanes', image);
    expect(recorded[0].body.toString('latin1')).not.toContain('name="spec"');
  });

  it('reintenta tras un corte de red con el mismo jobId, sin duplicar (RNF-DIS-02)', async () => {
    handler = (req, res, _rec, n) => {
      if (n === 1) req.socket.destroy(); // corte de conexión
      else json(res, 200, accepted); // el servidor reconoce el reintento idempotente
    };
    const { c, sleeps } = client();
    const out = await c.submitJob(JOB, 'full', image, undefined, SPEC);
    expect(out.jobId).toBe(JOB);
    expect(recorded).toHaveLength(2);
    for (const r of recorded) expect(r.body.toString('latin1')).toContain(`name="jobId"\r\n\r\n${JOB}`);
    expect(sleeps).toEqual([500]);
  });

  it('crece la espera entre reintentos y termina en NetworkError', async () => {
    const { c, sleeps } = client({ baseUrl: 'http://127.0.0.1:1', maxRetries: 3 });
    await expect(c.checkHealth()).rejects.toBeInstanceOf(NetworkError);
    expect(sleeps).toEqual([500, 1000, 2000]);
  });

  it('reintenta 502/503/504 y luego acepta', async () => {
    handler = (_q, res, _r, n) => (n < 3 ? problem(res, n === 1 ? 502 : 503, 'service_unavailable') : json(res, 202, accepted));
    const { c, sleeps } = client();
    expect((await c.submitJob(JOB, 'full', image, undefined, SPEC)).state).toBe('queued');
    expect(sleeps).toHaveLength(2);
  });

  const cases: [number, string, new (...a: never[]) => Error][] = [
    [413, 'image_too_large', ImageTooLargeError],
    [415, 'unsupported_media', UnsupportedMediaError],
    [422, 'invalid_spec', InvalidSpecError],
    [409, 'job_conflict', JobConflictError],
  ];
  it.each(cases)('traduce %i %s a un error con nombre, sin reintentar', async (status, code, Err) => {
    handler = (_q, res) => problem(res, status, code);
    await expect(client().c.submitJob(JOB, 'full', image, undefined, SPEC)).rejects.toBeInstanceOf(Err);
    expect(recorded).toHaveLength(1);
  });
});

describe('getJobStatus (RF-07)', () => {
  it('devuelve estado, etapa, progreso y Retry-After', async () => {
    handler = (_q, res) =>
      json(res, 200, { jobId: JOB, task: 'full', state: 'running', stage: 'bands', progress: 0.6, cancellable: true }, { 'retry-after': '2' });
    const s = await client().c.getJobStatus(JOB);
    expect(s).toMatchObject({ state: 'running', stage: 'bands', progress: 0.6, retryAfterSeconds: 2 });
    expect(recorded[0].url).toBe(`/v1/jobs/${JOB}`);
  });

  it('404 → JobNotFoundError', async () => {
    handler = (_q, res) => problem(res, 404, 'job_not_found');
    await expect(client().c.getJobStatus(JOB)).rejects.toBeInstanceOf(JobNotFoundError);
  });

  it('respuesta mal formada → InvalidResponseError', async () => {
    handler = (_q, res) => json(res, 200, { jobId: JOB });
    await expect(client().c.getJobStatus(JOB)).rejects.toBeInstanceOf(InvalidResponseError);
  });
});

describe('getJobResult (RF-08 a RF-15)', () => {
  it('valida el resultado contra el esquema', async () => {
    handler = (_q, res) => json(res, 200, makeResult());
    const r = await client().c.getJobResult(JOB);
    expect(r.lanes).toHaveLength(3);
    expect(r.lanes[0].bands[0].molecularWeight).toEqual({ value: 10000, unit: 'bp' });
    expect(recorded[0].url).toBe(`/v1/jobs/${JOB}/result`);
  });

  it('acepta pesos nulos (sin marcador válido)', async () => {
    const res = makeResult();
    res.lanes[0].bands[0].molecularWeight = null;
    handler = (_q, r) => json(r, 200, res);
    expect((await client().c.getJobResult(JOB)).lanes[0].bands[0].molecularWeight).toBeNull();
  });

  it('rechaza resultados que no cumplen el esquema', async () => {
    const bad = makeResult() as unknown as Record<string, unknown>;
    delete bad.lanes;
    const bad2 = makeResult();
    (bad2.lanes[0].bands[0] as unknown as Record<string, unknown>).yCenter = 'arriba';
    const mutate = (fn: (r: ReturnType<typeof makeResult>) => void): unknown => {
      const r = makeResult();
      fn(r);
      return r;
    };
    const rec = (o: unknown): Record<string, unknown> => o as Record<string, unknown>;
    const malos = [
      mutate((r) => { r.appliedSpec = {} as typeof r.appliedSpec; }),
      mutate((r) => { r.appliedSpec.bandThreshold = 1.5; }),
      mutate((r) => { rec(r).summary = {}; }),
      mutate((r) => { rec(r).warnings = [{}]; }),
      mutate((r) => { rec(r).warnings = [{ code: 'otro', message: 'x' }]; }),
      mutate((r) => { r.lanes[0].confidence = 1.2; }),
      mutate((r) => { r.lanes[0].bands[0].confidence = -0.1; }),
      mutate((r) => { r.lanes[0].box.width = 0; }),
      mutate((r) => { r.lanes[0].reasons = [1] as unknown as string[]; }),
    ];
    for (const body of [bad, bad2, ...malos, [], 'x']) {
      handler = (_q, res) => json(res, 200, body);
      await expect(client().c.getJobResult(JOB)).rejects.toBeInstanceOf(InvalidResponseError);
    }
  });

  it('409 → JobNotReadyError, 410 → JobExpiredError, 500 → ModelServiceError', async () => {
    const c = client().c;
    handler = (_q, res) => problem(res, 409, 'job_not_ready');
    await expect(c.getJobResult(JOB)).rejects.toBeInstanceOf(JobNotReadyError);
    handler = (_q, res) => problem(res, 410, 'job_expired');
    await expect(c.getJobResult(JOB)).rejects.toBeInstanceOf(JobExpiredError);
    handler = (_q, res) => problem(res, 500, 'model_error');
    await expect(c.getJobResult(JOB)).rejects.toBeInstanceOf(ModelServiceError);
  });
});

describe('cancelJob (RF-07, RF-27)', () => {
  it('envía DELETE y es idempotente', async () => {
    handler = (_q, res) => json(res, 200, { jobId: JOB, state: 'cancelled', tempDataDeleted: true });
    const c = client().c;
    await c.cancelJob(JOB);
    await c.cancelJob(JOB);
    expect(recorded.map((r) => r.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('un 404 equivale a "ya no hay datos remotos"', async () => {
    handler = (_q, res) => problem(res, 404, 'job_not_found');
    await expect(client().c.cancelJob(JOB)).resolves.toBeUndefined();
  });

  it('sin red → NetworkError', async () => {
    await expect(client({ baseUrl: 'http://127.0.0.1:1', maxRetries: 1 }).c.cancelJob(JOB)).rejects.toBeInstanceOf(NetworkError);
  });
});

describe('URL base configurable', () => {
  it('acepta una función y se actualiza sin recrear el cliente', async () => {
    handler = (_q, res) => json(res, 200, { jobId: JOB, state: 'queued', progress: 0, cancellable: true });
    let url = 'http://127.0.0.1:1';
    const c = createApiClient({ baseUrl: () => url, maxRetries: 0 });
    await expect(c.getJobStatus(JOB)).rejects.toBeInstanceOf(NetworkError);
    url = `${baseUrl}/`; // barra final tolerada
    expect((await c.getJobStatus(JOB)).state).toBe('queued');
  });
});
