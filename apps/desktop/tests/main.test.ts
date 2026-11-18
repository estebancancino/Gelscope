// Logger (RNF-MAN-02), errores con nombre, IPC tipado y manejadores del proceso principal.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiClient } from '../src/main/api-client';
import { createHandlers } from '../src/main/handlers';
import { createLogger, sanitizeValue } from '../src/main/logger';
import {
  deserializeError,
  ExportBlockedError,
  GelscopeError,
  JobExpiredError,
  serializeError,
  StorageError,
} from '../src/shared/errors';
import { API_METHODS, fromIpcResult, toIpcResult } from '../src/shared/ipc';
import { rescaleResult } from '../src/shared/rescale';
import type { ImageInfo } from '../src/shared/types';
import { cleanupTmp, makeResult, openStore, SPEC, tmpDir, writePng } from './helpers';

afterAll(cleanupTmp);

let picked: string | null = null; // lo que «elige» el usuario en el selector simulado

describe('logger (RNF-MAN-02)', () => {
  it('escribe fecha, nivel, módulo e identificador del trabajo', () => {
    const dir = tmpDir();
    const log = createLogger({ logsDir: dir, module: 'm1', now: () => new Date('2026-10-16T12:00:00Z') });
    log.info('trabajo enviado', { jobId: 'abc', task: 'full' });
    log.child('m3').error('fallo');
    const lines = readFileSync(join(dir, 'gelscope-desktop.log'), 'utf8').trimEnd().split('\n');
    expect(lines[0]).toBe('2026-10-16T12:00:00.000Z INFO [m1] job=abc trabajo enviado task="full"');
    expect(lines[1]).toBe('2026-10-16T12:00:00.000Z ERROR [m3] job=- fallo');
  });

  it('nunca incluye la imagen ni su contenido', () => {
    const dir = tmpDir();
    const log = createLogger({ logsDir: dir });
    const secret = Buffer.from('CONTENIDO-DE-LA-IMAGEN');
    log.info('cargada', { bytes: secret, data: `data:image/png;base64,${secret.toString('base64')}`, nested: { b: new Uint8Array([1, 2, 3]) } });
    const text = readFileSync(join(dir, 'gelscope-desktop.log'), 'utf8');
    expect(text).not.toContain('CONTENIDO-DE-LA-IMAGEN');
    expect(text).not.toContain(secret.toString('base64'));
    expect(text).toContain('<binario 22 bytes>');
    expect(sanitizeValue('x'.repeat(1000)) as string).toHaveLength(301);
  });

  it('rota los archivos al superar el tamaño máximo', () => {
    const dir = tmpDir();
    const log = createLogger({ logsDir: dir, maxBytes: 300, maxFiles: 2 });
    for (let i = 0; i < 40; i++) log.info(`mensaje número ${i} con relleno suficiente`);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['gelscope-desktop.log', 'gelscope-desktop.log.1', 'gelscope-desktop.log.2']);
  });

  it('un logger sin permisos no rompe la aplicación', () => {
    const log = createLogger({ logsDir: tmpDir() });
    expect(() => log.warn('ok')).not.toThrow();
  });
});

describe('errores con nombre', () => {
  it('conservan su nombre y detalles al serializarse', () => {
    const e = new JobExpiredError(undefined, { jobId: 'x' });
    expect(e).toBeInstanceOf(GelscopeError);
    expect(e.name).toBe('JobExpiredError');
    const back = deserializeError(serializeError(e));
    expect(back).toBeInstanceOf(JobExpiredError);
    expect((back as GelscopeError).details).toEqual({ jobId: 'x' });
    expect(back.message).toMatch(/expiró/);
  });

  it('un error desconocido mantiene su nombre', () => {
    const e = new RangeError('fuera de rango');
    const back = deserializeError(serializeError(e));
    expect(back.name).toBe('RangeError');
    expect(back.message).toBe('fuera de rango');
  });
});

describe('IPC tipado', () => {
  it('transporta valores y errores con su nombre original', async () => {
    expect(fromIpcResult(await toIpcResult(() => 42))).toBe(42);
    expect(fromIpcResult(await toIpcResult(async () => ({ a: [1] })))).toEqual({ a: [1] });
    const failed = await toIpcResult(() => {
      throw new ExportBlockedError();
    });
    expect(failed.ok).toBe(false);
    expect(() => fromIpcResult(failed)).toThrowError(ExportBlockedError);
    const failedAsync = await toIpcResult(async () => {
      throw new StorageError('disco lleno');
    });
    expect(() => fromIpcResult(failedAsync)).toThrow(/disco lleno/);
  });

  it('el renderer no recibe acceso a SQLite, disco ni red (solo métodos de negocio)', () => {
    const names = API_METHODS as string[];
    expect(names.length).toBeGreaterThan(20);
    for (const forbidden of ['query', 'exec', 'readFile', 'writeFile', 'fetch', 'run', 'prepare']) {
      expect(names).not.toContain(forbidden);
    }
  });
});

