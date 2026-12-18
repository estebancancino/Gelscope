// M3 · persistencia local en SQLite. Todo guardado es transaccional (RNF-FIA-01).
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Db } from '../db/database';
import { openDatabase } from '../db/database';
import type { Logger } from '../logger';
import { nullLogger } from '../logger';
import {
  NotFoundError,
  NothingToUndoError,
  StorageError,
  ValidationError,
} from '../../shared/errors';
import type {
  Analysis,
  AnalysisDetail,
  AnalysisFilters,
  AnalysisMeta,
  AnalysisResult,
  AnalysisStatus,
  AnalysisSummary,
  AnalysisType,
  AuditEntry,
  BackupReport,
  BandDetail,
  Defaults,
  ExportFormat,
  ExportRecord,
  ImageInfo,
  JobRecord,
  JobState,
  LaneDetail,
  LaneType,
  Marker,
  Page,
  RestoreReport,
  ResultDetail,
  ReviewDecision,
  ReviewDecisionRecord,
  ReviewStatus,
  SampleType,
  Spec,
  TargetBand,
  Task,
} from '../../shared/types';
import { backupHistory, restoreHistory } from './backup';
import { importImage, toAbsolute, toRelative, validateImage } from './images';

const LANE_TYPES: LaneType[] = ['marker', 'control', 'sample', 'empty', 'excluded'];
const ANALYSIS_TYPES: AnalysisType[] = ['dna', 'protein'];
const SAMPLE_TYPES: SampleType[] = ['pcr', 'adn', 'proteina'];

/** Contenido de `marcador_escala_json`: escala del marcador y, desde D-88, fabricante, catálogo y masas por banda. */
interface MarkerScale {
  unit: Marker['unit'];
  weights: number[];
  manufacturer?: string;
  catalog?: string;
  bandMassesNg?: number[];
}

/** Serializa el marcador para `marcador_escala_json` sin guardar claves vacías (los análisis antiguos no cambian). */
function markerScale(m: Marker): string {
  const scale: MarkerScale = { unit: m.unit, weights: m.weights };
  if (m.manufacturer) scale.manufacturer = m.manufacturer;
  if (m.catalog) scale.catalog = m.catalog;
  if (m.bandMassesNg?.length) scale.bandMassesNg = m.bandMassesNg;
  return JSON.stringify(scale);
}

/** Marcador de ejemplo: NO ES un valor real del laboratorio (D-05). */
export const EXAMPLE_MARKER: Marker = {
  name: 'Marcador de ejemplo (NO REAL)',
  unit: 'bp',
  weights: [10000, 5000, 3000, 1000, 500],
};

export const FACTORY_DEFAULTS: Defaults = {
  apiUrl: 'http://localhost:8000',
  marker: EXAMPLE_MARKER,
  bandThreshold: 0.5,
  questionableThreshold: 0.7,
  exportFolder: '',
  exportFormats: ['pdf', 'csv', 'png'],
};

export interface StoreOptions {
  dataDir: string;
  now?: () => Date;
  logger?: Logger;
}

interface Row {
  [k: string]: unknown;
}

/**
 * Filtro SQL: la decisión pertenece a un carril o banda del resultado vigente del análisis.
 * Las decisiones de resultados reemplazados siguen en `auditoria`, pero no se listan ni se deshacen (M6).
 */
const ON_CURRENT_RESULT = `(
  carril_id IN (SELECT c.id FROM carril c JOIN resultado r ON r.id = c.resultado_id
                WHERE r.analisis_id = decision_revision.analisis_id AND r.vigente = 1)
  OR banda_id IN (SELECT b.id FROM banda b JOIN carril c ON c.id = b.carril_id JOIN resultado r ON r.id = c.resultado_id
                  WHERE r.analisis_id = decision_revision.analisis_id AND r.vigente = 1)
)`;

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
const parse = <T>(s: unknown): T | undefined =>
  typeof s === 'string' && s.length > 0 ? (JSON.parse(s) as T) : undefined;

export class LocalStore {
  readonly dataDir: string;
  db: Db;
  private readonly now: () => Date;
  private readonly log: Logger;

  private constructor(dataDir: string, db: Db, now: () => Date, log: Logger) {
    this.dataDir = dataDir;
    this.db = db;
    this.now = now;
    this.log = log;
  }

  /** Crea las carpetas de datos (gelscope.db, imagenes/, exportaciones/, respaldos/, logs/). */
  static open(opts: StoreOptions): LocalStore {
    const dir = opts.dataDir;
    for (const sub of ['imagenes', 'exportaciones', 'respaldos', 'logs']) {
      mkdirSync(join(dir, sub), { recursive: true });
    }
    const db = openDatabase(join(dir, 'gelscope.db'));
    return new LocalStore(dir, db, opts.now ?? (() => new Date()), opts.logger ?? nullLogger);
  }

  get imagesDir(): string {
    return join(this.dataDir, 'imagenes');
  }
  get exportsDir(): string {
    return join(this.dataDir, 'exportaciones');
  }
  get backupsDir(): string {
    return join(this.dataDir, 'respaldos');
  }
  get dbPath(): string {
    return join(this.dataDir, 'gelscope.db');
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return this.now().toISOString();
  }

  /** Ejecuta *fn* en una transacción; cualquier fallo revierte todo y se informa como StorageError. */
  private tx<T>(what: string, fn: () => T): T {
    try {
      return this.db.transaction(fn)();
    } catch (e) {
      if (e instanceof ValidationError || e instanceof NotFoundError || e instanceof NothingToUndoError) throw e;
      this.log.error(`fallo al guardar: ${what}`, { error: e });
      throw new StorageError(`No se pudo guardar (${what}): ${(e as Error).message}`);
    }
  }

  // ---- Importación ------------------------------------------------------------------

  /** validateImage (RF-01, RF-02). */
  validateImage(path: string): Promise<ImageInfo> {
    return validateImage(path, this.now);
  }

  /** importImage (RF-03). */
  importImage(path: string): Promise<ImageInfo> {
    return importImage(path, this.imagesDir, this.now);
  }

  // ---- Configuración (RF-25) --------------------------------------------------------

  private getConfig(key: string): string | undefined {
    const r = this.db.prepare('SELECT valor FROM configuracion WHERE clave = ?').get(key) as Row | undefined;
    return r?.valor as string | undefined;
  }

