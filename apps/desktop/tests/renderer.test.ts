// M5 · orquestador y geometría del renderer (sin Electron ni red: API tipada simulada).
import { describe, expect, it, vi } from 'vitest';
import { ModelServiceError, NetworkError } from '../src/shared/errors';
import type { GelscopeApi } from '../src/shared/ipc';
import type { AnalysisDetail, JobStatus } from '../src/shared/types';
import {
  addSeparator,
  boxFromPoints,
  clampBox,
  cleanSeparators,
  evenSeparators,
  laneBoxes,
  moveSeparator,
  parseWeights,
  specProblems,
  syncLaneTypes,
  withSeparators,
} from '../src/renderer/src/geometry';
import { userMessage } from '../src/renderer/src/labels';
import { AbortedError, createOrchestrator, reviewProgress } from '../src/renderer/src/orchestrator';
import { makeResult, SPEC } from './helpers';

const JOB = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90';

function detail(status = 'draft' as const): AnalysisDetail {
  return {
    analysis: { id: 'a1', sampleCode: 'M', analyst: 'Ana', createdAt: '2026-10-16T10:00:00Z', status, stale: false },
    image: { localPath: 'x', format: 'png', width: 1000, height: 500, sha256: 'a'.repeat(64), importedAt: '' },
    spec: SPEC,
    decisions: [],
    audit: [],
    exports: [],
    jobs: [],
    pendingCount: 0,
  };
}

function fakeApi(over: Partial<GelscopeApi> = {}) {
  const calls: string[] = [];
  const rec = <K extends keyof GelscopeApi>(name: K, impl: GelscopeApi[K]): GelscopeApi[K] =>
    ((...a: unknown[]) => {
      calls.push(name);
      return (impl as (...x: unknown[]) => unknown)(...a);
    }) as GelscopeApi[K];
  const api = {
    importImage: rec('importImage', async () => detail().image),
    createAnalysis: rec('createAnalysis', async () => detail().analysis),
    getAnalysis: rec('getAnalysis', async () => detail()),
    submitJob: rec('submitJob', async (jobId) => ({ accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 })),
    getJobStatus: rec('getJobStatus', async () => ({ jobId: JOB, state: 'completed', progress: 1, cancellable: false }) as JobStatus),
    getJobResult: rec('getJobResult', async () => makeResult()),
    saveResult: rec('saveResult', async () => ({ resultId: 1 })),
    cancelJob: rec('cancelJob', async () => undefined),
    recordJob: rec('recordJob', async () => undefined),
    setStatus: rec('setStatus', async () => undefined),
    saveDecision: rec('saveDecision', async () => ({ id: 1 })),
    undoLastDecision: rec('undoLastDecision', async () => ({}) as never),
    ...over,
  } as unknown as GelscopeApi;
  return { api, calls };
}

const quick = { sleep: async () => undefined, uuid: () => JOB };