describe('manejadores del proceso principal', () => {
  function setup() {
    const store = openStore();
    const submitted: { image: ImageInfo; task: string; spec: unknown }[] = [];
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 });
    api.submitJob = async (jobId, task, image, _m, spec) => {
      submitted.push({ image, task, spec });
      return { jobId, state: 'queued', expiresAt: '2026-10-16T11:00:00-03:00' };
    };
    api.getJobResult = async () => makeResult();
    const handlers = createHandlers({
      store,
      api,
      logger: createLogger({ logsDir: tmpDir() }),
      dialogs: { selectImageFile: async () => picked, selectFolder: async () => picked },
    });
    return { store, handlers, submitted };
  }

  it('implementan todos los métodos de la API tipada', () => {
    const { handlers } = setup();
    expect(Object.keys(handlers).sort()).toEqual([...API_METHODS].sort());
  });

  it('flujo: importar → crear → enviar → guardar resultado → revisar', async () => {
    const { handlers, submitted, store } = setup();
    const src = join(tmpDir(), 'gel.png');
    await writePng(src);
    picked = src;
    await handlers.selectImageFile(); // el selector concede la ruta
    const info = await handlers.importImage(src);
    const analysis = await handlers.createAnalysis(info, { sampleCode: 'M-9', analyst: 'Ana' });
    await handlers.saveSpec(analysis.id, SPEC);
    const jobId = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90';
    const { accepted, scale } = await handlers.submitJob(jobId, 'full', analysis.id);
    expect(accepted.state).toBe('queued');
    expect(scale).toBe(1);
    expect(submitted[0]).toMatchObject({ task: 'full', spec: expect.objectContaining({ bandThreshold: 0.5 }) });
    expect(store.getAnalysis(analysis.id).analysis.status).toBe('processing');
    const result = await handlers.getJobResult(jobId);
    await handlers.saveResult(analysis.id, result);
    const detail = await handlers.getAnalysis(analysis.id);
    expect(detail.analysis.status).toBe('results_pending_review');
    expect(await handlers.countAnalyses()).toBe(1);
    expect((await handlers.listAnalyses())[0].pendingCount).toBe(2);
    const url = await handlers.getImageDataUrl(analysis.id, 'preview');
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    await handlers.deleteAnalysis(analysis.id);
    expect(await handlers.countAnalyses()).toBe(0);
  });

  it('task = lanes envía la copia reducida y reescala las coordenadas a la imagen original', async () => {
    const { handlers, submitted } = setup();
    const src = join(tmpDir(), 'grande.png');
    await sharp({ create: { width: 4096, height: 2048, channels: 3, background: { r: 30, g: 30, b: 30 } } }).png().toFile(src);
    picked = src;
    await handlers.selectImageFile(); // el selector concede la ruta
    const info = await handlers.importImage(src);
    const analysis = await handlers.createAnalysis(info, { sampleCode: 'G', analyst: 'Ana' });
    const jobId = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b91';
    const bigSpec = { ...SPEC, crop: { x: 2000, y: 200, width: 1600, height: 1000 }, noiseZone: { x: 100, y: 100, width: 200, height: 100 }, laneSeparatorsX: [2400, 3000] };
    const { scale } = await handlers.submitJob(jobId, 'lanes', analysis.id, bigSpec);
    expect(scale).toBe(2);
    // A3: el servidor recibe la especificación en coordenadas de la copia reducida (mitad)
    expect(submitted[0].spec).toMatchObject({
      crop: { x: 1000, y: 100, width: 800, height: 500 },
      noiseZone: { x: 50, y: 50, width: 100, height: 50 },
      laneSeparatorsX: [1200, 1500],
    });
    expect(submitted[0].image).toMatchObject({ width: 2048, height: 1024 });
    expect(existsSync(submitted[0].image.localPath)).toBe(true);
    // la API responde en coordenadas de la copia reducida
    const apiResult = makeResult(jobId, { width: 2048, height: 1024 });
    const handlers2 = createHandlers({
      store: openStore(),
      api: Object.assign(createApiClient({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 }), { getJobResult: async () => apiResult }),
      logger: createLogger({ logsDir: tmpDir() }),
      dialogs: { selectImageFile: async () => picked, selectFolder: async () => picked },
    });
    const scaled = await handlers2.getJobResult(jobId, 2);
    expect(scaled.lanes[0].box).toEqual({ x: 20, y: 20, width: 200, height: 560 });
    expect(scaled.image).toEqual({ width: 4096, height: 2048 });
  });
});

describe('rescaleResult', () => {
  it('multiplica cajas, centros, separadores, recorte y zona de ruido', () => {
    const r = makeResult();
    r.appliedSpec = { ...SPEC, laneSeparatorsX: [110, 220], crop: { x: 5, y: 5, width: 100, height: 200 }, noiseZone: { x: 1, y: 2, width: 3, height: 4 } };
    const s = rescaleResult(r, 2);
    expect(s.lanes[1].bands[0].yCenter).toBe(r.lanes[1].bands[0].yCenter * 2);
    expect(s.lanes[0].bands[0].box.width).toBe(160);
    expect(s.appliedSpec.laneSeparatorsX).toEqual([220, 440]);
    expect(s.appliedSpec.crop).toEqual({ x: 10, y: 10, width: 200, height: 400 });
    expect(s.appliedSpec.noiseZone).toEqual({ x: 2, y: 4, width: 6, height: 8 });
    expect(rescaleResult(r, 1)).toBe(r);
  });
});

