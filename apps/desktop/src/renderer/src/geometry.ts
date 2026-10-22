// Geometría de la vista Especificar (RF-09, RF-10). Coordenadas en píxeles de la imagen original.
import type { Box, LaneType, Marker, Spec } from '../../shared/types';

export const MIN_GAP = 5;

/** Región donde viven los carriles: el recorte, o la imagen completa. */
export function laneRegion(spec: Spec, width: number, height: number): Box {
  return spec.crop ?? { x: 0, y: 0, width, height };
}

/** Separadores válidos (dentro de la región, ordenados y sin repetidos). */
export function cleanSeparators(seps: number[] | undefined, region: Box): number[] {
  const out: number[] = [];
  for (const s of [...(seps ?? [])].sort((a, b) => a - b)) {
    const x = Math.round(s);
    if (x > region.x + MIN_GAP && x < region.x + region.width - MIN_GAP && (out.length === 0 || x - out[out.length - 1] >= MIN_GAP)) {
      out.push(x);
    }
  }
  return out;
}

export function laneBoxes(spec: Spec, width: number, height: number): Box[] {
  const r = laneRegion(spec, width, height);
  const edges = [r.x, ...cleanSeparators(spec.laneSeparatorsX, r), r.x + r.width];
  return edges.slice(0, -1).map((x0, i) => ({ x: x0, y: r.y, width: edges[i + 1] - x0, height: r.height }));
}

/** Mueve el separador *index* sin cruzar a sus vecinos. */
export function moveSeparator(seps: number[], index: number, x: number, region: Box): number[] {
  const lo = (index > 0 ? seps[index - 1] : region.x) + MIN_GAP;
  const hi = (index < seps.length - 1 ? seps[index + 1] : region.x + region.width) - MIN_GAP;
  const out = [...seps];
  out[index] = Math.round(Math.min(Math.max(x, lo), hi));
  return out;
}

/** Reparte `count` carriles en partes iguales dentro de la región. */
export function evenSeparators(count: number, region: Box): number[] {
  const n = Math.max(1, Math.floor(count));
  return Array.from({ length: n - 1 }, (_, i) => Math.round(region.x + (region.width * (i + 1)) / n));
}

/** Agrega un separador en el centro del carril más ancho. */
export function addSeparator(seps: number[], region: Box): number[] {
  const edges = [region.x, ...seps, region.x + region.width];
  const widths = edges.slice(0, -1).map((e, i) => edges[i + 1] - e);
  const i = widths.indexOf(Math.max(...widths));
  return [...seps, Math.round((edges[i] + edges[i + 1]) / 2)].sort((a, b) => a - b);
}

/** Ajusta la lista de tipos al número de carriles conservando los ya definidos. */
export function syncLaneTypes(spec: Spec, count: number): NonNullable<Spec['lanes']> {
  const byIndex = new Map((spec.lanes ?? []).map((l) => [l.index, l.type]));
  return Array.from({ length: count }, (_, i): { index: number; type: LaneType } => ({
    index: i + 1,
    type: byIndex.get(i + 1) ?? (i === 0 && spec.marker ? 'marker' : 'sample'),
  }));
}

/** Aplica nuevos separadores, actualizando el número de carriles y sus tipos. */
export function withSeparators(spec: Spec, seps: number[], width: number, height: number): Spec {
  const region = laneRegion(spec, width, height);
  const clean = cleanSeparators(seps, region);
  const next: Spec = { ...spec, laneSeparatorsX: clean, laneCount: clean.length + 1 };
  return { ...next, lanes: syncLaneTypes(next, clean.length + 1) };
}

export function parseWeights(text: string): number[] {
  return parseWeightsDetailed(text).weights;
}

/** «1,500» o «1.500»: podría ser 1,5 o mil quinientos; no se adivina, se pide aclarar. */
const AMBIGUOUS = /^\d{1,3}[.,]\d{3}$/;

/**
 * Como parseWeights, pero informa los fragmentos que no se entendieron (inválidos o ambiguos) en vez de
 * descartarlos en silencio: «10000,5000,3000» (comas sin espacio), «1.500», «1e3», «0», «1 000».
 */
export function parseWeightsDetailed(text: string): { weights: number[]; ignored: string[] } {
  const weights: number[] = [];
  const ignored: string[] = [];
  for (const token of text.split(/;|,\s+|\s+/).map((t) => t.trim()).filter(Boolean)) {
    const n = AMBIGUOUS.test(token) ? null : parseNumber(token);
    if (n === null) ignored.push(token);
    else weights.push(n);
  }
  return { weights, ignored };
}

/** Número escrito por una persona: acepta coma o punto decimal. null si no es un número mayor que cero. */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t) || AMBIGUOUS.test(text.trim())) return null;
  const n = Number(t);
  return n > 0 && Number.isFinite(n) ? n : null;
}

export const formatWeights = (w: number[]): string => w.join(', ');

/** Valida la especificación en pantalla; devuelve mensajes en español (vacío si es válida). */
export function specProblems(spec: Spec, width: number, height: number): string[] {
  const out: string[] = [];
  if (spec.crop) {
    const c = spec.crop;
    if (c.width < 10 || c.height < 10) out.push('El recorte es demasiado pequeño.');
    if (c.x + c.width > width || c.y + c.height > height || c.x < 0 || c.y < 0) out.push('El recorte sale de la imagen.');
  }
  if ((spec.rotationDeg ?? 0) < -45 || (spec.rotationDeg ?? 0) > 45) out.push('La rotación debe estar entre -45° y 45°.');
  const m: Marker | undefined = spec.marker;
  if (m && m.weights.length < 2) out.push('El marcador necesita al menos dos pesos.');
  if (m && m.weights.some((w, i) => i > 0 && w >= m.weights[i - 1])) out.push('Los pesos del marcador deben ir de mayor a menor.');
  return out;
}

export function clampBox(b: Box, width: number, height: number): Box {
  const x = Math.max(0, Math.min(Math.round(b.x), width - 1));
  const y = Math.max(0, Math.min(Math.round(b.y), height - 1));
  return {
    x,
    y,
    width: Math.max(1, Math.min(Math.round(b.width), width - x)),
    height: Math.max(1, Math.min(Math.round(b.height), height - y)),
  };
}

export function boxFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): Box {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** Convierte coordenadas de pantalla a píxeles de la imagen usando la matriz del SVG. */
export function clientToImage(svg: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } {
  const m = svg.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

/** URL `http://` hacia un equipo que no es local: el tráfico (imágenes y resultados) no iría cifrado (RNF-SEG-01). */
export function insecureRemote(url: string): boolean {
  const m = /^http:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url.trim());
  if (!m) return false;
  const host = m[1].toLowerCase();
  return !(host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost'));
}
