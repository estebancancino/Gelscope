// Textos de la interfaz (español) y mensajes de error para el usuario.
import type {
  AnalysisStatus,
  JobStage,
  LaneDetail,
  LaneType,
  ReviewStatus,
  Signal,
  WarningCode,
} from '../../shared/types';

export const LANE_TYPE_LABEL: Record<LaneType, string> = {
  marker: 'Marcador de peso',
  control: 'Control',
  sample: 'Muestra',
  empty: 'Vacío',
  excluded: 'Excluido',
};

export const SIGNAL_LABEL: Record<Signal, string> = {
  present: 'Con bandas',
  absent: 'Sin bandas',
  empty: 'Vacío',
  excluded: 'Excluido',
};

/** Estado de revisión: nombre + símbolo, para no depender solo del color (RNF-USA-02). */
export const REVIEW_LABEL: Record<ReviewStatus, { text: string; icon: string }> = {
  automatico: { text: 'Automática', icon: '•' },
  pendiente: { text: 'Dudosa', icon: '?' },
  confirmado: { text: 'Confirmada', icon: '✓' },
  descartado: { text: 'Descartada', icon: '✗' },
  corregido: { text: 'Corregida', icon: '✎' },
};

export const STATUS_LABEL: Record<AnalysisStatus, string> = {
  draft: 'Borrador',
  processing: 'Procesando',
  results_pending_review: 'Pendiente de revisión',
  reviewed: 'Revisado',
  exported: 'Exportado',
};

export const STAGES: { id: JobStage; label: string }[] = [
  { id: 'preparing', label: 'Preparación de la imagen' },
  { id: 'lanes', label: 'Separación de carriles' },
  { id: 'bands', label: 'Detección de bandas' },
  { id: 'molecular_weight', label: 'Estimación del peso molecular' },
];

export const WARNING_LABEL: Record<WarningCode, string> = {
  no_valid_marker: 'No hay un marcador de peso válido: las bandas se muestran sin peso molecular.',
  saturated_image: 'La imagen está saturada; las bandas intensas pueden estar subestimadas.',
  blurry_image: 'La imagen parece desenfocada; revise las bandas con cuidado.',
  incomplete_gel: 'El gel parece cortado en el borde de la imagen.',
};

export const REASON_LABEL: Record<string, string> = {
  below_questionable_threshold: 'Confianza bajo el umbral',
  low_confidence_band: 'Contiene una banda dudosa',
  outside_marker_range: 'Fuera del rango del marcador',
  ambiguous_signal: 'Señal ambigua',
  marker_band_mismatch: 'Las bandas del marcador no coinciden con su escala',
};

const WEIGHT_UNITS = ['bp', 'kDa'] as const;
export { WEIGHT_UNITS };

/** El motor clásico solo se validó con geles sintéticos y falla con fotos reales (VERIFICACION §8.2). */
export function isClassic(modelName: string): boolean {
  return modelName.startsWith('gelscope-classic');
}

/** Mensaje para la persona usuaria a partir de cualquier error (los de Gelscope ya vienen en español). */
export function userMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'La operación fue cancelada.';
    const known = /Error$/.test(err.name) && err.name !== 'Error' && err.name !== 'TypeError' && err.name !== 'RangeError';
    return known ? err.message : `Ocurrió un error inesperado: ${err.message}`;
  }
  return 'Ocurrió un error inesperado.';
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatWeight(w: { value: number; unit: string } | null): string {
  return w ? `${Number(w.value.toPrecision(4))} ${w.unit}` : '—';
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Etiqueta del carril: completa si cabe en su ancho; si no, solo el número (evita que se pisen). */
export function laneLabel(l: Pick<LaneDetail, 'index' | 'type' | 'reviewStatus' | 'box'>, fs: number): string {
  const flag = l.reviewStatus === 'pendiente' ? ' ?' : '';
  const full = `${l.index} · ${LANE_TYPE_LABEL[l.type]}${flag}`;
  return full.length * fs * 0.58 + fs * 0.6 <= l.box.width ? full : `${l.index}${flag}`;
}