describe('orquestador M5', () => {
  it('startAnalysis importa y crea el análisis (RF-01 a RF-04)', async () => {
    const { api, calls } = fakeApi();
    const r = await createOrchestrator(api, quick).startAnalysis('C:/gel.png', { sampleCode: 'M', analyst: 'Ana' });
    expect(calls).toEqual(['importImage', 'createAnalysis']);
    expect(r.analysis.id).toBe('a1');
  });

  it('runFullAnalysis: envía, consulta, guarda y solo entonces borra la copia remota (RF-27)', async () => {
    const states: JobStatus['state'][] = ['queued', 'running', 'running', 'completed'];
    const { api, calls } = fakeApi({
      getJobStatus: async () => ({ jobId: JOB, state: states.shift()!, progress: 0.5, cancellable: true, retryAfterSeconds: 2 }),
    });
    const seen: string[] = [];
    const sleeps: number[] = [];
    const o = createOrchestrator(api, { ...quick, sleep: async (ms) => void sleeps.push(ms) });
    await o.runFullAnalysis('a1', { onProgress: (s) => seen.push(s.state) });
    expect(seen).toEqual(['queued', 'running', 'running', 'completed']);
    expect(sleeps).toEqual([2000, 2000, 2000]); // respeta Retry-After
    const names = calls.filter((c) => ['submitJob', 'getJobResult', 'saveResult', 'cancelJob'].includes(c));
    expect(names).toEqual(['submitJob', 'getJobResult', 'saveResult', 'cancelJob']);
  });

  it('si no se puede guardar el resultado, no borra la copia remota', async () => {
    const { api, calls } = fakeApi({
      saveResult: async () => {
        throw new Error('disco lleno');
      },
    });
    await expect(createOrchestrator(api, quick).runFullAnalysis('a1')).rejects.toThrow('disco lleno');
    expect(calls).not.toContain('cancelJob');
  });

  it('un trabajo fallido restaura el estado anterior y lanza un error con nombre', async () => {
    const { api, calls } = fakeApi({
      getAnalysis: async () => detail('reviewed' as never),
      getJobStatus: async () => ({ jobId: JOB, state: 'failed', progress: 0.3, cancellable: false, error: { type: 't', title: 't', status: 500, code: 'model_error', detail: 'no se pudo leer' } }),
    });
    const setStatus = vi.fn(async () => undefined);
    api.setStatus = setStatus;
    await expect(createOrchestrator(api, quick).runFullAnalysis('a1')).rejects.toBeInstanceOf(ModelServiceError);
    expect(setStatus).toHaveBeenCalledWith('a1', 'reviewed');
    expect(calls).toContain('recordJob');
  });

  it('un corte de red durante el polling se puede reanudar con el mismo jobId, sin duplicar', async () => {
    let n = 0;
    const { api, calls } = fakeApi({
      getJobStatus: async () => {
        if (++n === 2) throw new NetworkError();
        return { jobId: JOB, state: n > 2 ? 'completed' : 'running', progress: 0.4, cancellable: true };
      },
    });
    const o = createOrchestrator(api, quick);
    let jobId = '';
    await expect(o.runFullAnalysis('a1', { onJob: (j) => (jobId = j) })).rejects.toBeInstanceOf(NetworkError);
    expect(jobId).toBe(JOB);
    await o.runFullAnalysis('a1', { jobId, resume: true });
    expect(calls.filter((c) => c === 'submitJob')).toHaveLength(1);
    expect(calls).toContain('saveResult');
  });

  it('cancelar con AbortSignal detiene el polling (RF-07)', async () => {
    const ctl = new AbortController();
    const { api } = fakeApi({ getJobStatus: async () => ({ jobId: JOB, state: 'running', progress: 0.2, cancellable: true }) });
    const o = createOrchestrator(api, { uuid: () => JOB, sleep: async () => ctl.abort() });
    await expect(o.pollJob(JOB, undefined, ctl.signal)).rejects.toBeInstanceOf(AbortedError);
  });

  it('cancelAnalysis cancela en el servidor y devuelve el estado previo, aunque no haya red', async () => {
    const { api } = fakeApi({
      cancelJob: async () => {
        throw new NetworkError();
      },
    });
    const setStatus = vi.fn(async () => undefined);
    api.setStatus = setStatus;
    const recordJob = vi.fn(async () => undefined);
    api.recordJob = recordJob;
    await createOrchestrator(api, quick).cancelAnalysis('a1', JOB);
    expect(recordJob).toHaveBeenCalledWith(expect.objectContaining({ state: 'cancelled' }));
    expect(setStatus).toHaveBeenCalledWith('a1', 'draft');
  });

  it('requestLaneProposal devuelve separadores y limpia el trabajo remoto (RF-11)', async () => {
    const res = makeResult();
    res.task = 'lanes';
    res.appliedSpec = { ...res.appliedSpec, laneSeparatorsX: [120, 230] };
    const { api, calls } = fakeApi({ getJobResult: async () => res });
    const p = await createOrchestrator(api, quick).requestLaneProposal('a1', SPEC);
    expect(p).toEqual({ separators: [120, 230], laneCount: 3, lanes: [{ index: 1, type: 'marker' }, { index: 2, type: 'sample' }, { index: 3, type: 'sample' }] });
    expect(calls.at(-1)).toBe('cancelJob');
  });

  it('reviewItem y undoLastDecision registran analista y fecha (RF-16)', async () => {
    const { api } = fakeApi();
    const save = vi.fn(async () => ({ id: 1 }));
    api.saveDecision = save;
    const o = createOrchestrator(api, { ...quick, now: () => new Date('2026-10-16T10:00:00Z') });
    await o.reviewItem('a1', 'band:3', 'correct', 'Luis', { molecularWeight: null });
    expect(save).toHaveBeenCalledWith({ itemId: 'band:3', action: 'correct', newValue: { molecularWeight: null }, analyst: 'Luis', decidedAt: '2026-10-16T10:00:00.000Z' });
    const undo = vi.fn(async () => ({}) as never);
    api.undoLastDecision = undo;
    await o.undoLastDecision('a1', 'Luis');
    expect(undo).toHaveBeenCalledWith('a1', 'Luis');
  });
});

