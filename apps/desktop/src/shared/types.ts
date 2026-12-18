// Tipos compartidos del contrato de funciones v0.1 (+ openapi.yaml).
// Coordenadas en píxeles de la imagen original, origen arriba a la izquierda.
// Fechas ISO 8601 con zona horaria; identificadores UUID v4.

export type LaneType = 'marker' | 'control' | 'sample' | 'empty' | 'excluded';
export type Signal = 'present' | 'absent' | 'empty' | 'excluded';
export type ImageFormat = 'tiff' | 'png' | 'jpeg';
export type WeightUnit = 'bp' | 'kDa';
export type Task = 'lanes' | 'full';
export type AnalysisStatus =
  | 'draft'
  | 'processing'
  | 'results_pending_review'
  | 'reviewed'
  | 'exported';
export type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired';
export type JobStage = 'preparing' | 'lanes' | 'bands' | 'molecular_weight';
export type ReviewStatus = 'automatico' | 'pendiente' | 'confirmado' | 'descartado' | 'corregido';
export type ReviewAction = 'confirm' | 'discard' | 'correct';
export type ExportFormat = 'pdf' | 'csv' | 'png';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MolecularWeight {
  value: number;
  unit: WeightUnit;
}

export interface Marker {
  name: string;
  unit: WeightUnit;
  /** Pesos conocidos del marcador, de mayor a menor. */
  weights: number[];
  /** Fabricante (D-88), p. ej. `NEB`. */
  manufacturer?: string;
  /** Número de catálogo (D-88), p. ej. `N3231`. */
  catalog?: string;
  /** ng de cada banda, ya escalados a la cantidad cargada; mismo orden que `weights` (D-88). */
  bandMassesNg?: number[];
}

/**
 * Origen de la muestra (D-88). Equivale a `sampleOrigin` de la concordancia de Importar:
 * `pcr` = PCR · `adn` = extracción de ADN genómico · `proteina` = extracción de proteínas.
 */
export type SampleType = 'pcr' | 'adn' | 'proteina';

/** Tipo de análisis (D-88, concordancia de Importar): fija la unidad, bp para ADN y kDa para proteína. */
export type AnalysisType = 'dna' | 'protein';

/** Banda que busca el analista (D-88). */
export interface TargetBand {
  value: number;
  unit: WeightUnit;
  /** Tolerancia en porcentaje; por defecto 10. */
  tolerancePct?: number;
  /** Valor distinto para algunos carriles. */
  perLane?: { index: number; value: number }[];
}

export interface Spec {
  crop?: Box;
  rotationDeg?: number;
  laneCount?: number;
  laneSeparatorsX?: number[];
  lanes?: { index: number; type: LaneType }[];
  noiseZone?: Box;
  bandThreshold: number;
  questionableThreshold: number;
  marker?: Marker;
  /** D-88 (opcionales): tipo de análisis, origen de la muestra, banda buscada y carriles blanco (control negativo). */
  analysisType?: AnalysisType;
  sampleType?: SampleType;
  target?: TargetBand;
  blankLanes?: number[];
}

export interface ImageInfo {
  localPath: string;
  format: ImageFormat;
  width: number;
  height: number;
  sha256: string;
  importedAt: string;
  /** PNG de 8 bits para mostrar en la interfaz (los TIFF de 16 bits no se ven en el navegador). */
  previewPath?: string;
}

export interface Band {
  id: string;
  box: Box;
  yCenter: number;
  confidence: number;
  molecularWeight: MolecularWeight | null;
  questionable: boolean;
  reasons: string[];
  /** ADN estimado (D-88): lo calcula el motor con la intensidad y el marcador; null si no se pudo. */
  dna?: DnaEstimate | null;
}

/** Estimación de ADN de una banda, en ng, con su rango probable. */
export interface DnaEstimate {
  ng: number;
  low: number;
  high: number;
}

export interface Lane {
  index: number;
  box: Box;
  type: LaneType;
  signal: Signal;
  confidence: number;
  questionable: boolean;
  reasons: string[];
  bands: Band[];
}

export type WarningCode = 'no_valid_marker' | 'saturated_image' | 'blurry_image' | 'incomplete_gel';

export interface Warning {
  code: WarningCode;
  message: string;
}

export interface AnalysisResult {
  jobId: string;
  task: Task;
  model: { name: string; version: string };
  image: { width: number; height: number };
  appliedSpec: Spec;
  lanes: Lane[];
  summary: {
    laneCount: number;
    bandCount: number;
    questionableCount: number;
    markerLaneIndex?: number | null;
  };
  warnings: Warning[];
}

export interface HealthInfo {
  status: 'ok' | 'degraded';
  /** Motivo del estado degraded (p. ej. el modelo configurado no cargó). */
  warning?: string;
  apiVersion: string;
  model: { name: string; version: string; loaded: boolean };
  acceptedFormats: string[];
  limits: { maxImageBytes: number; jobTtlSeconds: number };
  queue: { pending: number; running: number };
}

export interface JobMetadata {
  imageSha256: string;
  format: ImageFormat;
  width: number;
  height: number;
  clientVersion: string;
}

export interface JobAccepted {
  jobId: string;
  state: JobState;
  queuePosition?: number;
  expiresAt: string;
}

