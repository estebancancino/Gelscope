// M4 · datos del laboratorio para las plantillas (D-88): tipo de muestra, banda buscada, blanco y
// ADN estimado. Se leen de la especificación y del resultado; todos son opcionales, y si faltan la
// exportación omite esa parte sin fallar.
import { findPreset } from '../../shared/markers';
import type { AnalysisDetail, AnalysisType, BandDetail, DnaEstimate, DnaMode, LaneDetail, Marker, SampleType, TargetBand } from '../../shared/types';

/** Etiquetas visibles acordadas con Importar (concordancia, sección 3). */
export const SAMPLE_TYPE_LABEL: Record<SampleType, string> = { pcr: 'PCR', adn: 'Extracción de ADN genómico', proteina: 'Extracción de proteínas' };
export const ANALYSIS_TYPE_LABEL: Record<AnalysisType, string> = { dna: 'Análisis de ADN', protein: 'Análisis de proteínas' };

/** «Banda buscada» para ADN, «Proteína buscada» para proteína (por el tipo de análisis o, si falta, por la unidad). */
export const targetLabel = (analysisType: AnalysisType | undefined, t: TargetBand): string =>
  (analysisType ?? (t.unit === 'kDa' ? 'protein' : 'dna')) === 'protein' ? 'Proteína buscada' : 'Banda buscada';

/** Marcador para el informe: nombre, fabricante y catálogo (del análisis o de la lista de marcadores NEB). */
export function markerText(m: Marker): string {
  const p = findPreset(m.name);
  const maker = [m.manufacturer ?? p?.manufacturer, m.catalog ?? p?.catalog].filter(Boolean).join(' ');
  return `${m.name}${maker ? ` (${maker})` : ''}`;
}
export const DEFAULT_TOLERANCE = 10;

export interface ReportExtras {
  analysisType?: AnalysisType;
  sampleType?: SampleType;
  target?: TargetBand;
  blankLanes: number[];
  /** ADN estimado por banda (itemId → estimación). */
  dnaByBand: Record<string, DnaEstimate>;
  dnaMode: DnaMode;
}

/** Reúne los datos D-88 del análisis. `dnaMode` viene de la opción de Exportar. */
export function reportExtras(detail: AnalysisDetail, dnaMode?: DnaMode): ReportExtras {
  const spec = detail.spec;
  const dnaByBand: Record<string, DnaEstimate> = {};
  for (const l of detail.result?.lanes ?? []) for (const b of l.bands) if (b.dna) dnaByBand[b.itemId] = b.dna;
  return {
    analysisType: spec.analysisType,
    sampleType: spec.sampleType,
    target: spec.target,
    blankLanes: spec.blankLanes ?? [],
    dnaByBand,
    dnaMode: dnaMode ?? (spec.target ? 'target' : 'total'),
  };
}

const counts = (b: BandDetail) => b.reviewStatus !== 'descartado';

export const targetText = (t: TargetBand): string =>
  `${t.value} ${t.unit} ±${t.tolerancePct ?? DEFAULT_TOLERANCE} %${t.perLane?.length ? ' (con valores por carril)' : ''}`;

export interface TargetMatch {
  laneIndex: number;
  wanted: number;
  band?: BandDetail;
}

/**
 * En cada carril de muestra (no el marcador ni el blanco), la banda no descartada más cercana al peso
 * buscado dentro de la tolerancia.
 */
export function matchTarget(detail: AnalysisDetail, extras: ReportExtras): TargetMatch[] {
  const t = extras.target;
  if (!t || !detail.result) return [];
  const tol = (t.tolerancePct ?? DEFAULT_TOLERANCE) / 100;
  return detail.result.lanes
    .filter((l) => l.type === 'sample' && !extras.blankLanes.includes(l.index))
    .map((l) => {
      const wanted = t.perLane?.find((p) => p.index === l.index)?.value ?? t.value;
      let best: BandDetail | undefined;
      let bestErr = Infinity;
      for (const b of l.bands.filter(counts)) {
        const mw = b.molecularWeight;
        if (!mw || mw.unit !== t.unit) continue;
        const err = Math.abs(mw.value - wanted) / wanted;
        if (err <= tol && err < bestErr) {
          best = b;
          bestErr = err;
        }
      }
      return { laneIndex: l.index, wanted, band: best };
    });
}

/** Blancos con bandas no descartadas: posible contaminación. */
export function contaminatedBlanks(detail: AnalysisDetail, extras: ReportExtras): LaneDetail[] {
  return (detail.result?.lanes ?? []).filter((l) => extras.blankLanes.includes(l.index) && l.bands.some(counts));
}

/** ADN total del carril: suma de las bandas no descartadas que tienen estimación. */
export function laneDna(lane: LaneDetail, extras: ReportExtras): DnaEstimate | undefined {
  const est = lane.bands.filter(counts).map((b) => extras.dnaByBand[b.itemId]).filter((e): e is DnaEstimate => !!e);
  if (est.length === 0) return undefined;
  return est.reduce((a, e) => ({ ng: a.ng + e.ng, low: a.low + e.low, high: a.high + e.high }), { ng: 0, low: 0, high: 0 });
}

export const fmtDna = (e: DnaEstimate): string => `${Math.round(e.ng)} (${Math.round(e.low)}–${Math.round(e.high)})`;
