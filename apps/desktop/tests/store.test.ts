// M3 · persistencia: migración, transacciones, spec/stale, revisión, historial y respaldo.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS, openDatabase, SCHEMA_VERSION } from '../src/main/db/database';
import { FACTORY_DEFAULTS, LocalStore } from '../src/main/m3/store';
import {
  IncompatibleBackupError,
  NotFoundError,
  NothingToUndoError,
  StorageError,
  ValidationError,
} from '../src/shared/errors';
import { cleanupTmp, makeResult, newAnalysis, openStore, SPEC, tmpDir, writePng } from './helpers';

afterAll(cleanupTmp);

const JOB = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90';
const count = (s: LocalStore, table: string) => (s.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;

describe('base de datos y migración', () => {
  it('la primera migración es docs/gelscope_schema.sql tal cual', () => {
    const docs = readFileSync(join(__dirname, '../../../docs/gelscope_schema.sql'), 'utf8');
    expect(MIGRATIONS[0].sql).toBe(docs);
    expect(SCHEMA_VERSION).toBe(2); // 002: datos del laboratorio (D-89)
  });

  it('activa foreign_keys en cada conexión y crea las carpetas de datos', () => {
    const dir = tmpDir();
    const store = openStore(dir);
    expect(store.db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(store.db.pragma('user_version', { simple: true })).toBe(2);
    for (const sub of ['imagenes', 'exportaciones', 'respaldos', 'logs']) expect(existsSync(join(dir, sub))).toBe(true);
    expect(existsSync(join(dir, 'gelscope.db'))).toBe(true);
    store.close();
    const again = openDatabase(join(dir, 'gelscope.db')); // reabrir no repite la migración
    expect(again.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(again.pragma('user_version', { simple: true })).toBe(2);
    again.close();
  });

  it('rechaza claves foráneas inválidas', () => {
    const s = openStore();
    expect(() => s.db.prepare("INSERT INTO imagen (analisis_id, ruta_local, formato, ancho_px, alto_px, sha256, importada_en) VALUES ('x','r','png',1,1,?, 'ahora')").run('a'.repeat(64))).toThrow(/FOREIGN KEY/);
  });
});

describe('createAnalysis y analistas (RF-04, RF-05)', () => {
  it('exige código de muestra y analista; la fecha es automática', async () => {
    const s = openStore();
    const { image } = await newAnalysis(s);
    expect(() => s.createAnalysis(image, { sampleCode: '  ', analyst: 'Ana' })).toThrow(ValidationError);
    expect(() => s.createAnalysis(image, { sampleCode: 'M1', analyst: '' })).toThrow(ValidationError);
    const a = s.createAnalysis(image, { sampleCode: ' M-77 ', analyst: ' Luis Soto ', description: 'Gel de prueba' });
    expect(a).toMatchObject({ sampleCode: 'M-77', analyst: 'Luis Soto', status: 'draft', stale: false, description: 'Gel de prueba' });
    expect(Date.parse(a.createdAt)).not.toBeNaN();
    expect(a.createdAt).toMatch(/Z$|[+-]\d\d:\d\d$/); // con zona horaria
  });

  it('sugiere analistas sin duplicados, ignorando mayúsculas', async () => {
    const s = openStore();
    await newAnalysis(s, 'A', 'Ana Pérez');
    await newAnalysis(s, 'B', 'ana pérez');
    await newAnalysis(s, 'C', 'Andrés Rojas');
    expect(count(s, 'analista')).toBe(2);
    expect(s.listAnalystNames('an')).toEqual(['Ana Pérez', 'Andrés Rojas']);
    expect(s.listAnalystNames('ANA')).toEqual(['Ana Pérez']);
    expect(s.listAnalystNames('zzz')).toEqual([]);
    expect(s.listAnalystNames('%')).toEqual([]); // los comodines se escapan
  });

  it('rechaza imágenes fuera de la carpeta administrada (RF-03)', async () => {
    const s = openStore();
    const { image } = await newAnalysis(s);
    expect(() => s.createAnalysis({ ...image, localPath: join(tmpDir(), 'x.png') }, { sampleCode: 'X', analyst: 'Y' })).toThrow(StorageError);
  });

  it('copia los valores predeterminados a la especificación, sin referenciarlos (RF-25)', async () => {
    const s = openStore();
    expect(s.loadDefaults()).toEqual(FACTORY_DEFAULTS);
    expect(FACTORY_DEFAULTS.marker.name).toContain('NO REAL');
    const first = await newAnalysis(s, 'A');
    expect(first.analysis.id && s.getAnalysis(first.analysis.id).spec).toMatchObject({ bandThreshold: 0.5, questionableThreshold: 0.7, marker: FACTORY_DEFAULTS.marker });
    s.saveDefaults({ ...s.loadDefaults(), bandThreshold: 0.3, questionableThreshold: 0.6, exportFormats: ['csv'], exportFolder: 'D:/salidas' });
    expect(s.getAnalysis(first.analysis.id).spec.bandThreshold).toBe(0.5); // el análisis previo no cambia
    const second = await newAnalysis(s, 'B');
    expect(s.getAnalysis(second.analysis.id).spec).toMatchObject({ bandThreshold: 0.3, questionableThreshold: 0.6 });
    expect(s.loadDefaults()).toMatchObject({ exportFormats: ['csv'], exportFolder: 'D:/salidas' });
    expect(() => s.saveDefaults({ ...s.loadDefaults(), bandThreshold: 2 })).toThrow(ValidationError);
    expect(() => s.saveDefaults({ ...s.loadDefaults(), apiUrl: 'no-es-url' })).toThrow(ValidationError);
    const base = s.loadDefaults();
    expect(() => s.saveDefaults({ ...base, marker: { ...base.marker, weights: [1000] } })).toThrow(/dos pesos/);
    expect(() => s.saveDefaults({ ...base, marker: { ...base.marker, weights: [1000, -5] } })).toThrow(ValidationError);
    expect(() => s.saveDefaults({ ...base, exportFormats: ['exe' as never] })).toThrow(ValidationError);
  });
});

describe('saveSpec y resultados obsoletos (RF-10, RF-17)', () => {
  it('guarda la especificación completa y la devuelve igual', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    const spec = {
      ...SPEC,
      crop: { x: 10, y: 20, width: 300, height: 200 },
      rotationDeg: 1.5,
      laneCount: 3,
      laneSeparatorsX: [100, 200],
      noiseZone: { x: 5, y: 5, width: 40, height: 30 },
      lanes: [{ index: 1, type: 'marker' as const }, { index: 2, type: 'sample' as const }, { index: 3, type: 'control' as const }],
    };
    expect(s.saveSpec(analysis.id, spec)).toEqual({ stale: false });
    expect(s.getAnalysis(analysis.id).spec).toEqual(spec);
    expect(() => s.saveSpec(analysis.id, { ...spec, bandThreshold: 1.5 })).toThrow(ValidationError);
    expect(() => s.saveSpec('no-existe', spec)).toThrow(NotFoundError);
  });

  it('marca el resultado como obsoleto solo si la especificación cambia', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveSpec(analysis.id, SPEC);
    s.saveResult(analysis.id, makeResult());
    expect(s.getAnalysis(analysis.id).analysis.stale).toBe(false);
    expect(s.saveSpec(analysis.id, SPEC)).toEqual({ stale: false }); // sin cambios
    expect(s.saveSpec(analysis.id, { ...SPEC, bandThreshold: 0.4 })).toEqual({ stale: true });
    const d = s.getAnalysis(analysis.id);
    expect(d.analysis.stale).toBe(true);
    expect(d.audit.map((a) => a.action)).toContain('update_spec');
    s.saveResult(analysis.id, makeResult('11111111-1111-4111-8111-111111111111')); // reprocesar
    expect(s.getAnalysis(analysis.id).analysis.stale).toBe(false);
  });

  it('sin resultados, cambiar la especificación no marca nada', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    expect(s.saveSpec(analysis.id, { ...SPEC, rotationDeg: 2 })).toEqual({ stale: false });
  });
});