export interface JobStatus {
  jobId: string;
  task?: Task;
  state: JobState;
  stage?: JobStage | null;
  progress: number;
  queuePosition?: number;
  cancellable: boolean;
  createdAt?: string;
  updatedAt?: string;
  expiresAt?: string;
  error?: ProblemDetails;
  /** Segundos sugeridos por el servidor antes de volver a consultar (cabecera Retry-After). */
  retryAfterSeconds?: number;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code: string;
  jobId?: string;
}

// ---- Persistencia local (M3) ----------------------------------------------------------

export interface Analysis {
  id: string;
  sampleCode: string;
  analyst: string;
  createdAt: string;
  description?: string;
  notes?: string;
  status: AnalysisStatus;
  modelVersion?: string;
  /** resultado_obsoleto (RF-17). */
  stale: boolean;
}

export interface AnalysisMeta {
  sampleCode: string;
  analyst: string;
  description?: string;
  notes?: string;
  /** Ruta original del archivo importado (solo informativa). */
  sourcePath?: string;
}

export interface ReviewDecision {
  /** "lane:<id>" o "band:<id>" (D-07). */
  itemId: string;
  action: ReviewAction;
  newValue?: unknown;
  analyst: string;
  decidedAt: string;
}

export interface ReviewDecisionRecord extends ReviewDecision {
  id: number;
  oldValue?: unknown;
  undone: boolean;
}

export interface AuditEntry {
  action: string;
  analyst: string;
  at: string;
  oldValue: string | null;
  newValue: string | null;
  entity?: string;
  entityId?: string | null;
}

export interface BandDetail extends Band {
  itemId: string;
  laneIndex: number;
  reviewStatus: ReviewStatus;
  decision?: ReviewDecisionRecord;
}

export interface LaneDetail extends Omit<Lane, 'bands'> {
  itemId: string;
  reviewStatus: ReviewStatus;
  decision?: ReviewDecisionRecord;
  bands: BandDetail[];
}

export interface ResultDetail {
  resultId: number;
  jobId: string;
  model: { name: string; version: string };
  receivedAt: string;
  lanes: LaneDetail[];
  summary: AnalysisResult['summary'];
  warnings: Warning[];
}

export interface JobRecord {
  jobId: string;
  task: Task;
  state: JobState;
  stage?: string | null;
  sentAt: string;
  finishedAt?: string | null;
  errorCode?: string | null;
}

export interface ExportRecord {
  id: number;
  folder: string;
  exportedAt: string;
  ok: boolean;
  errorMessage?: string | null;
  files: { format: ExportFormat; fileName: string }[];
}

export interface AnalysisDetail {
  analysis: Analysis;
  image: ImageInfo;
  spec: Spec;
  result?: ResultDetail;
  decisions: ReviewDecisionRecord[];
  audit: AuditEntry[];
  exports: ExportRecord[];
  jobs: JobRecord[];
  /** Cantidad de elementos cuestionables aún sin decisión. */
  pendingCount: number;
}

export interface AnalysisSummary {
  id: string;
  sampleCode: string;
  analyst: string;
  createdAt: string;
  description?: string;
  status: AnalysisStatus;
  stale: boolean;
  modelVersion?: string;
  pendingCount: number;
}

export interface AnalysisFilters {
  /** Búsqueda libre en código, analista y descripción. */
  text?: string;
  sampleCode?: string;
  analyst?: string;
  description?: string;
  /** Fechas ISO (inclusive). */
  from?: string;
  to?: string;
  status?: AnalysisStatus;
}

export interface Page {
  limit: number;
  offset: number;
}

export interface Defaults {
  apiUrl: string;
  marker: Marker;
  bandThreshold: number;
  questionableThreshold: number;
  exportFolder: string;
  exportFormats: ExportFormat[];
}

export interface BackupReport {
  path: string;
  createdAt: string;
  analyses: number;
  files: number;
  bytes: number;
}

export interface RestoreReport {
  restoredAnalyses: number;
  restoredFiles: number;
  /** Archivos listados en el respaldo que no están en la carpeta de respaldo. */
  missingFiles: string[];
  /** Archivos presentes pero con huella SHA-256 distinta a la del manifiesto. */
  corruptFiles: string[];
  /** Imágenes referenciadas por la base restaurada cuyo archivo no existe. */
  brokenReferences: number;
  /** Respaldo automático del historial anterior, creado antes de reemplazarlo (A1). */
  previousBackup?: string;
}

// ---- Exportación (M4) -----------------------------------------------------------------

export interface ExportRequest {
  analysisId: string;
  formats: ExportFormat[];
  destFolder: string;
  csvBom?: boolean;
  /** Dialecto del CSV (D-86); por defecto `standard`. */
  csvDialect?: CsvDialect;
  /** Foto base sin anotaciones (D-88); por defecto `none`. */
  basePhoto?: BasePhoto;
  /** ADN informado en el PDF (D-88): de la banda buscada o total del carril. */
  dnaMode?: DnaMode;
}

export type BasePhoto = 'none' | 'color' | 'grayscale';
export type DnaMode = 'target' | 'total';

/** `excel-es`: `;` como separador y coma decimal (Excel en español). */
export type CsvDialect = 'standard' | 'excel-es';

export interface ExportedFile {
  format: ExportFormat;
  fileName: string;
  path: string;
}

export interface ExportReport {
  destFolder: string;
  files: ExportedFile[];
  exportedAt: string;
}
