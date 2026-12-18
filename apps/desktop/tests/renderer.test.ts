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
  parseNumber,
  parseWeights,
  parseWeightsDetailed,
  specProblems,
  syncLaneTypes,
  withSeparators,
  insecureRemote,
} from '../src/renderer/src/geometry';
import { laneLabel, userMessage } from '../src/renderer/src/labels';
import {
  applyLabData,
  effectiveAnalysisType,
  labProblems,
  markerFromPreset,
  presetsFor,
  pruneLabLanes,
  sampleTypesFor,
  setLaneTarget,
  targetForLane,
  toggleBlank,
  unitFor,
} from '../src/renderer/src/labData';
import { MARKER_PRESETS } from '../src/shared/markers';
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

  it('startAnalysis con datos del laboratorio los guarda en la especificación (D-88)', async () => {
    const saved: unknown[] = [];
    const { api, calls } = fakeApi({ saveSpec: async (_id, spec) => (saved.push(spec), { stale: false }) });
    await createOrchestrator(api, quick).startAnalysis(
      'C:/gel.png',
      { sampleCode: 'M', analyst: 'Ana' },
      { analysisType: 'dna', sampleType: 'pcr', presetId: 'neb_100bp', target: { value: 750, unit: 'bp', tolerancePct: 10 } },
    );
    expect(calls).toEqual(['importImage', 'createAnalysis', 'getAnalysis']);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      analysisType: 'dna',
      sampleType: 'pcr',
      marker: { name: '100 bp DNA Ladder', manufacturer: 'NEB', catalog: 'N3231', unit: 'bp' },
      target: { value: 750, unit: 'bp', tolerancePct: 10 },
    });
  });

  it('startAnalysis sin datos del laboratorio no guarda nada extra', async () => {
    const { api, calls } = fakeApi();
    await createOrchestrator(api, quick).startAnalysis('C:/gel.png', { sampleCode: 'M', analyst: 'Ana' }, {});
    expect(calls).toEqual(['importImage', 'createAnalysis']);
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

describe('orquestador: cancelar y reintentar (M1, M2, M3 de la auditoría)', () => {
  it('el jobId se informa ANTES de enviar, para poder cancelar durante la subida', async () => {
    let resolveSubmit: () => void = () => undefined;
    const order: string[] = [];
    const { api } = fakeApi({
      submitJob: async (jobId) => {
        order.push('submit');
        await new Promise<void>((r) => (resolveSubmit = r));
        return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
      },
    });
    const o = createOrchestrator(api, quick);
    const ctl = new AbortController();
    const p = o.runFullAnalysis('a1', { signal: ctl.signal, onJob: () => order.push('onJob') });
    const rejected = expect(p).rejects.toBeInstanceOf(AbortedError);
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['onJob', 'submit']);
    ctl.abort(); // la persona cancela mientras sube
    resolveSubmit();
    await rejected;
  });

  it('si se cancela durante la subida y el servidor ya lo aceptó, se borra en el servidor y se restaura el estado', async () => {
    let finishSubmit: () => void = () => undefined;
    const { api } = fakeApi({
      submitJob: async (jobId) => {
        await new Promise<void>((r) => (finishSubmit = r));
        return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
      },
    });
    const cancelJob = vi.fn(async () => undefined);
    const setStatus = vi.fn(async () => undefined);
    api.cancelJob = cancelJob;
    api.setStatus = setStatus;
    const ctl = new AbortController();
    const p = createOrchestrator(api, quick).runFullAnalysis('a1', { signal: ctl.signal });
    const done = p.catch((e) => e);
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    finishSubmit();
    expect(await done).toBeInstanceOf(AbortedError);
    expect(cancelJob).toHaveBeenCalledWith(JOB);
    expect(setStatus).toHaveBeenCalledWith('a1', 'draft');
  });

  it('un envío fallido se reintenta con el MISMO jobId (RF-06, RNF-DIS-02)', async () => {
    const sent: string[] = [];
    let fail = true;
    const { api } = fakeApi({
      submitJob: async (jobId) => {
        sent.push(jobId);
        if (fail) throw new NetworkError();
        return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
      },
    });
    let seenId = '';
    const o = createOrchestrator(api, { sleep: async () => undefined }); // uuid real
    await expect(o.runFullAnalysis('a1', { onJob: (id) => (seenId = id) })).rejects.toBeInstanceOf(NetworkError);
    fail = false;
    await o.runFullAnalysis('a1', { jobId: seenId });
    expect(new Set(sent).size).toBe(1);
    expect(sent).toHaveLength(2);
  });

  it('el reintento tras un fallo de envío conserva el estado original del análisis (no queda «processing»)', async () => {
    const { api } = fakeApi({ getAnalysis: async () => detail('reviewed' as never) });
    let n = 0;
    api.submitJob = async (jobId) => {
      if (++n === 1) throw new NetworkError();
      return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
    };
    api.getJobStatus = async () => ({ jobId: JOB, state: 'failed', progress: 0, cancellable: false });
    const setStatus = vi.fn(async () => undefined);
    api.setStatus = setStatus;
    const o = createOrchestrator(api, quick);
    await expect(o.runFullAnalysis('a1', { jobId: JOB })).rejects.toBeInstanceOf(NetworkError);
    await expect(o.runFullAnalysis('a1', { jobId: JOB })).rejects.toBeInstanceOf(ModelServiceError);
    expect(setStatus).toHaveBeenCalledWith('a1', 'reviewed');
  });

  it('un trabajo fallido o expirado produce un error terminal (no se debe reanudar el mismo jobId)', async () => {
    for (const state of ['failed', 'expired'] as const) {
      const { api } = fakeApi({ getJobStatus: async () => ({ jobId: JOB, state, progress: 0, cancellable: false }) });
      const err = await createOrchestrator(api, quick).runFullAnalysis('a1').catch((e) => e);
      expect(err.details.terminal, state).toBe(true);
    }
    // un error de red, en cambio, no es terminal
    const { api } = fakeApi({ getJobStatus: async () => { throw new NetworkError(); } });
    const err = await createOrchestrator(api, quick).runFullAnalysis('a1').catch((e) => e);
    expect(err.details?.terminal).toBeUndefined();
  });

  it('cancelar dos veces (botón + envío que termina después) no pisa el estado previo (B-3)', async () => {
    let finishSubmit: () => void = () => undefined;
    const { api } = fakeApi({
      getAnalysis: async () => detail('reviewed' as never),
      submitJob: async (jobId) => {
        await new Promise<void>((r) => (finishSubmit = r));
        return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
      },
    });
    const statuses: string[] = [];
    api.setStatus = async (_id, st) => void statuses.push(st);
    const cancelJob = vi.fn(async () => undefined);
    api.cancelJob = cancelJob;
    const o = createOrchestrator(api, quick);
    const ctl = new AbortController();
    const run = o.runFullAnalysis('a1', { signal: ctl.signal }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    const byButton = o.cancelAnalysis('a1', JOB); // la persona pulsa «Cancelar» mientras sube
    finishSubmit();
    expect(await run).toBeInstanceOf(AbortedError); // el envío termina y vuelve a cancelar
    await byButton;
    expect(statuses).toEqual(['reviewed']); // una sola restauración, con el estado correcto
    expect(cancelJob).toHaveBeenCalledTimes(1);
  });

  it('cancelar durante la descarga del resultado no lo guarda ni resuelve como éxito (RF-07)', async () => {
    let finishDownload: () => void = () => undefined;
    const { api, calls } = fakeApi({
      getAnalysis: async () => detail('draft' as never),
      getJobResult: async () => {
        await new Promise<void>((r) => (finishDownload = r));
        return makeResult();
      },
    });
    const statuses: string[] = [];
    api.setStatus = async (_id, st) => void statuses.push(st);
    const o = createOrchestrator(api, quick);
    const run = o.runFullAnalysis('a1').catch((e) => e);
    await new Promise((r) => setTimeout(r, 10));
    await o.cancelAnalysis('a1', JOB); // la persona cancela y vuelve a Especificar
    finishDownload();
    expect(await run).toBeInstanceOf(AbortedError);
    expect(calls).not.toContain('saveResult');
    expect(statuses).toEqual(['draft']);
  });

  it('requestLaneProposal: cancelar durante el envío no deja trabajo remoto', async () => {
    const ctl = new AbortController();
    const { api } = fakeApi({
      submitJob: async (jobId) => {
        ctl.abort();
        return { accepted: { jobId, state: 'queued', expiresAt: 'x' }, scale: 1 };
      },
    });
    const cancelJob = vi.fn(async () => undefined);
    api.cancelJob = cancelJob;
    await expect(createOrchestrator(api, quick).requestLaneProposal('a1', SPEC, { signal: ctl.signal })).rejects.toBeInstanceOf(AbortedError);
    expect(cancelJob).toHaveBeenCalledWith(JOB);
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
    expect(parseWeights('10000, 5000;3000 1000.5')).toEqual([10000, 5000, 3000, 1000.5]);
    expect(parseWeights('97,4 66,2 45')).toEqual([97.4, 66.2, 45]); // coma decimal (M5)
    expect(parseWeights('97,4, 66,2, 45')).toEqual([97.4, 66.2, 45]);
    // B-5: lo ambiguo o inválido se informa, no se descarta en silencio
    expect(parseWeightsDetailed('10000,5000,3000')).toEqual({ weights: [], ignored: ['10000,5000,3000'] });
    expect(parseWeightsDetailed('1.500 1000 500')).toEqual({ weights: [1000, 500], ignored: ['1.500'] });
    expect(parseWeightsDetailed('1,500')).toEqual({ weights: [], ignored: ['1,500'] });
    expect(parseWeightsDetailed('1e3 500 0 1 000')).toEqual({ weights: [500, 1], ignored: ['1e3', '0', '000'] });
    expect(parseWeightsDetailed('97,4 66,2 45')).toEqual({ weights: [97.4, 66.2, 45], ignored: [] });
    expect(parseWeightsDetailed('10000, 5000, 3000, 1000')).toEqual({ weights: [10000, 5000, 3000, 1000], ignored: [] });
    expect(parseNumber('1.500')).toBeNull(); // ambiguo: «Corregir» pide aclarar
    expect(parseNumber('1250')).toBe(1250);
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('0')).toBeNull();
    expect(parseNumber('-5')).toBeNull();
    expect(parseNumber('97,4')).toBe(97.4);
    expect(specProblems({ ...SPEC, marker: { name: 'm', unit: 'bp', weights: [100, 200, 50] } }, 1000, 500)).toContain(
      'Los pesos del marcador deben ir de mayor a menor.',
    );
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

describe('insecureRemote (RNF-SEG-01)', () => {
  it('avisa solo de http:// hacia equipos remotos', () => {
    expect(insecureRemote('http://gelscope.example.org')).toBe(true);
    expect(insecureRemote('http://192.168.1.20:8000')).toBe(true);
    expect(insecureRemote('https://gelscope.example.org')).toBe(false);
    expect(insecureRemote('http://localhost:8000')).toBe(false);
    expect(insecureRemote('http://127.0.0.1:8000')).toBe(false);
    expect(insecureRemote('http://[::1]:8000')).toBe(false);
    expect(insecureRemote('')).toBe(false);
  });
});

describe('etiquetas de carril en Resultados', () => {
  const lane = (width: number, reviewStatus: 'automatico' | 'pendiente' = 'automatico') =>
    ({ index: 7, type: 'sample' as const, reviewStatus, box: { x: 0, y: 0, width, height: 500 } });

  it('muestra el texto completo si cabe y solo el número si el carril es angosto', () => {
    expect(laneLabel(lane(400), 20)).toBe('7 · Muestra');
    expect(laneLabel(lane(90), 29)).toBe('7'); // 13 carriles en 2000 px: no se pisan
    expect(laneLabel(lane(90, 'pendiente'), 29)).toBe('7 ?');
  });
});

describe('datos del laboratorio (D-88)', () => {
  it('el tipo de análisis fija la unidad y los orígenes posibles', () => {
    expect(unitFor('dna')).toBe('bp');
    expect(unitFor('protein')).toBe('kDa');
    expect(sampleTypesFor('dna')).toEqual(['pcr', 'adn']);
    expect(sampleTypesFor('protein')).toEqual(['proteina']);
    expect(effectiveAnalysisType({ sampleType: 'proteina' })).toBe('protein');
    expect(effectiveAnalysisType({})).toBeUndefined();
    expect(presetsFor('protein')).toEqual([]);
    expect(presetsFor('dna').map((p) => p.id)).toEqual(['neb_1kb', 'neb_100bp', 'neb_50bp']);
  });

  it('un marcador sin pesos (ficha pendiente) no se puede usar', () => {
    const pending = MARKER_PRESETS.find((p) => !p.weights);
    if (pending) expect(() => markerFromPreset(pending)).toThrow();
    const ok = markerFromPreset(MARKER_PRESETS[0]);
    expect(ok).toMatchObject({ manufacturer: 'NEB', catalog: 'N3232', unit: 'bp' });
    expect(ok.weights).not.toBe(MARKER_PRESETS[0].weights); // copia, no la constante
  });

  it('proteína quita el marcador predeterminado en bp y lleva la banda buscada a kDa', () => {
    const next = applyLabData(SPEC, { sampleType: 'proteina', target: { value: 66.2, unit: 'bp' } });
    expect(next.analysisType).toBe('protein');
    expect(next.marker).toBeUndefined();
    expect(next.target).toEqual({ value: 66.2, unit: 'kDa' });
    expect(labProblems(next)).toEqual([]);
    expect(labProblems({ ...next, marker: SPEC.marker })).toHaveLength(1);
  });

  it('banda buscada por carril y carriles blanco', () => {
    const t = { value: 750, unit: 'bp' as const };
    const per = setLaneTarget(t, 3, 800);
    expect(targetForLane(per, 3)).toBe(800);
    expect(targetForLane(per, 2)).toBe(750);
    expect(setLaneTarget(per, 3, null)).toEqual(t); // volver al general
    expect(setLaneTarget(t, 2, 750)).toEqual(t); // igual al general: no se guarda aparte
    const s1 = toggleBlank(SPEC, 4, true);
    expect(toggleBlank(s1, 2, true).blankLanes).toEqual([2, 4]);
    expect(toggleBlank(s1, 4, false).blankLanes).toBeUndefined();
  });

  it('al quitar carriles se olvidan sus blancos y valores buscados', () => {
    const spec = { ...SPEC, blankLanes: [2, 5], target: { value: 750, unit: 'bp' as const, perLane: [{ index: 5, value: 800 }] } };
    const next = pruneLabLanes(spec, 3);
    expect(next.blankLanes).toEqual([2]);
    expect(next.target).toEqual({ value: 750, unit: 'bp' });
    expect(pruneLabLanes(spec, 6)).toBe(spec); // sin cambios, misma referencia
  });
});
