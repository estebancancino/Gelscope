// Reescala resultados de la copia reducida (task = lanes) a las coordenadas de la imagen original.
import type { AnalysisResult, Box, Spec } from './types';

const r = (n: number, k: number): number => Math.round(n * k);
const box = (b: Box, k: number): Box => ({
  x: r(b.x, k),
  y: r(b.y, k),
  width: Math.max(1, r(b.width, k)),
  height: Math.max(1, r(b.height, k)),
});

export function rescaleSpec(spec: Spec, k: number): Spec {
  return {
    ...spec,
    ...(spec.crop ? { crop: box(spec.crop, k) } : {}),
    ...(spec.noiseZone ? { noiseZone: box(spec.noiseZone, k) } : {}),
    ...(spec.laneSeparatorsX ? { laneSeparatorsX: spec.laneSeparatorsX.map((x) => r(x, k)) } : {}),
  };
}

/** Multiplica por `k` todas las coordenadas (cajas, centros, separadores, recorte, zona de ruido). */
export function rescaleResult(
  res: AnalysisResult,
  k: number,
  original?: { width: number; height: number },
): AnalysisResult {
  if (k === 1) return res;
  return {
    ...res,
    image: original ?? { width: r(res.image.width, k), height: r(res.image.height, k) },
    appliedSpec: rescaleSpec(res.appliedSpec, k),
    lanes: res.lanes.map((l) => ({
      ...l,
      box: box(l.box, k),
      bands: l.bands.map((b) => ({ ...b, box: box(b.box, k), yCenter: b.yCenter * k })),
    })),
  };
}
