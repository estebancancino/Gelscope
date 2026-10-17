// Vista Procesando (RF-06, RF-07): etapas, progreso, cancelación y reintento.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobStatus } from '../../../shared/types';
import { useApp } from '../context';
import { STAGES, userMessage } from '../labels';

export function Procesando() {
  const { orch, detail, setDetail, go, notify } = useApp();
  const analysisId = detail!.analysis.id;
  const [status, setStatus] = useState<JobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const jobId = useRef<string | undefined>(undefined);
  const abort = useRef<AbortController | null>(null);
  const started = useRef(false);

  const run = useCallback(
    async (resume: boolean) => {
      setError(null);
      abort.current = new AbortController();
      try {
        const d = await orch.runFullAnalysis(analysisId, {
          jobId: jobId.current,
          resume,
          signal: abort.current.signal,
          onJob: (id) => (jobId.current = id),
          onProgress: setStatus,
        });
        setDetail(d);
        notify('ok', 'Análisis completado.');
        go('resultados');
      } catch (e) {
        if ((e as Error).name === 'AbortError') return; // la cancelación la gestiona cancel()
        setError(userMessage(e));
      }
    },
    [orch, analysisId, setDetail, go, notify],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run(false);
    return () => abort.current?.abort();
  }, [run]);

  async function cancel() {
    setCancelling(true);
    abort.current?.abort();
    try {
      if (jobId.current) await orch.cancelAnalysis(analysisId, jobId.current);
    } finally {
      go('especificar'); // RF-07: cancelar retorna a Especificar
    }
  }

  const current = status?.stage ? STAGES.findIndex((s) => s.id === status.stage) : -1;
  const pct = Math.round((status?.progress ?? 0) * 100);
  const queued = status?.state === 'queued';
  const networkIssue = error !== null && jobId.current !== undefined;

  return (
    <section className="view narrow" aria-labelledby="t-proc">
      <h1 id="t-proc">Procesando</h1>
      <p className="muted">El análisis se ejecuta en el servidor. La imagen se elimina de allí al terminar.</p>
      {queued && (
        <p role="status">
          En cola{status?.queuePosition ? `: posición ${status.queuePosition}` : ''}. Esperando turno…
        </p>
      )}
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progreso del análisis">
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <p className="muted">{pct}%</p>
      <ol className="stages" aria-label="Etapas del procesamiento">
        {STAGES.map((s, i) => {
          const state = status?.state === 'completed' || i < current ? 'done' : i === current ? 'active' : 'todo';
          return (
            <li key={s.id} className={`stage stage-${state}`} data-stage={s.id} data-state={state}>
              <span aria-hidden className="stage-icon">
                {state === 'done' ? '✓' : state === 'active' ? '●' : '○'}
              </span>
              {s.label}
              <span className="sr-only">{state === 'done' ? ' (listo)' : state === 'active' ? ' (en curso)' : ' (pendiente)'}</span>
            </li>
          );
        })}
      </ol>
      {error && (
        <div className="alert alert-error" role="alert">
          <strong>El análisis se interrumpió.</strong> {error}
          {networkIssue && <p>Su análisis local se conserva. Al reintentar se retoma el mismo trabajo, sin duplicarlo.</p>}
          <div className="row">
            {networkIssue && (
              <button className="primary" onClick={() => void run(true)}>
                Reintentar
              </button>
            )}
            <button onClick={() => void cancel()}>Volver a Especificar</button>
          </div>
        </div>
      )}
      {!error && (
        <div className="row">
          <button onClick={() => void cancel()} disabled={cancelling}>
            Cancelar análisis
          </button>
        </div>
      )}
    </section>
  );
}
