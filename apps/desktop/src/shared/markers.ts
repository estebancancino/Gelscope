// Marcadores de peso del laboratorio (D-88, concordancia Importar ↔ Exportar).
// Fuente única para los dos lados: Importar llena la lista con estos datos y la exportación los usa
// para mostrar fabricante y catálogo cuando el marcador del análisis coincide con uno de ellos.
//
// PESOS PRELIMINARES: copiados del documento de concordancia; hay que confirmarlos con la ficha técnica
// NEB del producto que usa el laboratorio. Ojo con los dobletes (500/517): NEB describe el 100 bp con
// 12 bandas, y si `weights` trae las dos del doblete por separado el motor puede calibrar mal.
import type { WeightUnit } from './types';

export type MarkerPresetId = 'neb_1kb' | 'neb_100bp' | 'neb_50bp';

export interface MarkerPreset {
  id: MarkerPresetId;
  name: string;
  manufacturer: string;
  catalog: string;
  unit: WeightUnit;
  /** Rango para mostrar en la lista. */
  range: string;
  /** De mayor a menor; `null` mientras falte la ficha técnica (no se puede elegir). */
  weights: number[] | null;
  /** `false` hasta verificar los pesos contra la ficha NEB. */
  confirmed: boolean;
  url: string;
}

export const MARKER_PRESETS: readonly MarkerPreset[] = [
  {
    id: 'neb_1kb',
    name: '1 kb DNA Ladder',
    manufacturer: 'NEB',
    catalog: 'N3232',
    unit: 'bp',
    range: '500 bp – 10 kb',
    weights: [10002, 8001, 6001, 5001, 4001, 3001, 2001, 1517, 1001, 517, 500],
    confirmed: false,
    url: 'https://www.neb.com/en/products/n3232-1-kb-dna-ladder',
  },
  {
    id: 'neb_100bp',
    name: '100 bp DNA Ladder',
    manufacturer: 'NEB',
    catalog: 'N3231',
    unit: 'bp',
    range: '100 bp – 1517 bp',
    weights: [1517, 1200, 1000, 900, 800, 700, 600, 517, 500, 400, 300, 200, 100],
    confirmed: false,
    url: 'https://www.neb.com/en/products/n3231-100-bp-dna-ladder',
  },
  {
    id: 'neb_50bp',
    name: '50 bp DNA Ladder',
    manufacturer: 'NEB',
    catalog: 'N3236',
    unit: 'bp',
    range: '50 bp – 1350 bp',
    weights: null,
    confirmed: false,
    url: 'https://www.neb.com/en/products/n3236-50-bp-dna-ladder',
  },
];

/** Busca el preset por nombre (sin distinguir mayúsculas). Sirve aunque el analista haya editado los pesos. */
export function findPreset(name: string | undefined): MarkerPreset | undefined {
  const n = name?.trim().toLowerCase();
  return n ? MARKER_PRESETS.find((p) => p.name.toLowerCase() === n) : undefined;
}
