// Vista Resultados (RF-12 a RF-17): gel anotado, tabla, confirmar/descartar/corregir y deshacer.
import { useMemo, useState } from 'react';
import type { BandDetail, LaneDetail, LaneType, ReviewAction, ReviewStatus, WeightUnit } from '../../../shared/types';
import { GelCanvas, ReviewBadge } from '../components/widgets';
import { useApp } from '../context';
import { formatWeight, laneLabel, LANE_TYPE_LABEL, REASON_LABEL, SIGNAL_LABEL, WARNING_LABEL, WEIGHT_UNITS } from '../labels';
import { parseNumber } from '../geometry';
import { reviewProgress } from '../orchestrator';

type Item = { kind: 'lane'; lane: LaneDetail } | { kind: 'band'; lane: LaneDetail; band: BandDetail };

const STROKE: Record<ReviewStatus, { dash?: string; color: string; width: number }> = {
  automatico: { color: '#00a383', width: 2 },
  pendiente: { color: '#d9480f', width: 2.5, dash: '10 6' },
  confirmado: { color: '#1971c2', width: 3 },
  descartado: { color: '#6b7280', width: 2, dash: '2 5' },
  corregido: { color: '#7048e8', width: 2.5 },
};


export function Resultados() {
  const { orch, detail, imageUrl, setDetail, go, reviewer, setReviewer, fail } = useApp();
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = detail!;
  const result = d.result;
  const progress = useMemo(() => reviewProgress(d), [d]);
  if (!result) {
    return (
      <section className="view narrow">
        <h1>Resultados</h1>
        <p>Este análisis todavía no tiene resultados.</p>
        <button className="primary" onClick={() => go('especificar')}>
          Ir a Especificar
        </button>
      </section>
    );
  }
  const stale = d.analysis.stale;
  const { width, height } = d.image;
  const unit = Math.max(width, height) / 900;
  const fs = 13 * unit;
  const hasUndo = d.decisions.some((x) => !x.undone);

  async function review(itemId: string, action: ReviewAction, value?: unknown) {
    if (!reviewer.trim()) return fail(new Error('Indique el analista que revisa.'));
    setBusy(true);
    try {
      setDetail(await orch.reviewItem(d.analysis.id, itemId, action, reviewer.trim(), value));
      setEditing(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    try {
      setDetail(await orch.undoLastDecision(d.analysis.id, reviewer.trim() || d.analysis.analyst));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const items: Item[] = result.lanes.flatMap((lane): Item[] => [
    { kind: 'lane', lane },
    ...lane.bands.map((band): Item => ({ kind: 'band', lane, band })),
  ]);

  return (
    <section className="view results-view" aria-labelledby="t-res">
      <div className="results-main">
        <h1 id="t-res">Resultados · {d.analysis.sampleCode}</h1>
        <p className="muted" data-testid="support-note">
          Gelscope es una herramienta de apoyo: los resultados automáticos no sustituyen el veredicto del investigador.
        </p>
        {stale && (
          <div className="alert alert-warn" role="alert" data-testid="stale-banner">
            <strong>Resultados no vigentes.</strong> La especificación cambió después del análisis. No se puede exportar como resultado actualizado hasta volver a analizar.
            <div className="row">
              <button className="primary" onClick={() => go('especificar')}>
                Ir a Especificar y reprocesar
              </button>
            </div>
          </div>
        )}
        {result.warnings.map((w) => (
          <div key={w.code} className="alert alert-warn" role="status">
            ⚠ {WARNING_LABEL[w.code] ?? w.message}
          </div>
        ))}
        <GelCanvas imageUrl={imageUrl} width={width} height={height}>
          {result.lanes.map((l) => {
            const st = STROKE[l.reviewStatus];
            return (
              <g key={l.itemId}>
                <rect
                  x={l.box.x} y={l.box.y} width={l.box.width} height={l.box.height}
                  className={`ov-lane lane-${l.type}${selected === l.itemId ? ' sel' : ''}`}
                  strokeDasharray={l.type === 'empty' ? '2 6' : l.reviewStatus === 'pendiente' ? st.dash : undefined}
                  vectorEffect="non-scaling-stroke"
                  onClick={() => setSelected(l.itemId)}
                />
                <text x={l.box.x + 4 * unit} y={l.box.y + fs * 1.2} fontSize={fs} className="ov-label" data-testid={`lane-label-${l.index}`}>
                  <title>{`Carril ${l.index} · ${LANE_TYPE_LABEL[l.type]}`}</title>
                  {laneLabel(l, fs)}
                </text>
                {l.bands.map((b) => {
                  const bs = STROKE[b.reviewStatus];
                  return (
                    <g key={b.itemId} data-testid={`band-${b.itemId}`} onClick={() => setSelected(b.itemId)} className={selected === b.itemId ? 'band-ov sel' : 'band-ov'}>
                      <rect
                        x={b.box.x} y={b.box.y} width={b.box.width} height={Math.max(b.box.height, 4 * unit)}
                        fill="none" stroke={bs.color} strokeWidth={bs.width} strokeDasharray={bs.dash} vectorEffect="non-scaling-stroke"
                      />
                      {b.reviewStatus === 'corregido' && (
                        <rect
                          x={b.box.x - 3 * unit} y={b.box.y - 3 * unit} width={b.box.width + 6 * unit} height={Math.max(b.box.height, 4 * unit) + 6 * unit}
                          fill="none" stroke={bs.color} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {b.reviewStatus === 'descartado' && (
                        <line x1={b.box.x} x2={b.box.x + b.box.width} y1={b.yCenter} y2={b.yCenter} stroke={bs.color} strokeWidth={bs.width} vectorEffect="non-scaling-stroke" />
                      )}
                      <text x={b.box.x + b.box.width - 2 * unit} y={b.box.y - 2 * unit} textAnchor="end" fontSize={fs} className="ov-label bold">
                        {b.reviewStatus === 'pendiente' ? '? ' : b.reviewStatus === 'confirmado' ? '✓ ' : b.reviewStatus === 'descartado' ? '✗ ' : b.reviewStatus === 'corregido' ? '✎ ' : ''}
                        {formatWeight(b.molecularWeight)}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
          {d.spec.noiseZone && (
            <rect x={d.spec.noiseZone.x} y={d.spec.noiseZone.y} width={d.spec.noiseZone.width} height={d.spec.noiseZone.height} className="ov-noise" vectorEffect="non-scaling-stroke" />
          )}
        </GelCanvas>
        <Legend />
      </div>

      <aside className="results-side" aria-label="Revisión de resultados">
        <div className="card">
          <h2>Resumen</h2>
          <ul className="chips">
            <li>{result.summary.laneCount} carriles</li>
            <li>{result.summary.bandCount} bandas</li>
            <li>Modelo {result.model.name} {result.model.version}</li>
          </ul>
          <p data-testid="review-counter" className="counter">
            Revisados: <strong>{progress.reviewed}</strong> de <strong>{progress.total}</strong>
            {d.pendingCount > 0 ? ` · ${d.pendingCount} pendientes` : ' · sin pendientes'}
          </p>
          <label className="field">
            <span className="field-label">Analista que revisa</span>
            <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} aria-label="Analista que revisa" />
          </label>
          <div className="row">
            <button onClick={() => void undo()} disabled={!hasUndo || busy}>
              Deshacer última decisión
            </button>
            <button className="primary" onClick={() => go('exportar')} disabled={stale}>
              Continuar a Exportar
            </button>
          </div>
        </div>

        <div className="card scroll">
          <h2>Carriles y bandas</h2>
          <table className="table" aria-label="Resultados por carril y banda">
            <thead>
              <tr>
                <th>Carril</th>
                <th>Elemento</th>
                <th>Peso</th>
                <th>Confianza</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => {
                const row = it.kind === 'lane' ? it.lane : it.band;
                const id = row.itemId;
                const status = row.reviewStatus;
                const reasons = row.reasons.map((r) => REASON_LABEL[r] ?? r).join(' · ');
                return (
                  <tr key={id} className={`${selected === id ? 'sel' : ''} ${it.kind === 'lane' ? 'lane-row' : ''}`} onClick={() => setSelected(id)} data-item={id}>
                    <td>{it.lane.index}</td>
                    <td>
                      {it.kind === 'lane' ? (
                        <>
                          <strong>{LANE_TYPE_LABEL[it.lane.type]}</strong> · {SIGNAL_LABEL[it.lane.signal]}
                        </>
                      ) : (
                        <>Banda {it.band.id.split('-').pop()} · y={it.band.yCenter.toFixed(0)}</>
                      )}
                      {reasons && <div className="reason">{reasons}</div>}
                    </td>
                    <td>{it.kind === 'band' ? formatWeight(it.band.molecularWeight) : '—'}</td>
                    <td>{row.confidence.toFixed(2)}</td>
                    <td>
                      <ReviewBadge status={status} />
                    </td>
                    <td>
                      {(status !== 'automatico' || it.kind === 'band') ? (
                        <div className="actions">
                          <button disabled={busy} onClick={(e) => (e.stopPropagation(), void review(id, 'confirm'))}>Confirmar</button>
                          <button disabled={busy} onClick={(e) => (e.stopPropagation(), void review(id, 'discard'))}>Descartar</button>
                          <button disabled={busy} onClick={(e) => (e.stopPropagation(), setEditing(editing === id ? null : id))}>Corregir</button>
                        </div>
                      ) : (
                        // RF-09: el analista puede reclasificar cualquier carril, también uno sin dudas
                        <div className="actions">
                          <button disabled={busy} onClick={(e) => (e.stopPropagation(), setEditing(editing === id ? null : id))}>Corregir tipo</button>
                        </div>
                      )}
                      {editing === id && (
                        <CorrectForm
                          item={it}
                          defaultUnit={d.spec.marker?.unit ?? 'bp'}
                          onCancel={() => setEditing(null)}
                          onSave={(v) => void review(id, 'correct', v)}
                        />
                      )}
                      {row.decision && (
                        <div className="reason">
                          {row.decision.analyst}, {new Date(row.decision.decidedAt).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' })}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </aside>
    </section>
  );
}

function CorrectForm({ item, defaultUnit, onSave, onCancel }: { item: Item; defaultUnit: WeightUnit; onSave: (v: unknown) => void; onCancel: () => void }) {
  const [value, setValue] = useState(item.kind === 'band' && item.band.molecularWeight ? String(item.band.molecularWeight.value) : '');
  const [unit, setUnit] = useState<WeightUnit>(item.kind === 'band' ? item.band.molecularWeight?.unit ?? defaultUnit : defaultUnit);
  const [type, setType] = useState<LaneType>(item.kind === 'lane' ? item.lane.type : 'sample');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="correct-form"
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        if (item.kind === 'lane') return onSave({ type });
        if (value.trim() === '') return onSave({ molecularWeight: null }); // vacío = quitar el peso, a propósito
        const n = parseNumber(value);
        if (n === null) {
          return setProblem('Ingrese un número mayor que cero (por ejemplo 1250 o 97,4) o deje el campo vacío para quitar el peso.');
        }
        onSave({ molecularWeight: { value: n, unit } });
      }}
    >
      {item.kind === 'lane' ? (
        <label>
          Tipo
          <select aria-label="Nuevo tipo de carril" value={type} onChange={(e) => setType(e.target.value as LaneType)}>
            {(Object.keys(LANE_TYPE_LABEL) as LaneType[]).map((t) => (
              <option key={t} value={t}>
                {LANE_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <label>
            Peso molecular
            <input
              aria-label="Nuevo peso molecular"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setProblem(null);
              }}
              placeholder="vacío = sin valor"
            />
          </label>
          <select aria-label="Unidad" value={unit} onChange={(e) => setUnit(e.target.value as WeightUnit)}>
            {WEIGHT_UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </>
      )}
      {problem && (
        <div className="alert alert-error" role="alert">
          {problem}
        </div>
      )}
      <button type="submit" className="primary">
        Guardar corrección
      </button>
      <button type="button" onClick={onCancel}>
        Cancelar
      </button>
    </form>
  );
}

function Legend() {
  const sw = (cls: string) => (
    <svg width="38" height="14" aria-hidden>
      <rect x="2" y="2" width="34" height="10" className={`lg ${cls}`} />
    </svg>
  );
  return (
    <ul className="legend" aria-label="Leyenda de estados">
      <li>{sw('lg-auto')} Automática</li>
      <li>{sw('lg-pend')} ? Dudosa (trazo discontinuo)</li>
      <li>{sw('lg-conf')} ✓ Confirmada (trazo grueso)</li>
      <li>{sw('lg-desc')} ✗ Descartada (punteada y tachada)</li>
      <li>
        <svg width="38" height="16" aria-hidden>
          <rect x="1" y="1" width="36" height="14" className="lg lg-corr-out" />
          <rect x="4" y="4" width="30" height="8" className="lg lg-corr" />
        </svg>{' '}
        ✎ Corregida (trazo doble)
      </li>
    </ul>
  );
}
