// Integración M1 ↔ API real (FastAPI en un proceso aparte). Se omite si no existe services/api/.venv.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient, type ApiClient } from '../src/main/api-client';
import { validateImage } from '../src/main/m3/images';
import { JobNotFoundError } from '../src/shared/errors';
import type { ImageInfo } from '../src/shared/types';
import { cleanupTmp, tmpDir } from './helpers';

const apiDir = resolve(__dirname, '../../../services/api');
const python = [join(apiDir, '.venv', 'Scripts', 'python.exe'), join(apiDir, '.venv', 'bin', 'python')].find(existsSync);

/** Gel con 4 carriles y 3 bandas por carril (8 bits). */
async function gelPng(path: string): Promise<void> {
  const w = 800;
  const h = 600;
  const px = Buffer.alloc(w * h, 15);
  for (let l = 0; l < 4; l++) {
    const x0 = 80 + l * 170;
    for (let y = 0; y < h; y++) for (let x = x0; x < x0 + 110; x++) px[y * w + x] = 45;
    for (const yc of [150, 300, 450]) for (let y = yc - 4; y <= yc + 4; y++) for (let x = x0; x < x0 + 110; x++) px[y * w + x] = 220;
  }
  await sharp(px, { raw: { width: w, height: h, channels: 1 } }).png().toFile(path);
}

describe.skipIf(!python)('M1 contra la API real', () => {
  let proc: ChildProcess;
  let client: ApiClient;
  let image: ImageInfo;
  let home: string;
  const log: string[] = [];

  beforeAll(async () => {
    const port = await new Promise<number>((res) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => res(p));
      });
    });
    home = tmpDir('api-home-');
    proc = spawn(python!, ['-m', 'uvicorn', 'gelscope_api.main:create_app', '--factory', '--port', String(port)], {
      cwd: apiDir,
      env: { ...process.env, GELSCOPE_HOME: home, PURGE_INTERVAL_SECONDS: '3600' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout?.on('data', (d) => log.push(String(d)));
    proc.stderr?.on('data', (d) => log.push(String(d)));
    client = createApiClient({ baseUrl: `http://127.0.0.1:${port}`, maxRetries: 0 });
    for (let i = 0; i < 100; i++) {
      try {
        await client.checkHealth();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const p = join(tmpDir(), 'gel.png');
    await gelPng(p);
    image = await validateImage(p);
  }, 60_000);

  afterAll(async () => {
    proc?.kill();
    await new Promise((r) => setTimeout(r, 300));
    cleanupTmp();
  });

  async function waitDone(jobId: string) {
    for (let i = 0; i < 150; i++) {
      const s = await client.getJobStatus(jobId);
      if (s.state !== 'queued' && s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('el trabajo no terminó\n' + log.join(''));
  }

  it('health, envío, polling, resultado y borrado remoto (RF-06, RF-07, RF-27)', async () => {
    const health = await client.checkHealth();
    expect(health).toMatchObject({ status: 'ok', model: { loaded: true } });

    const jobId = crypto.randomUUID();
    const spec = {
      bandThreshold: 0.3,
      questionableThreshold: 0.7,
      marker: { name: 'Ejemplo (NO REAL)', unit: 'bp' as const, weights: [10000, 3000, 1000] },
      lanes: [{ index: 1, type: 'marker' as const }],
    };
    const accepted = await client.submitJob(jobId, 'full', image, undefined, spec);
    expect(accepted.jobId).toBe(jobId);
    // reintento idempotente: mismo jobId y misma imagen → no duplica
    expect((await client.submitJob(jobId, 'full', image, undefined, spec)).jobId).toBe(jobId);

    const status = await waitDone(jobId);
    expect(status.state, JSON.stringify(status.error)).toBe('completed');
    const result = await client.getJobResult(jobId);
    expect(result.summary.laneCount).toBe(4);
    expect(result.lanes.map((l) => l.bands.length)).toEqual([3, 3, 3, 3]);
    expect(result.lanes[0].bands[0].molecularWeight?.unit).toBe('bp');

    await client.cancelJob(jobId);
    await client.cancelJob(jobId); // idempotente
    const tmpRoot = join(home, 'tmp');
    // `_uploads` es la carpeta de multipart de la API (D-84): sin carpetas de trabajos ni archivos
    expect((existsSync(tmpRoot) ? readdirSync(tmpRoot) : []).filter((n) => n !== '_uploads')).toEqual([]);
  }, 60_000);

  it('task = lanes con copia sin especificación', async () => {
    const jobId = crypto.randomUUID();
    await client.submitJob(jobId, 'lanes', image);
    expect((await waitDone(jobId)).state).toBe('completed');
    const r = await client.getJobResult(jobId);
    expect(r.task).toBe('lanes');
    expect(r.lanes.every((l) => l.bands.length === 0)).toBe(true);
    await client.cancelJob(jobId);
  }, 60_000);

  it('un trabajo inexistente da JobNotFoundError', async () => {
    await expect(client.getJobStatus(crypto.randomUUID())).rejects.toBeInstanceOf(JobNotFoundError);
  });
});