describe('datos del laboratorio en la especificación (D-88, D-89)', () => {
  const LAB = {
    ...SPEC,
    rotationDeg: 0,
    marker: { name: '100 bp DNA Ladder', unit: 'bp' as const, weights: [1517, 1200, 1000], manufacturer: 'NEB', catalog: 'N3231', bandMassesNg: [45, 35, 95] },
    lanes: [{ index: 1, type: 'marker' as const }, { index: 2, type: 'sample' as const }, { index: 3, type: 'sample' as const }],
    analysisType: 'dna' as const,
    sampleType: 'pcr' as const,
    target: { value: 750, unit: 'bp' as const, tolerancePct: 10, perLane: [{ index: 3, value: 800 }] },
    blankLanes: [3],
  };

  it('guarda tipo, origen, banda buscada, blancos y fabricante/catálogo, y sobreviven al reabrir', async () => {
    const dir = tmpDir();
    const s = openStore(dir);
    const { analysis } = await newAnalysis(s);
    s.saveSpec(analysis.id, LAB);
    expect(s.getAnalysis(analysis.id).spec).toEqual(LAB);
    s.close();
    const again = openStore(dir);
    expect(again.getAnalysis(analysis.id).spec).toEqual(LAB);
  });

  it('un cambio solo en los datos del laboratorio cuenta como cambio de la especificación', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveSpec(analysis.id, LAB);
    s.saveResult(analysis.id, makeResult());
    expect(s.saveSpec(analysis.id, { ...LAB, blankLanes: [2] })).toEqual({ stale: true });
    expect(s.getAnalysis(analysis.id).spec.blankLanes).toEqual([2]);
    const { blankLanes: _b, target: _t, ...rest } = LAB;
    void _b;
    void _t;
    s.saveSpec(analysis.id, rest);
    const spec = s.getAnalysis(analysis.id).spec;
    expect(spec.blankLanes).toBeUndefined();
    expect(spec.target).toBeUndefined();
  });

  it('un análisis sin datos del laboratorio se lee igual que antes (todo opcional)', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveSpec(analysis.id, SPEC);
    const spec = s.getAnalysis(analysis.id).spec;
    expect(spec).toEqual({ ...SPEC, rotationDeg: 0 });
    expect(spec.marker).not.toHaveProperty('manufacturer');
  });

  it('valida los datos del laboratorio', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    const bad = (patch: object) => () => s.saveSpec(analysis.id, { ...LAB, ...patch } as typeof LAB);
    expect(bad({ sampleType: 'sangre' })).toThrow(ValidationError);
    expect(bad({ analysisType: 'rna' })).toThrow(ValidationError);
    expect(bad({ sampleType: 'proteina', analysisType: 'protein' })).toThrow(/kDa/); // marcador en bp
    expect(bad({ target: { value: 0, unit: 'bp' } })).toThrow(ValidationError);
    expect(bad({ target: { value: 750, unit: 'bp', tolerancePct: 150 } })).toThrow(ValidationError);
    expect(bad({ target: { value: 750, unit: 'bp', perLane: [{ index: 0, value: 1 }] } })).toThrow(ValidationError);
    expect(bad({ blankLanes: [0] })).toThrow(ValidationError);
    expect(bad({ marker: { ...LAB.marker, bandMassesNg: [1] } })).toThrow(ValidationError);
  });

  it('migra una base v1 existente sin perder sus análisis', async () => {
    const dir = tmpDir();
    const s = openStore(dir);
    const { analysis } = await newAnalysis(s);
    s.saveSpec(analysis.id, SPEC);
    // Simula una base creada antes de la migración 002.
    for (const c of ['tipo_analisis', 'tipo_muestra', 'banda_buscada_json', 'carriles_blanco_json']) {
      s.db.exec(`ALTER TABLE especificacion DROP COLUMN ${c}`);
    }
    s.db.pragma('user_version = 1');
    s.close();
    const again = openStore(dir);
    expect(again.db.pragma('user_version', { simple: true })).toBe(2);
    expect(again.getAnalysis(analysis.id).spec).toEqual({ ...SPEC, rotationDeg: 0 });
    again.saveSpec(analysis.id, LAB);
    expect(again.getAnalysis(analysis.id).spec).toEqual(LAB);
  });

  it('repara una base que ya decía versión 2 pero no tiene las columnas (p. ej. creada por otra rama)', async () => {
    const dir = tmpDir();
    const s = openStore(dir);
    const { analysis } = await newAnalysis(s);
    for (const c of ['tipo_analisis', 'tipo_muestra', 'banda_buscada_json', 'carriles_blanco_json']) {
      s.db.exec(`ALTER TABLE especificacion DROP COLUMN ${c}`);
    }
    s.close();
    const again = openStore(dir); // user_version sigue en 2
    again.saveSpec(analysis.id, LAB);
    expect(again.getAnalysis(analysis.id).spec).toEqual(LAB);
  });
});

