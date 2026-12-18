// Vista Especificar (RF-09, RF-10, RF-11, RF-17) y datos del laboratorio (D-88).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnalysisType, Box, LaneType, SampleType, Spec } from '../../../shared/types';
import { findPreset, MARKER_PRESETS } from '../../../shared/markers';
import { GelCanvas, Field, Spinner } from '../components/widgets';
import { useApp } from '../context';
import {
  addSeparator,
  boxFromPoints,
  clampBox,
  clientToImage,
  evenSeparators,
  formatWeights,
  laneBoxes,
  laneRegion,
  moveSeparator,
  parseWeights,
  parseNumber,
  parseWeightsDetailed,
  specProblems,
  syncLaneTypes,
  withSeparators,
} from '../geometry';
import { LANE_TYPE_LABEL, WEIGHT_UNITS } from '../labels';
import {
  ANALYSIS_TYPE_LABEL,
  DEFAULT_TOLERANCE_PCT,
  effectiveAnalysisType,
  labProblems,
  markerFromPreset,
  presetsFor,
  pruneLabLanes,
  SAMPLE_TYPE_LABEL,
  sampleTypesFor,
  setLaneTarget,
  targetForLane,
  targetLabel,
  toggleBlank,
  unitFor,
} from '../labData';

type Tool = 'separadores' | 'recorte' | 'ruido';