describe('reviewProgress', () => {
  it('cuenta elementos señalados y revisados', () => {
    const d = detail();
    const r = makeResult();
    d.result = {
      resultId: 1, jobId: JOB, model: r.model, receivedAt: '', summary: r.summary, warnings: [],
      lanes: r.lanes.map((l, i) => ({
        ...l,
        itemId: `lane:${i}`,
        reviewStatus: l.index === 3 ? 'confirmado' : 'automatico',
        bands: l.bands.map((b, j) => ({ ...b, itemId: `band:${i}${j}`, laneIndex: l.index, reviewStatus: b.questionable ? 'pendiente' : 'automatico' })),
      })),
    };
    expect(reviewProgress(d)).toEqual({ reviewed: 1, total: 2 });
  });
});

describe('geometría de Especificar', () => {
  const region = { x: 0, y: 0, width: 1000, height: 500 };

  it('calcula carriles a partir de los separadores y del recorte', () => {
    const boxes = laneBoxes({ ...SPEC, laneSeparatorsX: [300, 600] }, 1000, 500);
    expect(boxes.map((b) => [b.x, b.width])).toEqual([[0, 300], [300, 300], [600, 400]]);
    const cropped = laneBoxes({ ...SPEC, crop: { x: 100, y: 50, width: 800, height: 400 }, laneSeparatorsX: [500, 20, 5000] }, 1000, 500);
    expect(cropped.map((b) => [b.x, b.width, b.y, b.height])).toEqual([[100, 400, 50, 400], [500, 400, 50, 400]]);
  });

  it('los separadores no se cruzan ni salen de la región', () => {
    expect(moveSeparator([300, 600], 0, 900, region)).toEqual([595, 600]);
    expect(moveSeparator([300, 600], 1, 100, region)).toEqual([300, 305]);
    expect(moveSeparator([300], 0, -50, region)).toEqual([5]);
    expect(cleanSeparators([600, 300, 300, 2, 999], region)).toEqual([300, 600]);
  });

  it('reparte y agrega separadores', () => {
    expect(evenSeparators(4, region)).toEqual([250, 500, 750]);
    expect(evenSeparators(1, region)).toEqual([]);
    expect(addSeparator([], region)).toEqual([500]);
    expect(addSeparator([200], region)).toEqual([200, 600]);
  });

  it('mantiene tipos de carril al cambiar su número', () => {
    const spec = { ...SPEC, lanes: [{ index: 1, type: 'marker' as const }, { index: 2, type: 'control' as const }] };
    expect(syncLaneTypes(spec, 4).map((l) => l.type)).toEqual(['marker', 'control', 'sample', 'sample']);
    const next = withSeparators(spec, [250, 500], 1000, 500);
    expect(next.laneCount).toBe(3);
    expect(next.lanes).toHaveLength(3);
  });

  it('valida pesos, recorte y rotación', () => {
    expect(parseWeights('10000, 5000;3000 1000,5')).toEqual([10000, 5000, 3000, 1000, 5]);
    expect(parseWeights('a, -4, 0')).toEqual([]);
    expect(specProblems({ ...SPEC, crop: { x: 900, y: 0, width: 300, height: 100 } }, 1000, 500)).toContain('El recorte sale de la imagen.');
    expect(specProblems({ ...SPEC, rotationDeg: 60 }, 1000, 500)[0]).toMatch(/rotación/);
    expect(specProblems(SPEC, 1000, 500)).toEqual([]);
    expect(clampBox({ x: -5, y: 10, width: 5000, height: 20 }, 1000, 500)).toEqual({ x: 0, y: 10, width: 1000, height: 20 });
    expect(boxFromPoints({ x: 50, y: 40 }, { x: 10, y: 90 })).toEqual({ x: 10, y: 40, width: 40, height: 50 });
  });
});

describe('mensajes para el usuario', () => {
  it('los errores de Gelscope se muestran tal cual y los demás se explican', () => {
    expect(userMessage(new NetworkError())).toMatch(/conexión/);
    expect(userMessage(new Error('boom'))).toBe('Ocurrió un error inesperado: boom');
    expect(userMessage(new AbortedError())).toBe('La operación fue cancelada.');
    expect(userMessage('x')).toBe('Ocurrió un error inesperado.');
  });
});
