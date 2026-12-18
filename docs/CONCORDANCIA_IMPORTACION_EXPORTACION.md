# Concordancia Importar ↔ Exportar (D-88, D-89)

Qué datos del laboratorio captura hoy la app en **Importar** y **Especificar**, con qué nombres y valores quedan guardados, y cómo debe leerlos la **exportación** (PDF, PNG, CSV y plantillas). Contrato: D-88. Implementación de la captura y del guardado: D-89 (`docs/DECISIONES.md`).

## 1. Dónde leerlos

Todo vive en la especificación del análisis: `AnalysisDetail.spec` (tipo `Spec` en `src/shared/types.ts`). La exportación no necesita nada nuevo: `getAnalysis(id).spec` ya trae estos campos y los conserva al reabrir el análisis (migración 002). **Todos son opcionales**: un análisis antiguo, o uno donde no se llenaron, simplemente no los tiene (`undefined`).

## 2. Campos

| Concepto (lo que pidió el laboratorio) | Campo en `Spec` | Valores | Etiqueta visible | Se captura en |
|---|---|---|---|---|
| ADN o proteína | `analysisType` | `'dna'` · `'protein'` | «ADN» · «Proteína» | Importar y Especificar |
| Origen de la muestra | `sampleType` | `'pcr'` · `'adn'` · `'proteina'` | «PCR» · «Extracción de ADN genómico» · «Extracción de proteínas» | Importar y Especificar |
| Marcador elegido | `marker.name`, `marker.unit`, `marker.weights`, `marker.manufacturer`, `marker.catalog` | p. ej. `'100 bp DNA Ladder'`, `'bp'`, `[1517, …]`, `'NEB'`, `'N3231'` | «100 bp DNA Ladder (NEB N3231)» | Importar y Especificar |
| Masa por banda del marcador | `marker.bandMassesNg` | `number[]`, mismo orden que `weights` | — | **Aún no se captura** (falta saber cuánto marcador se carga) |
| Banda o proteína buscada | `target.value`, `target.unit` | número > 0; `'bp'` o `'kDa'` | «Tamaño de banda buscado (bp)» · «Peso de proteína buscado (kDa)» | Importar y Especificar |
| Tolerancia | `target.tolerancePct` | 0–100; por defecto 10 | «Tolerancia (%)» | Importar y Especificar |
| Valor buscado distinto en un carril | `target.perLane` | `[{ index, value }]` (solo los carriles que difieren del general) | columna «Buscada» de la tabla de carriles | Especificar |
| Carriles blanco (control negativo) | `blankLanes` | índices de carril, desde 1, ordenados | «Blanco» | Especificar (casilla en la tabla de carriles) |

Reglas que ya aplica la captura (y que `saveSpec` valida):

- `analysisType` fija la unidad: ADN → `bp`, Proteína → `kDa`. Con proteína, el marcador y la banda buscada **tienen** que estar en kDa.
- `sampleType` va de la mano con el tipo: `pcr`/`adn` son de ADN y `proteina` es de proteína. Si solo viene `sampleType`, el tipo se deduce de él (`effectiveAnalysisType` en `renderer/src/labData.ts`).
- Equivalencia con los nombres de la primera propuesta (`sampleOrigin`): `pcr` = `pcr`, `adn` = `genomic_dna_extraction`, `proteina` = `protein_extraction`.
- La banda buscada **no** se busca en el carril del marcador ni en los blancos (en la tabla se muestran con «—»).
- Un blanco es distinto de un «Control»: el tipo del carril (`lanes[].type`) no cambia; `blankLanes` es una marca aparte. Un control positivo sí lleva bandas.
- Si se quitan carriles en Especificar, se borran sus entradas de `blankLanes` y `target.perLane`.

## 3. Cómo mostrarlos en las exportaciones (acordado en D-88)

- **Identificación del informe:** tipo de análisis, origen, banda buscada (valor, unidad y ± tolerancia) y marcador con fabricante y catálogo. **Cada fila se omite si el dato no se capturó.**
- Usar las mismas etiquetas de la tabla de arriba. Para no duplicarlas, la exportación puede importar `SAMPLE_TYPE_LABEL` y `ANALYSIS_TYPE_LABEL` desde `renderer/src/labData.ts` (o moverlas a `src/shared/` si `m4/` no debe depender del renderer; avísenme y lo muevo).
- Para el valor buscado de un carril, usar `targetForLane(spec.target, index)` de `labData.ts` (devuelve el propio del carril o el general).
- Marcador: si `marker.manufacturer`/`catalog` vienen vacíos (marcador escrito a mano o análisis antiguo), `findPreset(marker.name)` de `src/shared/markers.ts` sirve para recuperarlos.
- Franja «banda buscada encontrada en / no encontrada en», alerta roja si un blanco tiene bandas no descartadas, fila resaltada y columna «ADN (ng)»: según D-88; dependen de `blankLanes` y `target` tal como quedan aquí.

## 4. Ejemplo de `spec` guardada

```json
{
  "bandThreshold": 0.5,
  "questionableThreshold": 0.7,
  "rotationDeg": 0,
  "lanes": [{ "index": 1, "type": "marker" }, { "index": 2, "type": "sample" }, { "index": 3, "type": "sample" }],
  "marker": { "name": "100 bp DNA Ladder", "unit": "bp", "weights": [1517, 1200, 1000, 900, 800, 700, 600, 517, 500, 400, 300, 200, 100], "manufacturer": "NEB", "catalog": "N3231" },
  "analysisType": "dna",
  "sampleType": "pcr",
  "target": { "value": 750, "unit": "bp", "tolerancePct": 10, "perLane": [{ "index": 3, "value": 800 }] },
  "blankLanes": [3]
}
```

## 5. Pendientes

- **Pesos NEB por confirmar** con la ficha técnica del producto que usa el laboratorio (`confirmed: false` en `shared/markers.ts`). El 50 bp (N3236) no tiene pesos cargados y por eso aparece deshabilitado.
- **Marcador de proteínas:** no hay ninguno en la lista. Con «Proteína» el marcador se ingresa a mano en kDa en Especificar.
- **`bandMassesNg`:** falta saber cuánto marcador se carga (µL, Quick-Load o diluido) para calcularlo.
- Fuera de esta parte (D-88): `openapi.yaml` y `schemas.py` de la API (hoy Pydantic descarta los campos desconocidos al enviar el trabajo) y el cálculo de `Band.dna` en el motor.