export function Especificar() {
  const { api, orch, detail, imageUrl, reload, go, fail, notify } = useApp();
  const analysisId = detail!.analysis.id;
  const { width, height } = detail!.image;
  const [spec, setSpec] = useState<Spec>(detail!.spec);
  const [tool, setTool] = useState<Tool>('separadores');
  const [selectedSep, setSelectedSep] = useState<number | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [previous, setPrevious] = useState<Spec | null>(null);
  const [expected, setExpected] = useState('');
  const [weightsText, setWeightsText] = useState(formatWeights(detail!.spec.marker?.weights ?? []));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [targetText, setTargetText] = useState(detail!.spec.target ? String(detail!.spec.target.value).replace('.', ',') : '');
  const [toleranceText, setToleranceText] = useState(String(detail!.spec.target?.tolerancePct ?? DEFAULT_TOLERANCE_PCT));
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: 'sep'; index: number } | { kind: 'draw'; start: { x: number; y: number } } | null>(null);
  const dirty = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const autoRan = useRef(false);

  const specRef = useRef(spec);
  specRef.current = spec;

  const lanes = laneBoxes(spec, width, height);
  const region = laneRegion(spec, width, height);
  const seps = spec.laneSeparatorsX ?? [];
  const ignoredWeights = parseWeightsDetailed(weightsText).ignored;
  const problems = [
    ...specProblems(spec, width, height),
    ...labProblems(spec),
    ...(targetText.trim() && parseNumber(targetText) === null ? ['El valor buscado debe ser un número mayor que cero (p. ej. «750» o «66,2»).'] : []),
    ...(spec.target && (parseNumber(toleranceText) ?? 0) > 100 ? ['La tolerancia debe estar entre 0 y 100 %.'] : []),
    ...(ignoredWeights.length
      ? [`No se entendieron estos pesos del marcador: ${ignoredWeights.join(' · ')}. Escriba, por ejemplo, «10000 5000 3000» o «97,4 66,2».`]
      : []),
  ];
  const stale = detail!.analysis.stale;

  const update = useCallback(
    (next: Spec) => {
      dirty.current = true;
      // Si se quitan carriles, se olvidan sus blancos y valores buscados (D-88).
      setSpec(pruneLabLanes(next, laneBoxes(next, width, height).length));
    },
    [width, height],
  );

  /** Guarda ahora mismo (RF-10); marca los resultados como no vigentes si cambió (RF-17). */
  const saveNow = useCallback(
    async (s: Spec): Promise<boolean> => {
      try {
        await api.saveSpec(analysisId, s);
        dirty.current = false;
        setSaveError(null);
        await reload();
        return true;
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [api, analysisId, reload],
  );

  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => void saveNow(spec), 500);
    return () => clearTimeout(t);
  }, [spec, saveNow]);

  // Propuesta automática de carriles la primera vez (RF-08, RF-11).
  useEffect(() => {
    if (autoRan.current || detail!.spec.laneSeparatorsX || detail!.result) return;
    autoRan.current = true;
    void detect(true);
  }, []);

  async function detect(silent = false) {
    const base: Spec = { ...spec };
    delete base.laneSeparatorsX; // se pide una detección nueva
    const n = Number(expected);
    if (Number.isInteger(n) && n > 0) base.laneCount = n;
    else delete base.laneCount;
    setDetecting(true);
    abort.current = new AbortController();
    try {
      const proposal = await orch.requestLaneProposal(analysisId, base, { signal: abort.current.signal });
      // Se aplica sobre la especificación actual: no pisa lo editado mientras se detectaba.
      const current = specRef.current;
      setPrevious(current);
      update(withSeparators({ ...current, lanes: proposal.lanes }, proposal.separators, width, height));
      if (!silent) notify('ok', `Se detectaron ${proposal.laneCount} carriles.`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        if (silent) notify('info', 'No se pudo proponer carriles automáticamente; puede ubicarlos a mano o reintentar.');
        else fail(e);
      }
    } finally {
      setDetecting(false);
    }
  }

  function undoDetect() {
    if (previous) {
      update(previous);
      setPrevious(null);
    }
  }

  // --- interacción sobre la imagen --------------------------------------------------
  function point(e: React.PointerEvent) {
    return clientToImage(svgRef.current!, e.clientX, e.clientY);
  }
  function onDown(e: React.PointerEvent<SVGSVGElement>) {
    if (tool === 'separadores') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    drag.current = { kind: 'draw', start: p };
    setDraft({ x: p.x, y: p.y, width: 0, height: 0 });
  }
  function onSepDown(e: React.PointerEvent, index: number) {
    e.stopPropagation();
    svgRef.current!.setPointerCapture(e.pointerId);
    drag.current = { kind: 'sep', index };
    setSelectedSep(index);
  }
  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (d.kind === 'sep') update(withSeparators(spec, moveSeparator(seps, d.index, p.x, region), width, height));
    else setDraft(boxFromPoints(d.start, p));
  }
  function onUp() {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'draw' && draft && draft.width > 8 && draft.height > 8) {
      const box = clampBox(draft, width, height);
      if (tool === 'recorte') update({ ...spec, crop: box, laneSeparatorsX: undefined, laneCount: undefined, lanes: spec.lanes });
      else update({ ...spec, noiseZone: box });
    }
    setDraft(null);
  }

  const setBox = (key: 'crop' | 'noiseZone', field: keyof Box, v: string) => {
    const cur = spec[key] ?? { x: 0, y: 0, width: Math.round(width / 2), height: Math.round(height / 2) };
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return;
    update({ ...spec, [key]: clampBox({ ...cur, [field]: n }, width, height) });
  };
  const clearBox = (key: 'crop' | 'noiseZone') => {
    const next = { ...spec };
    delete next[key];
    update(key === 'crop' ? { ...next, laneSeparatorsX: undefined, laneCount: undefined } : next);
  };

  function setLaneCount(n: number) {
    if (!Number.isInteger(n) || n < 1 || n > 40) return;
    update(withSeparators(spec, evenSeparators(n, region), width, height));
  }

  const setLaneType = (index: number, type: LaneType) =>
    update({ ...spec, lanes: syncLaneTypes(spec, lanes.length).map((l) => (l.index === index ? { ...l, type } : l)) });

  const marker = spec.marker ?? { name: '', unit: 'bp' as const, weights: [] };
  const setMarker = (patch: Partial<typeof marker>) => update({ ...spec, marker: { ...marker, ...patch } });

  // --- datos del laboratorio (D-88) ---------------------------------------------------
  const analysisType = effectiveAnalysisType(spec);
  const targetUnit = analysisType ? unitFor(analysisType) : spec.target?.unit ?? marker.unit;
  const blanks = new Set(spec.blankLanes ?? []);
  const preset = findPreset(spec.marker?.name);

  function setAnalysisType(t: AnalysisType | '') {
    const next: Spec = { ...spec };
    if (t) {
      next.analysisType = t;
      if (next.sampleType && !sampleTypesFor(t).includes(next.sampleType)) delete next.sampleType;
      if (sampleTypesFor(t).length === 1) next.sampleType = sampleTypesFor(t)[0];
      if (next.target) next.target = { ...next.target, unit: unitFor(t) };
    } else {
      delete next.analysisType;
      delete next.sampleType;
    }
    update(next);
  }

  function setSampleType(v: SampleType | '') {
    const next: Spec = { ...spec };
    if (v) next.sampleType = v;
    else delete next.sampleType;
    update(next);
  }

  function setTarget(valueText: string, tolText: string) {
    setTargetText(valueText);
    setToleranceText(tolText);
    const value = parseNumber(valueText);
    const next: Spec = { ...spec };
    if (!valueText.trim()) delete next.target;
    else if (value !== null) {
      const tol = parseNumber(tolText);
      next.target = {
        ...(spec.target ?? {}),
        value,
        unit: targetUnit,
        tolerancePct: tol !== null && tol <= 100 ? tol : spec.target?.tolerancePct ?? DEFAULT_TOLERANCE_PCT,
      };
    } else return; // texto inválido: se muestra el problema y no se guarda
    update(next);
  }

  function choosePreset(id: string) {
    if (!id) {
      // Marcador propio: se conservan los pesos, sin fabricante ni catálogo (el nombre no debe seguir calzando con el preset).
      const own = { ...marker, name: preset ? `${marker.name} (editado)` : marker.name };
      delete own.manufacturer;
      delete own.catalog;
      delete own.bandMassesNg;
      update({ ...spec, marker: own });
      return;
    }
    const p = MARKER_PRESETS.find((x) => x.id === id);
    if (!p?.weights) return;
    const m = markerFromPreset(p);
    setWeightsText(formatWeights(m.weights));
    update({ ...spec, marker: m });
  }

  async function analyze() {
    if (problems.length) return;
    if (!(await saveNow(spec))) return;
    go('procesando');
  }

  const unit = Math.max(width, height) / 900;
  const fs = 13 * unit;
  const types = syncLaneTypes(spec, lanes.length);

  return (
    <section className="view spec-view" aria-labelledby="t-especificar">
      <div className="spec-main">
        <h1 id="t-especificar">Especificar análisis</h1>
        {stale && (
          <div className="alert alert-warn" role="alert">
            <strong>Los resultados anteriores ya no están vigentes.</strong> Cambió la especificación: vuelva a analizar para poder exportar.
          </div>
        )}
        <div className="toolbar" role="toolbar" aria-label="Herramientas de edición">
          {(['separadores', 'recorte', 'ruido'] as Tool[]).map((t) => (
            <button key={t} aria-pressed={tool === t} className={tool === t ? 'toggle on' : 'toggle'} onClick={() => setTool(t)}>
              {t === 'separadores' ? 'Separadores' : t === 'recorte' ? 'Dibujar recorte' : 'Dibujar zona de ruido'}
            </button>
          ))}
          <span className="sep" />
          <button onClick={() => update(withSeparators(spec, addSeparator(seps, region), width, height))}>Agregar separador</button>
          <button disabled={selectedSep === null} onClick={() => selectedSep !== null && (update(withSeparators(spec, seps.filter((_, i) => i !== selectedSep), width, height)), setSelectedSep(null))}>
            Quitar separador
          </button>
        </div>
        <GelCanvas
          imageUrl={imageUrl}
          width={width}
          height={height}
          svgRef={svgRef}
          className={`tool-${tool}`}
          svgProps={{ onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp }}
        >
          {spec.crop && <rect x={spec.crop.x} y={spec.crop.y} width={spec.crop.width} height={spec.crop.height} className="ov-crop" vectorEffect="non-scaling-stroke" />}
          {spec.noiseZone && (
            <g>
              <rect x={spec.noiseZone.x} y={spec.noiseZone.y} width={spec.noiseZone.width} height={spec.noiseZone.height} className="ov-noise" vectorEffect="non-scaling-stroke" />
              <text x={spec.noiseZone.x + 4 * unit} y={spec.noiseZone.y + fs} fontSize={fs} className="ov-label">
                Ruido
              </text>
            </g>
          )}
          {lanes.map((b, i) => (
            <g key={i}>
              <rect x={b.x} y={b.y} width={b.width} height={b.height} className={`ov-lane lane-${types[i].type}`} vectorEffect="non-scaling-stroke" />
              <text x={b.x + 4 * unit} y={b.y + fs * 1.2} fontSize={fs} className="ov-label">
                {i + 1} · {LANE_TYPE_LABEL[types[i].type]}
                {blanks.has(i + 1) ? ' · Blanco' : ''}
              </text>
            </g>
          ))}
          {seps.map((x, i) => (
            <g key={`s${i}`} className={selectedSep === i ? 'sep-line selected' : 'sep-line'} data-testid={`separator-${i}`}>
              <line x1={x} x2={x} y1={region.y} y2={region.y + region.height} vectorEffect="non-scaling-stroke" />
              <rect x={x - 7 * unit} y={region.y} width={14 * unit} height={region.height} className="hit" onPointerDown={(e) => onSepDown(e, i)} />
              <rect x={x - 6 * unit} y={region.y + region.height / 2 - 14 * unit + ((i % 3) - 1) * 44 * unit} width={12 * unit} height={28 * unit} rx={3 * unit} className="grip" onPointerDown={(e) => onSepDown(e, i)} />
            </g>
          ))}
          {draft && <rect x={draft.x} y={draft.y} width={draft.width} height={draft.height} className={tool === 'recorte' ? 'ov-crop draft' : 'ov-noise draft'} vectorEffect="non-scaling-stroke" />}
        </GelCanvas>
        <p className="hint">
          Arrastre las líneas verticales para ajustar los carriles. Con «Dibujar recorte» o «Dibujar zona de ruido» marque un rectángulo sobre la imagen.
        </p>
      </div>

      <aside className="spec-side" aria-label="Controles de la especificación">
        <div className="card">
          <h2>Carriles</h2>
          <div className="row wrap top">
            <Field label="Número de carriles">
              <input type="number" min={1} max={40} value={lanes.length} onChange={(e) => setLaneCount(Number(e.target.value))} />
            </Field>
            <Field label="Esperados (opcional)" hint="Guía para redetectar">
              <input type="number" min={1} value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="auto" />
            </Field>
          </div>
          <div className="row">
            <button onClick={() => void detect()} disabled={detecting}>
              Redetectar carriles
            </button>
            {previous && <button onClick={undoDetect}>Volver a la propuesta anterior</button>}
            {detecting && (
              <>
                <Spinner label="Detectando carriles…" />
                <button className="link" onClick={() => abort.current?.abort()}>
                  Cancelar
                </button>
              </>
            )}
          </div>
          <table className="table compact lane-table" aria-label="Tipo de cada carril">
            <thead>
              <tr>
                <th>Carril</th>
                <th>Tipo</th>
                <th className="center" title="Control negativo: no debería tener bandas (D-88)">Blanco</th>
                {spec.target && <th>Buscada ({targetUnit})</th>}
              </tr>
            </thead>
            <tbody>
              {types.map((l) => (
                <tr key={l.index}>
                  <td>{l.index}</td>
                  <td>
                    <select aria-label={`Tipo del carril ${l.index}`} value={l.type} onChange={(e) => setLaneType(l.index, e.target.value as LaneType)}>
                      {(Object.keys(LANE_TYPE_LABEL) as LaneType[]).map((t) => (
                        <option key={t} value={t}>
                          {LANE_TYPE_LABEL[t]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="center">
                    <input
                      type="checkbox"
                      aria-label={`Carril ${l.index} es blanco`}
                      checked={blanks.has(l.index)}
                      disabled={l.type === 'marker' && !blanks.has(l.index)}
                      onChange={(e) => update(toggleBlank(spec, l.index, e.target.checked))}
                    />
                  </td>
                  {spec.target && (
                    <td>
                      {l.type === 'marker' || blanks.has(l.index) ? (
                        <span className="muted" title="La banda buscada no se busca en el marcador ni en los blancos">—</span>
                      ) : (
                        <input
                          className="mini-input"
                          aria-label={`Valor buscado en el carril ${l.index}`}
                          inputMode="decimal"
                          key={`${l.index}-${targetForLane(spec.target, l.index)}`}
                          defaultValue={String(targetForLane(spec.target, l.index) ?? '').replace('.', ',')}
                          onBlur={(e) => {
                            const v = e.target.value.trim() ? parseNumber(e.target.value) : null;
                            if (e.target.value.trim() && v === null) return;
                            update({ ...spec, target: setLaneTarget(spec.target!, l.index, v) });
                          }}
                        />
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h2>Datos del laboratorio</h2>
          <div className="row wrap">
            <Field label="Tipo de análisis">
              <select aria-label="Tipo de análisis" value={spec.analysisType ?? analysisType ?? ''} onChange={(e) => setAnalysisType(e.target.value as AnalysisType | '')}>
                <option value="">Sin indicar</option>
                {(Object.keys(ANALYSIS_TYPE_LABEL) as AnalysisType[]).map((t) => (
                  <option key={t} value={t}>
                    {ANALYSIS_TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Origen de la muestra">
              <select aria-label="Origen de la muestra" value={spec.sampleType ?? ''} disabled={!analysisType} onChange={(e) => setSampleType(e.target.value as SampleType | '')}>
                <option value="">Sin indicar</option>
                {(analysisType ? sampleTypesFor(analysisType) : []).map((o) => (
                  <option key={o} value={o}>
                    {SAMPLE_TYPE_LABEL[o]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="row wrap top">
            <Field label={`${targetLabel(analysisType)} (${targetUnit})`} hint="Opcional. Se puede cambiar por carril en la tabla de carriles.">
              <input aria-label="Valor buscado" inputMode="decimal" value={targetText} placeholder="opcional" onChange={(e) => setTarget(e.target.value, toleranceText)} />
            </Field>
            <Field label="Tolerancia (%)">
              <input aria-label="Tolerancia" inputMode="decimal" value={toleranceText} disabled={!spec.target} onChange={(e) => setTarget(targetText, e.target.value)} />
            </Field>
          </div>
          <p className="hint">Marque los carriles blanco (control negativo) en la tabla de carriles: no deberían tener bandas.</p>
        </div>

        <div className="card">
          <h2>Recorte y rotación</h2>
          <Field label="Rotación (°)" hint="Entre -45 y 45">
            <input type="range" min={-45} max={45} step={0.1} value={spec.rotationDeg ?? 0} onChange={(e) => update({ ...spec, rotationDeg: Number(e.target.value) })} aria-label="Rotación en grados" />
            <input type="number" min={-45} max={45} step={0.1} value={spec.rotationDeg ?? 0} onChange={(e) => update({ ...spec, rotationDeg: Number(e.target.value) })} aria-label="Rotación (valor)" />
          </Field>
          {(['crop', 'noiseZone'] as const).map((key) => (
            <fieldset key={key} className="box-fields">
              <legend>{key === 'crop' ? 'Recorte' : 'Zona de ruido'}</legend>
              {spec[key] ? (
                <>
                  <div className="row wrap">
                    {(['x', 'y', 'width', 'height'] as (keyof Box)[]).map((f) => (
                      <label key={f} className="mini">
                        {f === 'width' ? 'ancho' : f === 'height' ? 'alto' : f}
                        <input type="number" value={spec[key]![f]} onChange={(e) => setBox(key, f, e.target.value)} />
                      </label>
                    ))}
                  </div>
                  <button className="link" onClick={() => clearBox(key)}>
                    Quitar
                  </button>
                </>
              ) : (
                <span className="muted">No definido</span>
              )}
            </fieldset>
          ))}
        </div>

        <div className="card">
          <h2>Umbrales</h2>
          <Field label={`Umbral de bandas: ${spec.bandThreshold.toFixed(2)}`}>
            <input type="range" min={0} max={1} step={0.01} value={spec.bandThreshold} onChange={(e) => update({ ...spec, bandThreshold: Number(e.target.value) })} aria-label="Umbral de bandas" />
          </Field>
          <Field label={`Umbral de cuestionables: ${spec.questionableThreshold.toFixed(2)}`}>
            <input type="range" min={0} max={1} step={0.01} value={spec.questionableThreshold} onChange={(e) => update({ ...spec, questionableThreshold: Number(e.target.value) })} aria-label="Umbral de cuestionables" />
          </Field>
        </div>

        <div className="card">
          <h2>Marcador de peso</h2>
          <Field
            label="Marcador del laboratorio"
            hint={preset ? `${preset.manufacturer} ${preset.catalog} · ${preset.range}${preset.confirmed ? '' : ' · pesos preliminares, por confirmar con la ficha técnica'}` : undefined}
          >
            <select aria-label="Marcador del laboratorio" value={preset?.id ?? ''} onChange={(e) => choosePreset(e.target.value)}>
              <option value="">Otro (escribir nombre y pesos)</option>
              {presetsFor(analysisType).map((p) => (
                <option key={p.id} value={p.id} disabled={!p.weights}>
                  {p.name} ({p.manufacturer} {p.catalog}){p.weights ? '' : ' · faltan los pesos de la ficha'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Nombre">
            <input value={marker.name} onChange={(e) => setMarker({ name: e.target.value })} />
          </Field>
          <div className="row wrap">
            <Field label="Unidad">
              <select value={marker.unit} onChange={(e) => setMarker({ unit: e.target.value as 'bp' | 'kDa' })}>
                {WEIGHT_UNITS.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </Field>
            <Field label="Pesos conocidos (de mayor a menor)">
              <input
                value={weightsText}
                aria-label="Pesos del marcador"
                onChange={(e) => {
                  setWeightsText(e.target.value);
                  setMarker({ weights: parseWeights(e.target.value) });
                }}
              />
            </Field>
          </div>
          <p className="hint" data-testid="weights-read">
            Se leerán {marker.weights.length} pesos: {marker.weights.length ? marker.weights.join(' · ') : 'ninguno'}. Use coma o punto
            como decimal y separe los pesos con espacio, «;» o «, ».
          </p>
          <button className="link" onClick={() => (setWeightsText(''), update({ ...spec, marker: undefined }))}>
            Analizar sin marcador
          </button>
        </div>

        {problems.map((p) => (
          <div key={p} className="alert alert-error" role="alert">
            {p}
          </div>
        ))}
        {saveError && (
          <div className="alert alert-error" role="alert">
            No se pudo guardar la especificación: {saveError}
          </div>
        )}
        <div className="row end sticky-actions">
          <button className="primary big" onClick={() => void analyze()} disabled={problems.length > 0 || detecting}>
            Analizar
          </button>
        </div>
      </aside>
    </section>
  );
}