describe('conciliación al iniciar (cierre abrupto)', () => {
  it('devuelve a su estado los análisis «procesando» y cancela los trabajos no terminales', async () => {
    const s = openStore();
    const fresh = await newAnalysis(s); // sin resultado: vuelve a draft
    s.recordJob({ jobId: JOB, analysisId: fresh.analysis.id, task: 'full', state: 'running', stage: 'bands' });
    s.setStatus(fresh.analysis.id, 'processing');
    const done = await newAnalysis(s); // con resultado vigente: vuelve a su estado de revisión
    s.saveResult(done.analysis.id, makeResult('44444444-4444-4444-8444-444444444444'));
    s.setStatus(done.analysis.id, 'processing');
    const out = s.reconcileInterrupted();
    expect(out).toEqual({ analyses: 2, jobIds: [JOB] });
    expect(s.getAnalysis(fresh.analysis.id).analysis.status).toBe('draft');
    expect(['results_pending_review', 'reviewed']).toContain(s.getAnalysis(done.analysis.id).analysis.status);
    expect(s.reconcileInterrupted()).toEqual({ analyses: 0, jobIds: [] }); // idempotente
  });
});

describe('saveResult transaccional (RF-18, RNF-FIA-01)', () => {
  it('guarda carriles, bandas y estado; getAnalysis los devuelve completos', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.recordJob({ jobId: JOB, analysisId: analysis.id, task: 'full', state: 'running', stage: 'bands' });
    const { resultId } = s.saveResult(analysis.id, makeResult());
    expect(resultId).toBeGreaterThan(0);
    const d = s.getAnalysis(analysis.id);
    expect(d.analysis).toMatchObject({ status: 'results_pending_review', modelVersion: '0.1.0', stale: false });
    expect(d.result!.model).toEqual({ name: 'gelscope-classic', version: '0.1.0' });
    expect(d.result!.lanes.map((l) => l.bands.length)).toEqual([3, 2, 0]);
    expect(d.result!.lanes[1].bands[1]).toMatchObject({ id: 'b-2-2', questionable: true, reviewStatus: 'pendiente', molecularWeight: { value: 4200.5, unit: 'bp' } });
    expect(d.result!.lanes[0].bands[0].molecularWeight).toEqual({ value: 10000, unit: 'bp' });
    // el carril 2 solo está marcado por su banda dudosa: no es un pendiente propio; el carril 3 sí
    expect(d.result!.lanes[1].reviewStatus).toBe('automatico');
    expect(d.result!.lanes[2].reviewStatus).toBe('pendiente');
    expect(d.pendingCount).toBe(2);
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0]).toMatchObject({ jobId: JOB, state: 'completed' });
  });

  it('es idempotente por jobId: repetirlo no duplica', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    const a = s.saveResult(analysis.id, makeResult());
    const b = s.saveResult(analysis.id, makeResult());
    expect(b.resultId).toBe(a.resultId);
    expect(count(s, 'resultado')).toBe(1);
    expect(count(s, 'carril')).toBe(3);
  });

  it('un resultado nuevo reemplaza al vigente', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveResult(analysis.id, makeResult());
    const second = makeResult('22222222-2222-4222-8222-222222222222');
    second.lanes = second.lanes.slice(0, 1);
    s.saveResult(analysis.id, second);
    expect(count(s, 'resultado')).toBe(2);
    expect((s.db.prepare('SELECT COUNT(*) n FROM resultado WHERE vigente = 1').get() as { n: number }).n).toBe(1);
    const d = s.getAnalysis(analysis.id);
    expect(d.result!.jobId).toBe('22222222-2222-4222-8222-222222222222');
    expect(d.result!.lanes).toHaveLength(1);
  });

  it('rechaza resultados con otra imagen, cajas fuera de ella o el trabajo de otro análisis', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    expect(() => s.saveResult(analysis.id, makeResult(undefined, { width: 999, height: 300 }))).toThrow(ValidationError);
    const outside = makeResult();
    outside.lanes[0].box.x = 395; // 395 + 100 > 400
    expect(() => s.saveResult(analysis.id, outside)).toThrow(/cajas/);
    const nan = makeResult();
    nan.lanes[0].bands[0].box.width = Number.NaN;
    expect(() => s.saveResult(analysis.id, nan)).toThrow(ValidationError);
    for (const t of ['resultado', 'carril', 'banda']) expect(count(s, t)).toBe(0);
    // el trabajo es de otro análisis
    const other = await newAnalysis(s);
    s.recordJob({ jobId: JOB, analysisId: other.analysis.id, task: 'full', state: 'running' });
    expect(() => s.saveResult(analysis.id, makeResult(JOB))).toThrow(/otro análisis/);
  });

  it('si algo falla a mitad del guardado, no queda nada a medias', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    const bad = makeResult();
    bad.lanes[1].bands[1].confidence = 7; // viola CHECK (confianza BETWEEN 0 AND 1) tras guardar otras filas
    expect(() => s.saveResult(analysis.id, bad)).toThrow(StorageError);
    for (const t of ['resultado', 'carril', 'banda', 'trabajo']) expect(count(s, t)).toBe(0);
    expect(s.getAnalysis(analysis.id).analysis.status).toBe('draft');
    // y un resultado bueno posterior se guarda sin problemas
    expect(() => s.saveResult(analysis.id, makeResult())).not.toThrow();
  });

  it('un resultado previo vigente sobrevive si el reemplazo falla', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveResult(analysis.id, makeResult());
    const bad = makeResult('33333333-3333-4333-8333-333333333333');
    bad.lanes[0].confidence = -1;
    expect(() => s.saveResult(analysis.id, bad)).toThrow(StorageError);
    expect(s.getAnalysis(analysis.id).result!.jobId).toBe(JOB);
  });

  it('solo acepta resultados completos', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    expect(() => s.saveResult(analysis.id, { ...makeResult(), task: 'lanes' })).toThrow(ValidationError);
  });

  it('una interrupción a mitad de transacción no confirma registros parciales', async () => {
    const dir = tmpDir();
    const s = openStore(dir);
    const { analysis } = await newAnalysis(s);
    // Simula un cierre inesperado: abre la transacción, escribe y no confirma.
    s.db.exec('BEGIN');
    s.db.prepare("INSERT INTO trabajo (id, analisis_id, tarea, estado, enviado_en) VALUES ('t1', ?, 'full', 'running', 'x')").run(analysis.id);
    s.db.close(); // la conexión se cierra sin COMMIT
    const reopened = LocalStore.open({ dataDir: dir });
    expect(count(reopened, 'trabajo')).toBe(0);
    expect(reopened.getAnalysis(analysis.id).analysis.id).toBe(analysis.id);
  });
});

