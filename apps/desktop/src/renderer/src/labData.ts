// Datos del laboratorio (D-88): tipo de análisis, origen de la muestra, marcador NEB, banda buscada y blancos.
// Lógica pura que comparten Importar y Especificar (sin React), para poder probarla.
import type { AnalysisType, Marker, SampleType, Spec, TargetBand, WeightUnit } from '../../shared/types';
import { MARKER_PRESETS, type MarkerPreset } from '../../shared/markers';

export const ANALYSIS_TYPE_LABEL: Record<AnalysisType, string> = {
  dna: 'ADN',
  protein: 'Proteína',
};

/** Etiquetas acordadas en D-88 (concordancia Importar ↔ Exportar). */
export const SAMPLE_TYPE_LABEL: Record<SampleType, string> = {
  pcr: 'PCR',
  adn: 'Extracción de ADN genómico',
  proteina: 'Extracción de proteínas',
};

/** Tolerancia por defecto de la banda buscada (D-88). */
export const DEFAULT_TOLERANCE_PCT = 10;

/** ADN se mide en bp y proteína en kDa (D-88). */
export function unitFor(type: AnalysisType): WeightUnit {
  return type === 'protein' ? 'kDa' : 'bp';
}

/** Orígenes posibles para cada tipo de análisis. */
export function sampleTypesFor(type: AnalysisType): SampleType[] {
  return type === 'protein' ? ['proteina'] : ['pcr', 'adn'];
}

/** Tipo de análisis que corresponde a un origen. */
export function analysisTypeOf(sample: SampleType): AnalysisType {
  return sample === 'proteina' ? 'protein' : 'dna';
}

/** Tipo de análisis efectivo de la spec (explícito o deducido del origen). */
export function effectiveAnalysisType(spec: Pick<Spec, 'analysisType' | 'sampleType'>): AnalysisType | undefined {
  return spec.analysisType ?? (spec.sampleType ? analysisTypeOf(spec.sampleType) : undefined);
}

/** Texto del campo «buscado» según el tipo de análisis. */
export function targetLabel(type: AnalysisType | undefined): string {
  return type === 'protein' ? 'Peso de proteína buscado' : 'Tamaño de banda buscado';
}

/** Marcadores que se pueden elegir para un tipo de análisis (hoy solo hay de ADN). */
export function presetsFor(type: AnalysisType | undefined): readonly MarkerPreset[] {
  const unit = type ? unitFor(type) : undefined;
  return unit ? MARKER_PRESETS.filter((p) => p.unit === unit) : MARKER_PRESETS;
}

/** Marcador de la spec a partir de un preset. Lanza si el preset aún no tiene pesos (ficha pendiente). */
export function markerFromPreset(p: MarkerPreset): Marker {
  if (!p.weights) throw new Error(`El marcador «${p.name}» todavía no tiene sus pesos cargados.`);
  return { name: p.name, unit: p.unit, weights: [...p.weights], manufacturer: p.manufacturer, catalog: p.catalog };
}

/** Datos que se capturan en Importar. */
export interface LabData {
  analysisType?: AnalysisType;
  sampleType?: SampleType;
  /** Id de `MARKER_PRESETS`; sin él se conserva el marcador predeterminado (o se quita, si no calza con la unidad). */
  presetId?: string;
  target?: TargetBand;
}

/**
 * Aplica los datos del laboratorio sobre la spec recién creada. Si el marcador predeterminado no calza con la
 * unidad del tipo de análisis (p. ej. proteína con un marcador en bp), se quita: se ingresa en Especificar.
 */
export function applyLabData(spec: Spec, lab: LabData): Spec {
  const next: Spec = { ...spec };
  const type = lab.analysisType ?? (lab.sampleType ? analysisTypeOf(lab.sampleType) : undefined);
  if (type) next.analysisType = type;
  if (lab.sampleType) next.sampleType = lab.sampleType;
  const preset = lab.presetId ? MARKER_PRESETS.find((p) => p.id === lab.presetId) : undefined;
  if (preset) next.marker = markerFromPreset(preset);
  if (type && next.marker && next.marker.unit !== unitFor(type)) delete next.marker;
  if (lab.target && lab.target.value > 0) {
    next.target = { ...lab.target, unit: type ? unitFor(type) : lab.target.unit };
  }
  return next;
}

/** Valor buscado para un carril: el propio si lo tiene, si no el general. */
export function targetForLane(target: TargetBand | undefined, laneIndex: number): number | undefined {
  if (!target) return undefined;
  return target.perLane?.find((p) => p.index === laneIndex)?.value ?? target.value;
}

/** Cambia (o quita, con `null`) el valor buscado de un carril. */
export function setLaneTarget(target: TargetBand, laneIndex: number, value: number | null): TargetBand {
  const rest = (target.perLane ?? []).filter((p) => p.index !== laneIndex);
  const perLane = value !== null && value > 0 && value !== target.value ? [...rest, { index: laneIndex, value }] : rest;
  perLane.sort((a, b) => a.index - b.index);
  const next: TargetBand = { ...target };
  if (perLane.length) next.perLane = perLane;
  else delete next.perLane;
  return next;
}

/** Marca o desmarca un carril como blanco (control negativo, D-88). */
export function toggleBlank(spec: Spec, laneIndex: number, on: boolean): Spec {
  const set = new Set(spec.blankLanes ?? []);
  if (on) set.add(laneIndex);
  else set.delete(laneIndex);
  const next: Spec = { ...spec };
  if (set.size) next.blankLanes = [...set].sort((a, b) => a - b);
  else delete next.blankLanes;
  return next;
}

/** Problemas de los datos del laboratorio, con el mismo criterio que valida M3 al guardar. */
export function labProblems(spec: Spec): string[] {
  const out: string[] = [];
  const type = effectiveAnalysisType(spec);
  if (type && spec.marker && spec.marker.unit !== unitFor(type)) {
    out.push(`En un análisis de ${type === 'protein' ? 'proteínas' : 'ADN'} el marcador debe estar en ${unitFor(type)}.`);
  }
  const t = spec.target;
  if (t) {
    if (!(t.value > 0)) out.push('La banda buscada debe ser mayor que cero.');
    if (type && t.unit !== unitFor(type)) out.push(`La banda buscada debe estar en ${unitFor(type)}.`);
    if (t.tolerancePct !== undefined && !(t.tolerancePct > 0 && t.tolerancePct <= 100)) {
      out.push('La tolerancia de la banda buscada debe estar entre 0 y 100 %.');
    }
  }
  return out;
}

/** Quita blancos y valores por carril de carriles que ya no existen (p. ej. al quitar un separador). */
export function pruneLabLanes(spec: Spec, laneCount: number): Spec {
  const blanks = spec.blankLanes?.filter((i) => i <= laneCount);
  const perLane = spec.target?.perLane?.filter((p) => p.index <= laneCount);
  if (blanks?.length === spec.blankLanes?.length && perLane?.length === spec.target?.perLane?.length) return spec;
  const next: Spec = { ...spec };
  if (blanks?.length) next.blankLanes = blanks;
  else delete next.blankLanes;
  if (next.target) {
    next.target = { ...next.target };
    if (perLane?.length) next.target.perLane = perLane;
    else delete next.target.perLane;
  }
  return next;
}