  private setConfig(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO configuracion (clave, valor, actualizada_en) VALUES (?, ?, ?)
         ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor, actualizada_en = excluded.actualizada_en`,
      )
      .run(key, value, this.iso());
  }

  /** loadDefaults (RF-25). */
  loadDefaults(): Defaults {
    const d = FACTORY_DEFAULTS;
    return {
      apiUrl: this.getConfig('api_url') ?? d.apiUrl,
      marker: parse<Marker>(this.getConfig('marcador')) ?? d.marker,
      bandThreshold: Number(this.getConfig('umbral_bandas') ?? d.bandThreshold),
      questionableThreshold: Number(this.getConfig('umbral_cuestionable') ?? d.questionableThreshold),
      exportFolder: this.getConfig('carpeta_exportacion') ?? d.exportFolder,
      exportFormats: parse<ExportFormat[]>(this.getConfig('formatos_exportacion')) ?? d.exportFormats,
    };
  }

  /** saveDefaults (RF-25). No altera análisis existentes (los valores se copian al crear). */
  saveDefaults(cfg: Defaults): void {
    if (cfg.bandThreshold < 0 || cfg.bandThreshold > 1 || cfg.questionableThreshold < 0 || cfg.questionableThreshold > 1) {
      throw new ValidationError('Los umbrales deben estar entre 0 y 1.');
    }
    if (!/^https?:\/\/.+/i.test(cfg.apiUrl)) throw new ValidationError('La URL de la API no es válida.');
    const w = cfg.marker?.weights;
    if (!cfg.marker || !Array.isArray(w) || w.length < 2 || w.some((x) => !Number.isFinite(x) || x <= 0)) {
      throw new ValidationError('El marcador necesita al menos dos pesos positivos.');
    }
    if (!(['bp', 'kDa'] as string[]).includes(cfg.marker.unit)) throw new ValidationError('La unidad del marcador no es válida.');
    if (!Array.isArray(cfg.exportFormats) || cfg.exportFormats.some((f) => !['pdf', 'csv', 'png'].includes(f))) {
      throw new ValidationError('Los formatos de exportación no son válidos.');
    }
    this.tx('configuración', () => {
      this.setConfig('api_url', cfg.apiUrl.replace(/\/+$/, ''));
      this.setConfig('marcador', JSON.stringify(cfg.marker));
      this.setConfig('umbral_bandas', String(cfg.bandThreshold));
      this.setConfig('umbral_cuestionable', String(cfg.questionableThreshold));
      this.setConfig('carpeta_exportacion', cfg.exportFolder);
      this.setConfig('formatos_exportacion', JSON.stringify(cfg.exportFormats));
    });
  }

  // ---- Analistas (RF-05) ------------------------------------------------------------

  private analystId(name: string): number {
    this.db.prepare('INSERT OR IGNORE INTO analista (nombre, creado_en) VALUES (?, ?)').run(name, this.iso());
    return (this.db.prepare('SELECT id FROM analista WHERE nombre = ?').get(name) as Row).id as number;
  }

  /** listAnalystNames (RF-05): coincidencias sin duplicados (sin distinguir mayúsculas). */
  listAnalystNames(prefix: string): string[] {
    const like = `${prefix.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    return (
      this.db
        .prepare("SELECT nombre FROM analista WHERE nombre LIKE ? ESCAPE '\\' ORDER BY nombre LIMIT 20")
        .all(like) as Row[]
    ).map((r) => r.nombre as string);
  }

  // ---- Análisis ---------------------------------------------------------------------

  /** createAnalysis (RF-04, RF-25): registro `draft`; los valores predeterminados se copian a la spec. */
  createAnalysis(image: ImageInfo, meta: AnalysisMeta): Analysis {
    const sampleCode = meta.sampleCode?.trim() ?? '';
    const analyst = meta.analyst?.trim() ?? '';
    if (!sampleCode) throw new ValidationError('Ingrese el código de la muestra.');
    if (!analyst) throw new ValidationError('Ingrese el nombre del analista.');
    const rel = toRelative(this.dataDir, image.localPath);
    const defaults = this.loadDefaults();
    const id = randomUUID();
    const createdAt = this.iso();
    this.tx('crear análisis', () => {
      const analystId = this.analystId(analyst);
      this.db
        .prepare(
          `INSERT INTO analisis (id, codigo_muestra, analista_id, creado_en, descripcion, notas)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, sampleCode, analystId, createdAt, meta.description?.trim() || null, meta.notes?.trim() || null);
      this.db
        .prepare(
          `INSERT INTO imagen (analisis_id, ruta_local, ruta_origen, formato, ancho_px, alto_px, sha256, importada_en, ruta_anotada)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, rel, meta.sourcePath ?? null, image.format, image.width, image.height, image.sha256, image.importedAt, null);
      this.db
        .prepare(
          `INSERT INTO especificacion (analisis_id, rotacion_grados, umbral_bandas, umbral_cuestionable,
             marcador_nombre, marcador_escala_json, actualizada_en) VALUES (?, 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          defaults.bandThreshold,
          defaults.questionableThreshold,
          defaults.marker.name,
          markerScale(defaults.marker),
          createdAt,
        );
      this.audit(id, analyst, 'create_analysis', 'analisis', id, null, sampleCode);
    });
    return this.getAnalysis(id).analysis;
  }

  private audit(
    analysisId: string | null,
    analyst: string | null,
    action: string,
    entity: string,
    entityId: string | null,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    const analystId = analyst ? this.analystId(analyst) : null;
    this.db
      .prepare(
        `INSERT INTO auditoria (analisis_id, analista_id, accion, entidad, entidad_id, valor_anterior, valor_nuevo, ocurrida_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(analysisId, analystId, action, entity, entityId, oldValue, newValue, this.iso());
  }

  private requireAnalysis(id: string): Row {
    const r = this.db
      .prepare(
        `SELECT a.*, n.nombre AS analista FROM analisis a JOIN analista n ON n.id = a.analista_id WHERE a.id = ?`,
      )
      .get(id) as Row | undefined;
    if (!r) throw new NotFoundError('No se encontró el análisis.');
    return r;
  }

  private mapAnalysis(r: Row): Analysis {
    return {
      id: r.id as string,
      sampleCode: r.codigo_muestra as string,
      analyst: r.analista as string,
      createdAt: r.creado_en as string,
      ...(r.descripcion ? { description: r.descripcion as string } : {}),
      ...(r.notas ? { notes: r.notas as string } : {}),
      status: r.estado as AnalysisStatus,
      ...(r.version_modelo ? { modelVersion: r.version_modelo as string } : {}),
      stale: r.resultado_obsoleto === 1,
    };
  }

  /** Cambia el estado del flujo (p. ej. `processing` al enviar el trabajo). */
  setStatus(analysisId: string, status: AnalysisStatus): void {
    this.requireAnalysis(analysisId);
    this.tx('estado', () => {
      this.db.prepare('UPDATE analisis SET estado = ? WHERE id = ?').run(status, analysisId);
    });
  }

  /**
   * Conciliación al abrir la app: un cierre abrupto (corte de luz, kill, fallo del renderer) deja análisis en
   * «processing» y trabajos en queued/running que nunca terminan. Los análisis vuelven a su estado según
   * tengan resultado vigente, y los trabajos pasan a cancelled. Devuelve los jobId para cancelarlos en el servidor.
   */
  reconcileInterrupted(): { analyses: number; jobIds: string[] } {
    return this.tx('conciliacion', () => {
      const jobIds = (this.db.prepare("SELECT id FROM trabajo WHERE estado IN ('queued','running')").all() as Row[]).map(
        (r) => r.id as string,
      );
      this.db
        .prepare("UPDATE trabajo SET estado = 'cancelled', etapa = NULL, finalizado_en = ? WHERE estado IN ('queued','running')")
        .run(this.iso());
      const stuck = this.db.prepare("SELECT id FROM analisis WHERE estado = 'processing'").all() as Row[];
      for (const a of stuck) {
        const id = a.id as string;
        const hasResult = this.db.prepare('SELECT 1 FROM resultado WHERE analisis_id = ? AND vigente = 1').get(id);
        const next: AnalysisStatus = !hasResult ? 'draft' : this.pendingCount(id) > 0 ? 'results_pending_review' : 'reviewed';
        this.db.prepare('UPDATE analisis SET estado = ? WHERE id = ?').run(next, id);
        this.audit(id, null, 'reconcile', 'analisis', id, 'processing', next);
      }
      return { analyses: stuck.length, jobIds };
    });
  }

  /** Actualiza descripción y notas del análisis. */
  updateNotes(analysisId: string, patch: { description?: string; notes?: string }): void {
    const cur = this.requireAnalysis(analysisId);
    this.tx('notas', () => {
      this.db
        .prepare('UPDATE analisis SET descripcion = ?, notas = ? WHERE id = ?')
        .run(
          patch.description !== undefined ? patch.description.trim() || null : (cur.descripcion as string | null),
          patch.notes !== undefined ? patch.notes.trim() || null : (cur.notas as string | null),
          analysisId,
        );
    });
  }

  // ---- Especificación (RF-10, RF-17) ------------------------------------------------

  private readSpec(analysisId: string): Spec {
    const r = this.db.prepare('SELECT * FROM especificacion WHERE analisis_id = ?').get(analysisId) as Row | undefined;
    if (!r) throw new NotFoundError('No se encontró la especificación del análisis.');
    const lanes = this.db
      .prepare('SELECT indice, tipo FROM especificacion_carril WHERE especificacion_id = ? ORDER BY indice')
      .all(r.id) as Row[];
    const scale = parse<MarkerScale>(r.marcador_escala_json);
    const spec: Spec = {
      rotationDeg: r.rotacion_grados as number,
      bandThreshold: r.umbral_bandas as number,
      questionableThreshold: r.umbral_cuestionable as number,
    };
    if (r.recorte_x !== null && r.recorte_y !== null && r.recorte_ancho !== null && r.recorte_alto !== null) {
      spec.crop = {
        x: r.recorte_x as number,
        y: r.recorte_y as number,
        width: r.recorte_ancho as number,
        height: r.recorte_alto as number,
      };
    }
    if (r.numero_carriles !== null) spec.laneCount = r.numero_carriles as number;
    const seps = parse<number[]>(r.separadores_x_json);
    if (seps) spec.laneSeparatorsX = seps;
    const noise = parse<{ x: number; y: number; ancho: number; alto: number }>(r.zona_ruido_json);
    if (noise) spec.noiseZone = { x: noise.x, y: noise.y, width: noise.ancho, height: noise.alto };
    if (lanes.length) spec.lanes = lanes.map((l) => ({ index: l.indice as number, type: l.tipo as LaneType }));
    if (r.marcador_nombre && scale) {
      spec.marker = { name: r.marcador_nombre as string, unit: scale.unit, weights: scale.weights };
      if (scale.manufacturer) spec.marker.manufacturer = scale.manufacturer;
      if (scale.catalog) spec.marker.catalog = scale.catalog;
      if (scale.bandMassesNg) spec.marker.bandMassesNg = scale.bandMassesNg;
    }
    // D-88 (columnas de la migración 002): todo opcional.
    if (r.tipo_analisis) spec.analysisType = r.tipo_analisis as AnalysisType;
    if (r.tipo_muestra) spec.sampleType = r.tipo_muestra as SampleType;
    const target = parse<TargetBand>(r.banda_buscada_json);
    if (target) spec.target = target;
    const blanks = parse<number[]>(r.carriles_blanco_json);
    if (blanks?.length) spec.blankLanes = blanks;
    return spec;
  }

  private static validateSpec(spec: Spec): void {
    const inUnit = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
    if (!inUnit(spec.bandThreshold) || !inUnit(spec.questionableThreshold)) {
      throw new ValidationError('Los umbrales deben estar entre 0 y 1.');
    }
    const rot = spec.rotationDeg ?? 0;
    if (rot < -45 || rot > 45) throw new ValidationError('La rotación debe estar entre -45° y 45°.');
    for (const box of [spec.crop, spec.noiseZone]) {
      if (box && (box.width < 1 || box.height < 1 || box.x < 0 || box.y < 0)) {
        throw new ValidationError('El recorte y la zona de ruido deben tener un tamaño válido.');
      }
    }
    if (spec.laneCount !== undefined && spec.laneCount < 1) throw new ValidationError('Debe haber al menos un carril.');
    for (const l of spec.lanes ?? []) {
      if (l.index < 1 || !LANE_TYPES.includes(l.type)) throw new ValidationError('Tipo de carril no válido.');
    }
    if (spec.marker && (spec.marker.weights.length < 2 || spec.marker.weights.some((w) => !(w > 0)))) {
      throw new ValidationError('El marcador necesita al menos dos pesos mayores que cero.');
    }
    if (spec.marker?.bandMassesNg && spec.marker.bandMassesNg.length !== spec.marker.weights.length) {
      throw new ValidationError('Las masas por banda del marcador deben ser tantas como sus pesos.');
    }
    // D-88: datos del laboratorio (opcionales).
    if (spec.analysisType !== undefined && !ANALYSIS_TYPES.includes(spec.analysisType)) {
      throw new ValidationError('El tipo de análisis no es válido.');
    }
    if (spec.sampleType !== undefined && !SAMPLE_TYPES.includes(spec.sampleType)) {
      throw new ValidationError('El tipo de muestra no es válido.');
    }
    const protein = spec.analysisType === 'protein' || spec.sampleType === 'proteina';
    if (protein && spec.marker && spec.marker.unit !== 'kDa') {
      throw new ValidationError('En un análisis de proteínas el marcador debe estar en kDa.');
    }
    if (spec.target) {
      const t = spec.target;
      if (!(t.value > 0)) throw new ValidationError('La banda buscada debe ser mayor que cero.');
      if (!(['bp', 'kDa'] as string[]).includes(t.unit)) throw new ValidationError('La unidad de la banda buscada no es válida.');
      if (protein && t.unit !== 'kDa') throw new ValidationError('En un análisis de proteínas la banda buscada va en kDa.');
      if (t.tolerancePct !== undefined && !(t.tolerancePct > 0 && t.tolerancePct <= 100)) {
        throw new ValidationError('La tolerancia de la banda buscada debe estar entre 0 y 100 %.');
      }
      for (const p of t.perLane ?? []) {
        if (!Number.isInteger(p.index) || p.index < 1 || !(p.value > 0)) {
          throw new ValidationError('El valor buscado por carril no es válido.');
        }
      }
    }
    for (const i of spec.blankLanes ?? []) {
      if (!Number.isInteger(i) || i < 1) throw new ValidationError('Los carriles blanco no son válidos.');
    }
  }

  /** Forma canónica para detectar cambios reales de la especificación. */
  /** Huella de la especificación (misma serialización que usa la auditoría). */
  specFingerprint(spec: Spec): string {
    return LocalStore.canonical(spec);
  }

  /**
   * Marca el resultado vigente como no vigente (p. ej. la especificación cambió mientras el trabajo corría:
   * el resultado corresponde a la anterior).
   */
  markResultStale(analysisId: string): void {
    this.requireAnalysis(analysisId);
    this.tx('obsoleto', () => {
      this.db.prepare('UPDATE analisis SET resultado_obsoleto = 1 WHERE id = ?').run(analysisId);
      this.audit(analysisId, null, 'mark_stale', 'resultado', null, null, 'especificación cambiada durante el análisis');
    });
  }

  private static canonical(spec: Spec): string {
    return JSON.stringify({
      crop: spec.crop ?? null,
      rotationDeg: spec.rotationDeg ?? 0,
      laneCount: spec.laneCount ?? null,
      laneSeparatorsX: spec.laneSeparatorsX ?? null,
      lanes: [...(spec.lanes ?? [])].sort((a, b) => a.index - b.index),
      noiseZone: spec.noiseZone ?? null,
      bandThreshold: spec.bandThreshold,
      questionableThreshold: spec.questionableThreshold,
      marker: spec.marker ?? null,
      // D-88
      analysisType: spec.analysisType ?? null,
      sampleType: spec.sampleType ?? null,
      target: spec.target ?? null,
      blankLanes: spec.blankLanes?.length ? [...spec.blankLanes].sort((a, b) => a - b) : null,
    });
  }

  /**
   * saveSpec (RF-10, RF-17): guarda la especificación; si cambió y ya había resultados,
   * marca `stale = true`. Devuelve si el resultado quedó obsoleto.
   */
  saveSpec(analysisId: string, spec: Spec, analyst?: string): { stale: boolean } {
    const analysis = this.requireAnalysis(analysisId);
    LocalStore.validateSpec(spec);
    const before = this.readSpec(analysisId);
    const changed = LocalStore.canonical(before) !== LocalStore.canonical(spec);
    if (!changed) return { stale: analysis.resultado_obsoleto === 1 };
    return this.tx('especificación', () => {
      const specId = (this.db.prepare('SELECT id FROM especificacion WHERE analisis_id = ?').get(analysisId) as Row).id;
      this.db
        .prepare(
          `UPDATE especificacion SET recorte_x = ?, recorte_y = ?, recorte_ancho = ?, recorte_alto = ?,
             rotacion_grados = ?, numero_carriles = ?, separadores_x_json = ?, zona_ruido_json = ?,
             umbral_bandas = ?, umbral_cuestionable = ?, marcador_nombre = ?, marcador_escala_json = ?,
             tipo_analisis = ?, tipo_muestra = ?, banda_buscada_json = ?, carriles_blanco_json = ?,
             actualizada_en = ? WHERE analisis_id = ?`,
        )
        .run(
          spec.crop?.x ?? null,
          spec.crop?.y ?? null,
          spec.crop?.width ?? null,
          spec.crop?.height ?? null,
          spec.rotationDeg ?? 0,
          spec.laneCount ?? null,
          json(spec.laneSeparatorsX),
          spec.noiseZone
            ? JSON.stringify({ x: spec.noiseZone.x, y: spec.noiseZone.y, ancho: spec.noiseZone.width, alto: spec.noiseZone.height })
            : null,
          spec.bandThreshold,
          spec.questionableThreshold,
          spec.marker?.name ?? null,
          spec.marker ? markerScale(spec.marker) : null,
          spec.analysisType ?? null,
          spec.sampleType ?? null,
          json(spec.target),
          spec.blankLanes?.length ? JSON.stringify([...spec.blankLanes].sort((a, b) => a - b)) : null,
          this.iso(),
          analysisId,
        );
      this.db.prepare('DELETE FROM especificacion_carril WHERE especificacion_id = ?').run(specId);
      const ins = this.db.prepare('INSERT INTO especificacion_carril (especificacion_id, indice, tipo) VALUES (?, ?, ?)');
      for (const l of spec.lanes ?? []) ins.run(specId, l.index, l.type);
      const hasResult = this.db
        .prepare('SELECT 1 FROM resultado WHERE analisis_id = ? AND vigente = 1')
        .get(analysisId);
      if (hasResult) this.db.prepare('UPDATE analisis SET resultado_obsoleto = 1 WHERE id = ?').run(analysisId);
      this.audit(
        analysisId,
        analyst ?? (analysis.analista as string),
        'update_spec',
        'especificacion',
        String(specId),
        LocalStore.canonical(before),
        LocalStore.canonical(spec),
      );
      return { stale: Boolean(hasResult) || analysis.resultado_obsoleto === 1 };
    });
  }

  // ---- Trabajos y resultados (RF-18) -------------------------------------------------

  /** Registra o actualiza el trabajo enviado a la API. */
  recordJob(job: { jobId: string; analysisId: string; task: Task; state: JobState; stage?: string | null; errorCode?: string | null }): void {
    this.requireAnalysis(job.analysisId);
    const finished = job.state === 'queued' || job.state === 'running' ? null : this.iso();
    this.tx('trabajo', () => {
      this.db
        .prepare(
          `INSERT INTO trabajo (id, analisis_id, tarea, estado, etapa, enviado_en, finalizado_en, error_codigo)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET estado = excluded.estado, etapa = excluded.etapa,
             finalizado_en = excluded.finalizado_en, error_codigo = excluded.error_codigo`,
        )
        .run(job.jobId, job.analysisId, job.task, job.state, job.stage ?? null, this.iso(), finished, job.errorCode ?? null);
    });
  }

  /** Dimensiones y cajas del resultado coherentes con la imagen del análisis (cajas finitas y dentro de ella). */
  private static checkResultGeometry(result: AnalysisResult, width: number, height: number): void {
    if (result.image?.width !== width || result.image?.height !== height) {
      throw new ValidationError('Las dimensiones del resultado no coinciden con la imagen del análisis.');
    }
    const ok = (b: { x: number; y: number; width: number; height: number }): boolean =>
      [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.x >= 0 && b.y >= 0 && b.width >= 1 && b.height >= 1 &&
      b.x + b.width <= width + 2 && b.y + b.height <= height + 2;
    for (const lane of result.lanes) {
      if (!ok(lane.box) || lane.bands.some((b) => !ok(b.box))) {
        throw new ValidationError(`El carril ${lane.index} tiene cajas fuera de la imagen o no válidas.`);
      }
    }
  }

  /**
   * saveResult (RF-18, RNF-FIA-01): guarda el resultado completo en una sola transacción.
   * Idempotente por jobId: repetirlo no duplica. Reemplaza el resultado vigente anterior.
   */
  saveResult(analysisId: string, result: AnalysisResult): { resultId: number } {
    this.requireAnalysis(analysisId);
    if (result.task !== 'full') throw new ValidationError('Solo se guardan resultados de un análisis completo.');
    if (!Array.isArray(result.lanes)) throw new ValidationError('El resultado no contiene carriles.');
    const img = this.db.prepare('SELECT ancho_px, alto_px FROM imagen WHERE analisis_id = ?').get(analysisId) as Row | undefined;
    if (img) LocalStore.checkResultGeometry(result, img.ancho_px as number, img.alto_px as number);
    return this.tx('resultado', () => {
      // El trabajo debe pertenecer a este análisis: un resultado no se cuelga del trabajo de otro.
      const owner = this.db.prepare('SELECT analisis_id FROM trabajo WHERE id = ?').get(result.jobId) as Row | undefined;
      if (owner && owner.analisis_id !== analysisId) throw new ValidationError('El trabajo del resultado pertenece a otro análisis.');
      const existing = this.db.prepare('SELECT id FROM resultado WHERE trabajo_id = ?').get(result.jobId) as Row | undefined;
      if (existing) return { resultId: existing.id as number };
      const now = this.iso();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO trabajo (id, analisis_id, tarea, estado, enviado_en, finalizado_en)
           VALUES (?, ?, 'full', 'completed', ?, ?)`,
        )
        .run(result.jobId, analysisId, now, now);
      this.db
        .prepare("UPDATE trabajo SET estado = 'completed', etapa = NULL, finalizado_en = ? WHERE id = ?")
        .run(now, result.jobId);
      this.db.prepare('UPDATE resultado SET vigente = 0 WHERE analisis_id = ? AND vigente = 1').run(analysisId);
      const resultId = Number(
        this.db
          .prepare(
            `INSERT INTO resultado (analisis_id, trabajo_id, modelo_nombre, modelo_version, recibido_en, vigente, advertencias_json, resumen_json)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(analysisId, result.jobId, result.model.name, result.model.version, now, json(result.warnings), json(result.summary))
          .lastInsertRowid,
      );
      const insLane = this.db.prepare(
        `INSERT INTO carril (resultado_id, indice, caja_x, caja_y, caja_ancho, caja_alto, tipo, senal, confianza, cuestionable, motivos_json, estado_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insBand = this.db.prepare(
        `INSERT INTO banda (carril_id, caja_x, caja_y, caja_ancho, caja_alto, y_centro, confianza, peso_molecular, unidad_peso, cuestionable, motivos_json, estado_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let pending = 0;
      for (const lane of result.lanes) {
        // Un carril marcado solo por una banda dudosa no es un pendiente propio (D-33).
        const ownReasons = lane.reasons.filter((r) => r !== 'low_confidence_band');
        const lanePending = lane.questionable && ownReasons.length > 0;
        const laneId = Number(
          insLane.run(
            resultId, lane.index, lane.box.x, lane.box.y, lane.box.width, lane.box.height, lane.type, lane.signal,
            lane.confidence, lane.questionable ? 1 : 0, json(lane.reasons), lanePending ? 'pendiente' : 'automatico',
          ).lastInsertRowid,
        );
        if (lanePending) pending++;
        for (const b of [...lane.bands].sort((a, c) => a.yCenter - c.yCenter)) {
          insBand.run(
            laneId, b.box.x, b.box.y, b.box.width, b.box.height, b.yCenter, b.confidence,
            b.molecularWeight?.value ?? null, b.molecularWeight?.unit ?? null, b.questionable ? 1 : 0,
            json(b.reasons), b.questionable ? 'pendiente' : 'automatico',
          );
          if (b.questionable) pending++;
        }
      }
      this.db
        .prepare('UPDATE analisis SET estado = ?, resultado_obsoleto = 0, version_modelo = ? WHERE id = ?')
        .run(pending > 0 ? 'results_pending_review' : 'reviewed', result.model.version, analysisId);
      this.audit(analysisId, null, 'save_result', 'resultado', String(resultId), null, result.jobId);
      return { resultId };
    });
  }

  // ---- Revisión (RF-16) -------------------------------------------------------------

  private parseItem(itemId: string): { kind: 'lane' | 'band'; id: number } {
    const m = /^(lane|band):(\d+)$/.exec(itemId);
    if (!m) throw new ValidationError('Elemento de revisión no válido.');
    return { kind: m[1] as 'lane' | 'band', id: Number(m[2]) };
  }

  private itemRow(kind: 'lane' | 'band', id: number): Row {
    const sql =
      kind === 'lane'
        ? `SELECT c.*, r.analisis_id AS analisis_id FROM carril c JOIN resultado r ON r.id = c.resultado_id WHERE c.id = ?`
        : `SELECT b.*, r.analisis_id AS analisis_id FROM banda b JOIN carril c ON c.id = b.carril_id JOIN resultado r ON r.id = c.resultado_id WHERE b.id = ?`;
    const row = this.db.prepare(sql).get(id) as Row | undefined;
    if (!row) throw new NotFoundError('No se encontró el elemento a revisar.');
    return row;
  }

  private pendingCount(analysisId: string): number {
    const r = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM carril c JOIN resultado r ON r.id = c.resultado_id
              WHERE r.analisis_id = ? AND r.vigente = 1 AND c.estado_revision = 'pendiente') +
           (SELECT COUNT(*) FROM banda b JOIN carril c ON c.id = b.carril_id JOIN resultado r ON r.id = c.resultado_id
              WHERE r.analisis_id = ? AND r.vigente = 1 AND b.estado_revision = 'pendiente') AS n`,
      )
      .get(analysisId, analysisId) as Row;
    return r.n as number;
  }

  private refreshStatus(analysisId: string): void {
    const a = this.requireAnalysis(analysisId);
    if (a.estado === 'draft' || a.estado === 'processing') return;
    const status: AnalysisStatus = this.pendingCount(analysisId) > 0 ? 'results_pending_review' : 'reviewed';
    this.db.prepare('UPDATE analisis SET estado = ? WHERE id = ?').run(status, analysisId);
  }

  /**
   * saveDecision (RF-16): guarda la decisión, actualiza el elemento y registra la auditoría.
   * `newValue` (solo con `correct`): banda → {molecularWeight?, yCenter?, box?}; carril → {type?}.
   */
  saveDecision(decision: ReviewDecision): { id: number } {
    const { kind, id } = this.parseItem(decision.itemId);
    const analyst = decision.analyst?.trim();
    if (!analyst) throw new ValidationError('Falta el nombre del analista.');
    const row = this.itemRow(kind, id);
    const analysisId = row.analisis_id as string;
    const status: ReviewStatus = decision.action === 'confirm' ? 'confirmado' : decision.action === 'discard' ? 'descartado' : 'corregido';
    return this.tx('decisión', () => {
      const old: Record<string, unknown> = { reviewStatus: row.estado_revision };
      const table = kind === 'lane' ? 'carril' : 'banda';
      if (decision.action === 'correct') {
        const nv = (decision.newValue ?? {}) as Record<string, unknown>;
        if (kind === 'lane') {
          if (nv.type !== undefined) {
            if (!LANE_TYPES.includes(nv.type as LaneType)) throw new ValidationError('Tipo de carril no válido.');
            old.type = row.tipo;
            this.db.prepare('UPDATE carril SET tipo = ? WHERE id = ?').run(nv.type, id);
          }
        } else {
          if ('molecularWeight' in nv) {
            const mw = nv.molecularWeight as { value: number; unit: string } | null;
            old.molecularWeight = row.peso_molecular === null ? null : { value: row.peso_molecular, unit: row.unidad_peso };
            this.db
              .prepare('UPDATE banda SET peso_molecular = ?, unidad_peso = ? WHERE id = ?')
              .run(mw?.value ?? null, mw?.unit ?? null, id);
          }
          if (typeof nv.yCenter === 'number') {
            old.yCenter = row.y_centro;
            this.db.prepare('UPDATE banda SET y_centro = ? WHERE id = ?').run(nv.yCenter, id);
          }
          if (nv.box) {
            const bx = nv.box as { x: number; y: number; width: number; height: number };
            old.box = { x: row.caja_x, y: row.caja_y, width: row.caja_ancho, height: row.caja_alto };
            this.db
              .prepare('UPDATE banda SET caja_x = ?, caja_y = ?, caja_ancho = ?, caja_alto = ? WHERE id = ?')
              .run(bx.x, bx.y, bx.width, bx.height, id);
          }
        }
      }
      this.db.prepare(`UPDATE ${table} SET estado_revision = ? WHERE id = ?`).run(status, id);
      const analystId = this.analystId(analyst);
      const decisionId = Number(
        this.db
          .prepare(
            `INSERT INTO decision_revision (analisis_id, carril_id, banda_id, accion, valor_anterior_json, valor_nuevo_json, analista_id, decidida_en)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            analysisId, kind === 'lane' ? id : null, kind === 'band' ? id : null, decision.action,
            JSON.stringify(old), json(decision.newValue), analystId, decision.decidedAt || this.iso(),
          ).lastInsertRowid,
      );
      this.audit(analysisId, analyst, `review_${decision.action}`, table, String(id), JSON.stringify(old), json(decision.newValue) ?? status);
      this.refreshStatus(analysisId);
      return { id: decisionId };
    });
  }

  /** undoLastDecision (RF-16): deshace la última decisión vigente del análisis. */
  undoLastDecision(analysisId: string, analyst: string): ReviewDecisionRecord {
    this.requireAnalysis(analysisId);
    const row = this.db
      .prepare(`SELECT * FROM decision_revision WHERE analisis_id = ? AND deshecha = 0 AND ${ON_CURRENT_RESULT} ORDER BY id DESC LIMIT 1`)
      .get(analysisId) as Row | undefined;
    if (!row) throw new NothingToUndoError();
    return this.tx('deshacer', () => {
      const old = parse<Record<string, unknown>>(row.valor_anterior_json) ?? {};
      const kind = row.carril_id !== null ? 'lane' : 'band';
      const id = (row.carril_id ?? row.banda_id) as number;
      if (kind === 'lane') {
        this.db.prepare('UPDATE carril SET estado_revision = ?, tipo = COALESCE(?, tipo) WHERE id = ?').run(old.reviewStatus, (old.type as string) ?? null, id);
      } else {
        this.db.prepare('UPDATE banda SET estado_revision = ? WHERE id = ?').run(old.reviewStatus, id);
        if ('molecularWeight' in old) {
          const mw = old.molecularWeight as { value: number; unit: string } | null;
          this.db.prepare('UPDATE banda SET peso_molecular = ?, unidad_peso = ? WHERE id = ?').run(mw?.value ?? null, mw?.unit ?? null, id);
        }
        if (typeof old.yCenter === 'number') this.db.prepare('UPDATE banda SET y_centro = ? WHERE id = ?').run(old.yCenter, id);
        if (old.box) {
          const bx = old.box as { x: number; y: number; width: number; height: number };
          this.db.prepare('UPDATE banda SET caja_x = ?, caja_y = ?, caja_ancho = ?, caja_alto = ? WHERE id = ?').run(bx.x, bx.y, bx.width, bx.height, id);
        }
      }
      this.db.prepare('UPDATE decision_revision SET deshecha = 1 WHERE id = ?').run(row.id);
      this.audit(analysisId, analyst, 'undo_decision', kind === 'lane' ? 'carril' : 'banda', String(id), json(parse(row.valor_nuevo_json)), JSON.stringify(old));
      this.refreshStatus(analysisId);
      return this.mapDecision({ ...row, deshecha: 1 }, analyst);
    });
  }

  private mapDecision(r: Row, analystName?: string): ReviewDecisionRecord {
    const name =
      analystName ?? ((this.db.prepare('SELECT nombre FROM analista WHERE id = ?').get(r.analista_id) as Row).nombre as string);
    return {
      id: r.id as number,
      itemId: r.carril_id !== null ? `lane:${r.carril_id}` : `band:${r.banda_id}`,
      action: r.accion as ReviewDecision['action'],
      newValue: parse(r.valor_nuevo_json),
      oldValue: parse(r.valor_anterior_json),
      analyst: name,
      decidedAt: r.decidida_en as string,
      undone: r.deshecha === 1,
    };
  }

  // ---- Consulta ---------------------------------------------------------------------

  /** getAnalysis (RF-20): análisis completo con imagen, especificación, resultado y revisiones. */
  getAnalysis(id: string): AnalysisDetail {
    const a = this.requireAnalysis(id);
    const img = this.db.prepare('SELECT * FROM imagen WHERE analisis_id = ?').get(id) as Row;
    const localPath = toAbsolute(this.dataDir, img.ruta_local as string);
    const previewPath = join(dirname(localPath), 'preview.png');
    const image: ImageInfo = {
      localPath,
      format: img.formato as ImageInfo['format'],
      width: img.ancho_px as number,
      height: img.alto_px as number,
      sha256: img.sha256 as string,
      importedAt: img.importada_en as string,
      ...(existsSync(previewPath) ? { previewPath } : {}),
    };
    const decisions = (
      this.db.prepare(`SELECT * FROM decision_revision WHERE analisis_id = ? AND ${ON_CURRENT_RESULT} ORDER BY id`).all(id) as Row[]
    ).map((r) => this.mapDecision(r));
    const result = this.readResult(id, decisions);
    const audit = (
      this.db
        .prepare(
          `SELECT u.*, n.nombre AS analista FROM auditoria u LEFT JOIN analista n ON n.id = u.analista_id
           WHERE u.analisis_id = ? ORDER BY u.id`,
        )
        .all(id) as Row[]
    ).map(
      (r): AuditEntry => ({
        action: r.accion as string,
        analyst: (r.analista as string | null) ?? '',
        at: r.ocurrida_en as string,
        oldValue: (r.valor_anterior as string | null) ?? null,
        newValue: (r.valor_nuevo as string | null) ?? null,
        entity: r.entidad as string,
        entityId: (r.entidad_id as string | null) ?? null,
      }),
    );
    const jobs = (this.db.prepare('SELECT * FROM trabajo WHERE analisis_id = ? ORDER BY enviado_en').all(id) as Row[]).map(
      (r): JobRecord => ({
        jobId: r.id as string,
        task: r.tarea as Task,
        state: r.estado as JobState,
        stage: r.etapa as string | null,
        sentAt: r.enviado_en as string,
        finishedAt: r.finalizado_en as string | null,
        errorCode: r.error_codigo as string | null,
      }),
    );
    const exports = (this.db.prepare('SELECT * FROM exportacion WHERE analisis_id = ? ORDER BY id').all(id) as Row[]).map(
      (r): ExportRecord => ({
        id: r.id as number,
        folder: r.carpeta_destino as string,
        exportedAt: r.exportada_en as string,
        ok: r.resultado === 'ok',
        errorMessage: r.mensaje_error as string | null,
        files: (
          this.db.prepare('SELECT formato, nombre_archivo FROM archivo_exportado WHERE exportacion_id = ?').all(r.id) as Row[]
        ).map((f) => ({ format: f.formato as ExportFormat, fileName: f.nombre_archivo as string })),
      }),
    );
    return {
      analysis: this.mapAnalysis(a),
      image,
      spec: this.readSpec(id),
      ...(result ? { result } : {}),
      decisions,
      audit,
      exports,
      jobs,
      pendingCount: this.pendingCount(id),
    };
  }

  private readResult(analysisId: string, decisions: ReviewDecisionRecord[]): ResultDetail | undefined {
    const r = this.db.prepare('SELECT * FROM resultado WHERE analisis_id = ? AND vigente = 1').get(analysisId) as Row | undefined;
    if (!r) return undefined;
    const lastBy = new Map<string, ReviewDecisionRecord>();
    for (const d of decisions) if (!d.undone) lastBy.set(d.itemId, d);
    const lanes = (this.db.prepare('SELECT * FROM carril WHERE resultado_id = ? ORDER BY indice').all(r.id) as Row[]).map(
      (c): LaneDetail => {
        const bands = (this.db.prepare('SELECT * FROM banda WHERE carril_id = ? ORDER BY id').all(c.id) as Row[]).map(
          (b, i): BandDetail => {
            const itemId = `band:${b.id}`;
            const dec = lastBy.get(itemId);
            return {
              id: `b-${c.indice}-${i + 1}`,
              itemId,
              laneIndex: c.indice as number,
              box: { x: b.caja_x as number, y: b.caja_y as number, width: b.caja_ancho as number, height: b.caja_alto as number },
              yCenter: b.y_centro as number,
              confidence: b.confianza as number,
              molecularWeight:
                b.peso_molecular === null ? null : { value: b.peso_molecular as number, unit: b.unidad_peso as 'bp' | 'kDa' },
              questionable: b.cuestionable === 1,
              reasons: parse<string[]>(b.motivos_json) ?? [],
              reviewStatus: b.estado_revision as ReviewStatus,
              ...(dec ? { decision: dec } : {}),
            };
          },
        );
        const laneDecision = lastBy.get(`lane:${c.id}`);
        return {
          index: c.indice as number,
          itemId: `lane:${c.id}`,
          ...(laneDecision ? { decision: laneDecision } : {}),
          box: { x: c.caja_x as number, y: c.caja_y as number, width: c.caja_ancho as number, height: c.caja_alto as number },
          type: c.tipo as LaneType,
          signal: c.senal as LaneDetail['signal'],
          confidence: c.confianza as number,
          questionable: c.cuestionable === 1,
          reasons: parse<string[]>(c.motivos_json) ?? [],
          reviewStatus: c.estado_revision as ReviewStatus,
          bands,
        };
      },
    );
    return {
      resultId: r.id as number,
      jobId: r.trabajo_id as string,
      model: { name: r.modelo_nombre as string, version: r.modelo_version as string },
      receivedAt: r.recibido_en as string,
      lanes,
      summary: parse(r.resumen_json) ?? { laneCount: lanes.length, bandCount: 0, questionableCount: 0 },
      warnings: parse(r.advertencias_json) ?? [],
    };
  }

  private where(filters: AnalysisFilters): { sql: string; params: unknown[] } {
    const conds: string[] = [];
    const params: unknown[] = [];
    const like = (s: string) => `%${s.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    if (filters.text?.trim()) {
      conds.push("(a.codigo_muestra LIKE ? ESCAPE '\\' OR n.nombre LIKE ? ESCAPE '\\' OR a.descripcion LIKE ? ESCAPE '\\')");
      const t = like(filters.text);
      params.push(t, t, t);
    }
    if (filters.sampleCode?.trim()) {
      conds.push("a.codigo_muestra LIKE ? ESCAPE '\\'");
      params.push(like(filters.sampleCode));
    }
    if (filters.analyst?.trim()) {
      conds.push("n.nombre LIKE ? ESCAPE '\\'");
      params.push(like(filters.analyst));
    }
    if (filters.description?.trim()) {
      conds.push("a.descripcion LIKE ? ESCAPE '\\'");
      params.push(like(filters.description));
    }
    if (filters.from) {
      conds.push('a.creado_en >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      conds.push('a.creado_en <= ?');
      params.push(filters.to);
    }
    if (filters.status) {
      conds.push('a.estado = ?');
      params.push(filters.status);
    }
    return { sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
  }

  /** listAnalyses (RF-19, RNF-REN-02): lista paginada, la más reciente primero. */
  listAnalyses(filters: AnalysisFilters = {}, page: Page = { limit: 50, offset: 0 }): AnalysisSummary[] {
    const w = this.where(filters);
    const rows = this.db
      .prepare(
        `SELECT a.id, a.codigo_muestra, a.creado_en, a.descripcion, a.estado, a.resultado_obsoleto, a.version_modelo,
                n.nombre AS analista,
                (SELECT COUNT(*) FROM carril c JOIN resultado r ON r.id = c.resultado_id
                  WHERE r.analisis_id = a.id AND r.vigente = 1 AND c.estado_revision = 'pendiente') +
                (SELECT COUNT(*) FROM banda b JOIN carril c ON c.id = b.carril_id JOIN resultado r ON r.id = c.resultado_id
                  WHERE r.analisis_id = a.id AND r.vigente = 1 AND b.estado_revision = 'pendiente') AS pendientes
         FROM analisis a JOIN analista n ON n.id = a.analista_id ${w.sql}
         ORDER BY a.creado_en DESC, a.id LIMIT ? OFFSET ?`,
      )
      .all(...w.params, Math.max(1, page.limit), Math.max(0, page.offset)) as Row[];
    return rows.map((r) => ({
      id: r.id as string,
      sampleCode: r.codigo_muestra as string,
      analyst: r.analista as string,
      createdAt: r.creado_en as string,
      ...(r.descripcion ? { description: r.descripcion as string } : {}),
      status: r.estado as AnalysisStatus,
      stale: r.resultado_obsoleto === 1,
      ...(r.version_modelo ? { modelVersion: r.version_modelo as string } : {}),
      pendingCount: r.pendientes as number,
    }));
  }

  /** Total de análisis que cumplen los filtros (para paginar). */
  countAnalyses(filters: AnalysisFilters = {}): number {
    const w = this.where(filters);
    return (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM analisis a JOIN analista n ON n.id = a.analista_id ${w.sql}`)
        .get(...w.params) as Row
    ).n as number;
  }