describe('revisión (RF-16)', () => {
  async function withResult() {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveResult(analysis.id, makeResult());
    const d = s.getAnalysis(analysis.id);
    return { s, id: analysis.id, band: d.result!.lanes[1].bands[1], lane3: d.result!.lanes[2] };
  }

  it('confirmar, descartar y corregir guardan analista, fecha y auditoría', async () => {
    const { s, id, band, lane3 } = await withResult();
    const when = '2026-10-16T10:30:00.000Z';
    s.saveDecision({ itemId: band.itemId, action: 'correct', newValue: { molecularWeight: { value: 4000, unit: 'bp' } }, analyst: 'Luis Soto', decidedAt: when });
    s.saveDecision({ itemId: lane3.itemId, action: 'discard', analyst: 'Luis Soto', decidedAt: when });
    const d = s.getAnalysis(id);
    const b = d.result!.lanes[1].bands[1];
    expect(b).toMatchObject({ reviewStatus: 'corregido', molecularWeight: { value: 4000, unit: 'bp' } });
    expect(b.decision).toMatchObject({ action: 'correct', analyst: 'Luis Soto', decidedAt: when, oldValue: { molecularWeight: { value: 4200.5, unit: 'bp' } } });
    expect(d.result!.lanes[2].reviewStatus).toBe('descartado');
    expect(d.pendingCount).toBe(0);
    expect(d.analysis.status).toBe('reviewed');
    const audit = d.audit.filter((a) => a.action.startsWith('review_'));
    expect(audit.map((a) => [a.action, a.analyst])).toEqual([['review_correct', 'Luis Soto'], ['review_discard', 'Luis Soto']]);
    expect(audit[0].at).toBeTruthy();
  });

  it('deshacer restaura el valor y el estado, y registra la auditoría', async () => {
    const { s, id, band } = await withResult();
    s.saveDecision({ itemId: band.itemId, action: 'correct', newValue: { molecularWeight: null }, analyst: 'Luis', decidedAt: new Date().toISOString() });
    expect(s.getAnalysis(id).result!.lanes[1].bands[1].molecularWeight).toBeNull();
    const undone = s.undoLastDecision(id, 'Luis');
    expect(undone.undone).toBe(true);
    const d = s.getAnalysis(id);
    expect(d.result!.lanes[1].bands[1]).toMatchObject({ reviewStatus: 'pendiente', molecularWeight: { value: 4200.5, unit: 'bp' } });
    expect(d.result!.lanes[1].bands[1].decision).toBeUndefined();
    expect(d.audit.map((a) => a.action)).toContain('undo_decision');
    expect(d.pendingCount).toBe(2);
    expect(() => s.undoLastDecision(id, 'Luis')).toThrow(NothingToUndoError);
  });

  it('deshace solo la última decisión, en orden', async () => {
    const { s, id, band, lane3 } = await withResult();
    const now = new Date().toISOString();
    s.saveDecision({ itemId: band.itemId, action: 'confirm', analyst: 'A', decidedAt: now });
    s.saveDecision({ itemId: lane3.itemId, action: 'confirm', analyst: 'A', decidedAt: now });
    expect(s.getAnalysis(id).analysis.status).toBe('reviewed');
    s.undoLastDecision(id, 'A');
    let d = s.getAnalysis(id);
    expect(d.result!.lanes[2].reviewStatus).toBe('pendiente');
    expect(d.result!.lanes[1].bands[1].reviewStatus).toBe('confirmado');
    expect(d.analysis.status).toBe('results_pending_review');
    s.undoLastDecision(id, 'A');
    d = s.getAnalysis(id);
    expect(d.result!.lanes[1].bands[1].reviewStatus).toBe('pendiente');
  });

  it('corrige el tipo de un carril y valida entradas', async () => {
    const { s, id, lane3 } = await withResult();
    const now = new Date().toISOString();
    s.saveDecision({ itemId: lane3.itemId, action: 'correct', newValue: { type: 'empty' }, analyst: 'A', decidedAt: now });
    expect(s.getAnalysis(id).result!.lanes[2]).toMatchObject({ type: 'empty', reviewStatus: 'corregido' });
    s.undoLastDecision(id, 'A');
    expect(s.getAnalysis(id).result!.lanes[2].type).toBe('sample');
    expect(() => s.saveDecision({ itemId: lane3.itemId, action: 'correct', newValue: { type: 'raro' }, analyst: 'A', decidedAt: now })).toThrow(ValidationError);
    expect(() => s.saveDecision({ itemId: 'band:99999', action: 'confirm', analyst: 'A', decidedAt: now })).toThrow(NotFoundError);
    expect(() => s.saveDecision({ itemId: 'otra-cosa', action: 'confirm', analyst: 'A', decidedAt: now })).toThrow(ValidationError);
    expect(() => s.saveDecision({ itemId: lane3.itemId, action: 'confirm', analyst: ' ', decidedAt: now })).toThrow(ValidationError);
  });

  it('una decisión sobre un análisis exportado lo devuelve a revisión', async () => {
    const { s, id, band } = await withResult();
    s.recordExport(id, 'D:/salida', [{ format: 'csv', fileName: 'x.csv' }]);
    expect(s.getAnalysis(id).analysis.status).toBe('exported');
    s.saveDecision({ itemId: band.itemId, action: 'confirm', analyst: 'A', decidedAt: new Date().toISOString() });
    expect(s.getAnalysis(id).analysis.status).not.toBe('exported');
  });
});