describe('getPreviewDataUrl', () => {
  it('solo sirve vistas previas dentro de la carpeta administrada', async () => {
    const store = openStore();
    const handlers = createHandlers({
      store,
      api: createApiClient({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 }),
      logger: createLogger({ logsDir: tmpDir() }),
      dialogs: { selectImageFile: async () => picked, selectFolder: async () => picked },
    });
    const src = join(tmpDir(), 'gel.png');
    await writePng(src);
    picked = src;
    await handlers.selectImageFile(); // el selector concede la ruta
    const info = await handlers.importImage(src);
    expect((await handlers.getPreviewDataUrl(info.previewPath!)).startsWith('data:image/png;base64,')).toBe(true);
    await expect(handlers.getPreviewDataUrl(src)).rejects.toThrow(/no permitida/);
    await expect(handlers.getPreviewDataUrl(info.localPath)).rejects.toThrow(/no permitida/);
    await expect(handlers.getPreviewDataUrl(join(store.imagesDir, '..', 'gelscope.db'))).rejects.toThrow(/no permitida/);
  });
});

describe('rutas del renderer (defensa en profundidad)', () => {
  function setup2() {
    const store = openStore();
    const handlers = createHandlers({
      store,
      api: createApiClient({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 }),
      logger: createLogger({ logsDir: tmpDir() }),
      dialogs: { selectImageFile: async () => picked, selectFolder: async () => picked },
    });
    return { store, handlers };
  }

  it('rechaza rutas que no salieron de un selector', async () => {
    const { handlers } = setup2();
    const src = join(tmpDir(), 'gel.png');
    await writePng(src);
    await expect(handlers.importImage(src)).rejects.toThrow(/selector/);
    await expect(handlers.validateImage(src)).rejects.toThrow(/selector/);
    await expect(handlers.backupHistory(tmpDir())).rejects.toThrow(/selector/);
    await expect(handlers.restoreHistory(tmpDir())).rejects.toThrow(/selector/);
    await expect(
      handlers.exportAll({ analysisId: 'x', formats: ['csv'], destFolder: tmpDir() }),
    ).rejects.toThrow(/selector/);
  });

  it('rechaza rutas mal formadas antes de tocar el disco', async () => {
    const { handlers } = setup2();
    for (const bad of ['', 'relativa/gel.png', '/tmp/gel\u0000.png', 42 as unknown as string]) {
      await expect(handlers.importImage(bad)).rejects.toThrow(/no es válida/);
    }
  });

  it('acepta la ruta concedida por el selector y la carpeta de exportación predeterminada', async () => {
    const { handlers, store } = setup2();
    const src = join(tmpDir(), 'gel.png');
    await writePng(src);
    picked = src;
    await handlers.selectImageFile();
    await expect(handlers.importImage(src)).resolves.toBeDefined();
    const dest = tmpDir();
    store.saveDefaults({ ...store.loadDefaults(), exportFolder: dest });
    // la carpeta guardada en Configuración se acepta (pasa la validación y falla después, por el id inexistente)
    await expect(handlers.exportAll({ analysisId: 'no-existe', formats: ['csv'], destFolder: dest })).rejects.not.toThrow(/selector/);
  });
});

describe('resultado de una especificación ya cambiada', () => {
  it('si la spec cambió mientras corría el trabajo, el resultado queda no vigente', async () => {
    const store = openStore();
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 });
    api.submitJob = async (jobId) => ({ jobId, state: 'queued', expiresAt: '2026-10-16T11:00:00-03:00' });
    const handlers = createHandlers({
      store, api, logger: createLogger({ logsDir: tmpDir() }),
      dialogs: { selectImageFile: async () => picked, selectFolder: async () => picked },
    });
    const src = join(tmpDir(), 'gel.png');
    await writePng(src);
    picked = src;
    await handlers.selectImageFile();
    const info = await handlers.importImage(src);
    const a = await handlers.createAnalysis(info, { sampleCode: 'S-1', analyst: 'Ana' });
    await handlers.saveSpec(a.id, SPEC);
    const jobId = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b99';
    await handlers.submitJob(jobId, 'full', a.id);
    await handlers.saveSpec(a.id, { ...SPEC, bandThreshold: 0.9 }); // el analista cambia la spec con el trabajo en curso
    await handlers.saveResult(a.id, makeResult(jobId));
    expect((await handlers.getAnalysis(a.id)).analysis.stale).toBe(true);
    // sin cambios: queda vigente
    const b = await handlers.createAnalysis(info, { sampleCode: 'S-2', analyst: 'Ana' });
    await handlers.saveSpec(b.id, SPEC);
    const job2 = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b98';
    await handlers.submitJob(job2, 'full', b.id);
    await handlers.saveResult(b.id, makeResult(job2));
    expect((await handlers.getAnalysis(b.id)).analysis.stale).toBe(false);
  });
});