  /** deleteAnalysis: borra el registro y la copia local; no toca los archivos exportados. */
  async deleteAnalysis(id: string): Promise<void> {
    this.requireAnalysis(id);
    const img = this.db.prepare('SELECT ruta_local FROM imagen WHERE analisis_id = ?').get(id) as Row | undefined;
    // La ruta se valida ANTES de borrar nada: con una ruta inválida no se elimina ni el registro ni ninguna carpeta.
    const dir = img ? dirname(toAbsolute(this.dataDir, img.ruta_local as string)) : null;
    this.tx('eliminar análisis', () => {
      this.db.prepare('DELETE FROM analisis WHERE id = ?').run(id);
    });
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch((e) =>
        this.log.warn('no se pudo borrar la carpeta de la imagen', { error: e }),
      );
    }
  }

  /** backupHistory (RF-26). */
  backupHistory(dest: string): Promise<BackupReport> {
    return backupHistory(this, dest);
  }

  /** restoreHistory (RF-26, RNF-FIA-02). */
  restoreHistory(src: string): Promise<RestoreReport> {
    return restoreHistory(this, src);
  }

  // ---- Exportación (registro) -------------------------------------------------------

  /** Registra una exportación y, si salió bien, marca el análisis como `exported` (RF-24). */
  recordExport(
    analysisId: string,
    folder: string,
    files: { format: ExportFormat; fileName: string }[],
    error?: string,
  ): void {
    const resultRow = this.db.prepare('SELECT id FROM resultado WHERE analisis_id = ? AND vigente = 1').get(analysisId) as Row | undefined;
    if (!resultRow) throw new NotFoundError('El análisis no tiene un resultado vigente.');
    this.tx('exportación', () => {
      const exportId = Number(
        this.db
          .prepare(
            `INSERT INTO exportacion (analisis_id, resultado_id, carpeta_destino, exportada_en, resultado, mensaje_error)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(analysisId, resultRow.id, folder, this.iso(), error ? 'error' : 'ok', error ?? null).lastInsertRowid,
      );
      const ins = this.db.prepare('INSERT OR REPLACE INTO archivo_exportado (exportacion_id, formato, nombre_archivo) VALUES (?, ?, ?)');
      for (const f of files) ins.run(exportId, f.format, f.fileName);
      if (!error) this.db.prepare("UPDATE analisis SET estado = 'exported' WHERE id = ?").run(analysisId);
    });
  }

  /** Quita carpetas de imágenes importadas que ningún análisis referencia (p. ej. importaciones abandonadas). */
  async cleanupOrphanImages(): Promise<number> {
    const { readdir } = await import('node:fs/promises');
    const used = new Set(
      (this.db.prepare('SELECT ruta_local FROM imagen').all() as Row[]).map((r) => (r.ruta_local as string).split('/')[1]),
    );
    let removed = 0;
    for (const e of await readdir(this.imagesDir, { withFileTypes: true })) {
      if (e.isDirectory() && !used.has(e.name)) {
        await rm(join(this.imagesDir, e.name), { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }
}