describe('historial (RF-19, RF-20, RNF-REN-02)', () => {
  it('filtra por código, analista, descripción, fecha y estado; pagina; cuenta', async () => {
    const s = openStore();
    const { image } = await newAnalysis(s, 'base', 'Base');
    const mk = async (code: string, analyst: string, description?: string) =>
      s.createAnalysis(image, { sampleCode: code, analyst, description });
    const a = await mk('SUELO-01', 'Ana Pérez', 'Muestra de suelo antártico');
    await mk('AGUA-02', 'Luis Soto', 'Lago');
    await mk('SUELO-03', 'Luis Soto');
    s.saveResult(a.id, makeResult());
    s.db.prepare("UPDATE analisis SET creado_en = '2026-01-15T12:00:00.000Z' WHERE id = ?").run(a.id);

    expect(s.listAnalyses({ text: 'suelo' }).map((x) => x.sampleCode).sort()).toEqual(['SUELO-01', 'SUELO-03']);
    expect(s.listAnalyses({ text: 'antártico' })).toHaveLength(1); // descripción
    expect(s.listAnalyses({ analyst: 'luis' })).toHaveLength(2);
    expect(s.listAnalyses({ sampleCode: 'AGUA' })).toHaveLength(1);
    expect(s.listAnalyses({ status: 'results_pending_review' }).map((x) => x.id)).toEqual([a.id]);
    expect(s.listAnalyses({ from: '2026-01-01T00:00:00Z', to: '2026-01-31T23:59:59Z' }).map((x) => x.id)).toEqual([a.id]);
    expect(s.listAnalyses({ text: 'no existe' })).toEqual([]); // estado vacío
    const first = s.listAnalyses({ sampleCode: 'SUELO' }, { limit: 1, offset: 0 });
    const second = s.listAnalyses({ sampleCode: 'SUELO' }, { limit: 1, offset: 1 });
    expect(first[0].id).not.toBe(second[0].id);
    expect(s.countAnalyses({ sampleCode: 'SUELO' })).toBe(2);
    const row = s.listAnalyses({ sampleCode: 'SUELO-01' })[0];
    expect(row).toMatchObject({ status: 'results_pending_review', pendingCount: 2, modelVersion: '0.1.0' });
  });

  it('abre un análisis sin duplicarlo', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.getAnalysis(analysis.id);
    s.getAnalysis(analysis.id);
    expect(count(s, 'analisis')).toBe(1);
    expect(() => s.getAnalysis('no-existe')).toThrow(NotFoundError);
  });

  it('lista en menos de 3 s con 5.000 análisis', async () => {
    const s = openStore();
    const t = new Date('2026-01-01T00:00:00Z').getTime();
    s.db.transaction(() => {
      const analysts = ['Ana Pérez', 'Luis Soto', 'Marta Díaz', 'Pedro Vera'];
      const insA = s.db.prepare('INSERT INTO analista (nombre, creado_en) VALUES (?, ?)');
      for (const n of analysts) insA.run(n, 'x');
      const ins = s.db.prepare("INSERT INTO analisis (id, codigo_muestra, analista_id, creado_en, descripcion, estado) VALUES (?, ?, ?, ?, ?, ?)");
      const states = ['draft', 'processing', 'results_pending_review', 'reviewed', 'exported'];
      for (let i = 0; i < 5000; i++) {
        ins.run(`id-${i}`, `M-${String(i).padStart(5, '0')}`, 1 + (i % 4), new Date(t + i * 60_000).toISOString(), `Gel número ${i} de suelo`, states[i % 5]);
      }
    })();
    expect(count(s, 'analisis')).toBe(5000);
    const t0 = performance.now();
    const page = s.listAnalyses({}, { limit: 50, offset: 0 });
    const filtered = s.listAnalyses({ text: 'suelo', analyst: 'Ana', status: 'reviewed' }, { limit: 50, offset: 0 });
    const total = s.countAnalyses({ text: 'M-0490' });
    const ms = performance.now() - t0;
    console.info(`RNF-REN-02: 5.000 análisis, listado + filtro + conteo en ${ms.toFixed(0)} ms`);
    expect(page).toHaveLength(50);
    expect(filtered.length).toBeGreaterThan(0);
    expect(total).toBe(10);
    expect(ms).toBeLessThan(3000);
  });

  it('eliminar un análisis borra registro y copia local, no los archivos exportados', async () => {
    const s = openStore();
    const { analysis, image } = await newAnalysis(s);
    s.saveResult(analysis.id, makeResult());
    const out = tmpDir('salida-');
    const exported = join(out, 'M-001.csv');
    writeFileSync(exported, 'a,b');
    s.recordExport(analysis.id, out, [{ format: 'csv', fileName: 'M-001.csv' }]);
    expect(existsSync(image.localPath)).toBe(true);
    await s.deleteAnalysis(analysis.id);
    expect(existsSync(image.localPath)).toBe(false);
    expect(existsSync(exported)).toBe(true);
    for (const t of ['analisis', 'imagen', 'especificacion', 'resultado', 'carril', 'banda', 'trabajo', 'exportacion', 'archivo_exportado']) {
      expect(count(s, t)).toBe(0);
    }
    await expect(s.deleteAnalysis(analysis.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('limpia importaciones abandonadas sin tocar las usadas', async () => {
    const s = openStore();
    const { image } = await newAnalysis(s);
    const src = join(tmpDir('o-'), 'y.png');
    await writePng(src);
    const orphan = await s.importImage(src);
    expect(existsSync(orphan.localPath)).toBe(true);
    expect(await s.cleanupOrphanImages()).toBe(1);
    expect(existsSync(orphan.localPath)).toBe(false);
    expect(existsSync(image.localPath)).toBe(true);
  });
});

describe('respaldo y restauración (RF-26, RNF-FIA-02)', () => {
  async function populated() {
    const s = openStore();
    const one = await newAnalysis(s, 'A-1', 'Ana Pérez');
    const two = await newAnalysis(s, 'B-2', 'Luis Soto');
    s.saveResult(one.analysis.id, makeResult());
    s.saveDecision({ itemId: s.getAnalysis(one.analysis.id).result!.lanes[2].itemId, action: 'confirm', analyst: 'Ana Pérez', decidedAt: new Date().toISOString() });
    s.saveDefaults({ ...s.loadDefaults(), bandThreshold: 0.35 });
    return { s, one, two };
  }

  it('restaura en una instalación nueva sin referencias rotas', async () => {
    const { s, one, two } = await populated();
    const report = await s.backupHistory(tmpDir('respaldo-'));
    expect(report).toMatchObject({ analyses: 2 });
    expect(report.files).toBeGreaterThanOrEqual(6); // original + vista previa + miniatura por análisis
    expect(existsSync(join(report.path, 'manifest.json'))).toBe(true);

    const fresh = openStore();
    const r = await fresh.restoreHistory(report.path);
    expect(r).toMatchObject({ restoredAnalyses: 2, missingFiles: [], corruptFiles: [], brokenReferences: 0 });
    expect(r.restoredFiles).toBe(report.files);
    expect(fresh.listAnalyses().map((a) => a.sampleCode).sort()).toEqual(['A-1', 'B-2']);
    const restored = fresh.getAnalysis(one.analysis.id);
    expect(restored.result!.lanes[2].reviewStatus).toBe('confirmado');
    expect(restored.decisions).toHaveLength(1);
    expect(restored.image.localPath.startsWith(fresh.dataDir)).toBe(true); // rutas relativas a la nueva instalación
    expect(existsSync(restored.image.localPath)).toBe(true);
    expect(existsSync(fresh.getAnalysis(two.analysis.id).image.localPath)).toBe(true);
    expect(fresh.loadDefaults().bandThreshold).toBe(0.35);
    expect(fresh.db.pragma('foreign_key_check')).toEqual([]);
  });

  it('restaura sobre la misma instalación y revierte cambios posteriores', async () => {
    const { s, one } = await populated();
    const report = await s.backupHistory(tmpDir('respaldo-'));
    await s.deleteAnalysis(one.analysis.id);
    expect(s.listAnalyses()).toHaveLength(1);
    const r = await s.restoreHistory(report.path);
    expect(r.restoredAnalyses).toBe(2);
    expect(existsSync(s.getAnalysis(one.analysis.id).image.localPath)).toBe(true);
    // la base sigue utilizable después de restaurar
    await newAnalysis(s, 'C-3');
    expect(s.listAnalyses()).toHaveLength(3);
  });

  it('informa archivos faltantes y dañados del respaldo', async () => {
    const { s, one, two } = await populated();
    const report = await s.backupHistory(tmpDir('respaldo-'));
    const rel = (id: string) => s.getAnalysis(id).image.localPath.slice(s.dataDir.length + 1).replace(/\\/g, '/');
    rmSync(join(report.path, ...rel(one.analysis.id).split('/')));
    writeFileSync(join(report.path, ...rel(two.analysis.id).split('/')), 'alterado');
    const fresh = openStore();
    const r = await fresh.restoreHistory(report.path);
    expect(r.missingFiles).toEqual([rel(one.analysis.id)]);
    expect(r.corruptFiles).toEqual([rel(two.analysis.id)]);
    expect(r.brokenReferences).toBe(1); // la imagen faltante queda informada, no oculta
    expect(r.restoredFiles).toBe(report.files - 2);
  });

  it('rechaza respaldos incompatibles y deja intacto el historial actual', async () => {
    const { s } = await populated();
    const report = await s.backupHistory(tmpDir('respaldo-'));
    const vacio = tmpDir('vacio-');
    await expect(s.restoreHistory(vacio)).rejects.toBeInstanceOf(IncompatibleBackupError);

    const nuevo = JSON.parse(readFileSync(join(report.path, 'manifest.json'), 'utf8'));
    writeFileSync(join(report.path, 'manifest.json'), JSON.stringify({ ...nuevo, schemaVersion: 99 }));
    await expect(s.restoreHistory(report.path)).rejects.toBeInstanceOf(IncompatibleBackupError);

    writeFileSync(join(report.path, 'manifest.json'), JSON.stringify(nuevo));
    writeFileSync(join(report.path, 'gelscope.db'), 'no soy una base');
    await expect(s.restoreHistory(report.path)).rejects.toBeInstanceOf(IncompatibleBackupError);

    expect(s.listAnalyses()).toHaveLength(2); // sin cambios
    expect(existsSync(join(s.dataDir, '.restore'))).toBe(false);
  });
});

describe('correcciones de la auditoría: deshacer solo sobre el resultado vigente (M6)', () => {
  it('tras reprocesar, las decisiones del resultado anterior no se listan ni se deshacen', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s);
    s.saveResult(analysis.id, makeResult());
    const old = s.getAnalysis(analysis.id).result!.lanes[1].bands[1];
    s.saveDecision({ itemId: old.itemId, action: 'confirm', analyst: 'Ana', decidedAt: new Date().toISOString() });
    expect(s.getAnalysis(analysis.id).decisions).toHaveLength(1);
    s.saveResult(analysis.id, makeResult('22222222-2222-4222-8222-222222222222')); // reproceso
    const d = s.getAnalysis(analysis.id);
    expect(d.decisions).toEqual([]); // ni el PDF ni «Deshacer» ven decisiones viejas
    expect(() => s.undoLastDecision(analysis.id, 'Ana')).toThrow(NothingToUndoError);
    expect(d.audit.map((a) => a.action)).toContain('review_confirm'); // la auditoría conserva todo
    const nb = d.result!.lanes[1].bands[1];
    s.saveDecision({ itemId: nb.itemId, action: 'discard', analyst: 'Ana', decidedAt: new Date().toISOString() });
    expect(s.getAnalysis(analysis.id).decisions).toHaveLength(1);
    expect(s.undoLastDecision(analysis.id, 'Ana').action).toBe('discard');
  });
});

describe('correcciones de la auditoría: restauración segura y rutas válidas (A1, M10)', () => {
  it('antes de restaurar guarda una copia del historial actual, que se puede volver a restaurar (A1)', async () => {
    const s = openStore();
    await newAnalysis(s, 'VIEJO-1');
    const backup = await s.backupHistory(tmpDir('respaldo-'));
    const newer = await newAnalysis(s, 'NUEVO-2'); // trabajo posterior al respaldo
    s.saveResult(newer.analysis.id, makeResult());
    const r = await s.restoreHistory(backup.path);
    expect(r.previousBackup).toBeDefined();
    expect(r.previousBackup!.startsWith(join(s.dataDir, 'respaldos'))).toBe(true);
    expect(s.listAnalyses().map((a) => a.sampleCode)).toEqual(['VIEJO-1']); // lo nuevo ya no está...
    const back = await s.restoreHistory(r.previousBackup!); // ...pero se puede recuperar
    expect(s.listAnalyses().map((a) => a.sampleCode).sort()).toEqual(['NUEVO-2', 'VIEJO-1']);
    expect(back.previousBackup).toBeDefined();
    expect(s.getAnalysis(newer.analysis.id).result).toBeDefined();
    expect(existsSync(s.getAnalysis(newer.analysis.id).image.localPath)).toBe(true);
  });

  it('un respaldo rechazado no crea la copia previa ni toca el historial', async () => {
    const s = openStore();
    await newAnalysis(s, 'A');
    await expect(s.restoreHistory(tmpDir('vacio-'))).rejects.toBeInstanceOf(IncompatibleBackupError);
    expect(existsSync(join(s.dataDir, 'respaldos', 'antes-de-restaurar'))).toBe(false);
  });

  it('toAbsolute rechaza rutas con .., absolutas o que salgan de imagenes/ (M10)', async () => {
    const { toAbsolute } = await import('../src/main/m3/images');
    const dir = tmpDir();
    expect(toAbsolute(dir, 'imagenes/x/original.png').startsWith(join(dir, 'imagenes'))).toBe(true);
    for (const bad of ['imagenes/../../Documents/tesis/original.tif', '../fuera/x.png', 'C:/Windows/x.png', '/etc/passwd', 'otra/x.png', 'imagenes/x.tif', 'imagenes', 'imagenes/', 'imagenes/a/b/c.png', 'imagenes2/a/b.png', 'IMAGENES/a/b.png', 'imagenes/..' + String.fromCharCode(92) + 'x']) {
      expect(() => toAbsolute(dir, bad), bad).toThrow(StorageError);
    }
  });

  it('un respaldo con rutas de imagen manipuladas se rechaza y «Eliminar» no borra carpetas ajenas', async () => {
    const s = openStore();
    const { analysis } = await newAnalysis(s, 'M-1');
    const backup = await s.backupHistory(tmpDir('respaldo-'));
    // Manipula la base del respaldo y recalcula la huella para que el manifiesto siga "válido"
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(join(backup.path, 'gelscope.db'));
    db.prepare("UPDATE imagen SET ruta_local = 'imagenes/../../victima/original.tif'").run();
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const { sha256File } = await import('../src/main/m3/images');
    const manifest = JSON.parse(readFileSync(join(backup.path, 'manifest.json'), 'utf8'));
    manifest.db.sha256 = await sha256File(join(backup.path, 'gelscope.db'));
    writeFileSync(join(backup.path, 'manifest.json'), JSON.stringify(manifest));
    await expect(s.restoreHistory(backup.path)).rejects.toBeInstanceOf(IncompatibleBackupError);
    expect(s.getAnalysis(analysis.id).analysis.sampleCode).toBe('M-1'); // historial intacto

    // Aunque la base ya tuviera una ruta mala, eliminar no sale de la carpeta administrada
    const victim = join(tmpDir('victima-'), 'original.tif');
    writeFileSync(victim, 'importante');
    s.db.prepare('UPDATE imagen SET ruta_local = ?').run(`imagenes/../../${victim.split(/[/\\]/).slice(-2).join('/')}`);
    await expect(s.deleteAnalysis(analysis.id)).rejects.toBeInstanceOf(StorageError);
    expect(existsSync(victim)).toBe(true);
  });

  it('una ruta inválida no borra ni el registro ni la carpeta «imagenes» (B-4)', async () => {
    const s = openStore();
    const { analysis, image } = await newAnalysis(s, 'M-1');
    s.db.prepare('UPDATE imagen SET ruta_local = ?').run('imagenes/x.tif');
    await expect(s.deleteAnalysis(analysis.id)).rejects.toBeInstanceOf(StorageError);
    expect(s.listAnalyses()).toHaveLength(1); // el registro sigue ahí
    expect(existsSync(s.imagesDir)).toBe(true);
    expect(existsSync(image.localPath)).toBe(true); // la imagen real tampoco se tocó
  });

  it('el manifiesto no puede apuntar a otro archivo que la base real', async () => {
    const s = openStore();
    await newAnalysis(s, 'A');
    const backup = await s.backupHistory(tmpDir('respaldo-'));
    const m = JSON.parse(readFileSync(join(backup.path, 'manifest.json'), 'utf8'));
    writeFileSync(join(backup.path, 'manifest.json'), JSON.stringify({ ...m, db: { ...m.db, path: 'imagenes/otro.db' } }));
    await expect(s.restoreHistory(backup.path)).rejects.toBeInstanceOf(IncompatibleBackupError);
  });
});

describe('poda de copias «antes de restaurar»', () => {
  it('conserva las más recientes y respeta la protegida', async () => {
    const { mkdirSync, readdirSync } = await import('node:fs');
    const { pruneBackups } = await import('../src/main/m3/backup');
    const dir = join(tmpDir(), 'antes');
    const names = [1, 2, 3, 4, 5].map((i) => `gelscope-respaldo-2026-10-2${i}T10-00-00-000Z`);
    for (const n of names) mkdirSync(join(dir, n), { recursive: true });
    mkdirSync(join(dir, 'otra-carpeta'), { recursive: true }); // no es un respaldo: no se toca
    expect(await pruneBackups(dir, 2)).toBe(3);
    expect(readdirSync(dir).sort()).toEqual([names[3], names[4], 'otra-carpeta']);
    expect(await pruneBackups(join(dir, 'no-existe'), 2)).toBe(0);
  });
});
