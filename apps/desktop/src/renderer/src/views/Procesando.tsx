// Vista Procesando (RF-06, RF-07): etapas, progreso, cancelación y reintento.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobStatus } from '../../../shared/types';
import { useApp } from '../context';
import { STAGES, userMessage } from '../labels';

/** Errores que se repetirían igual con la misma imagen o especificación: no tiene sentido reintentar. */
const PERMANENT = new Set(['ImageTooLargeError', 'UnsupportedMediaError', 'InvalidSpecError', 'JobConflictError']);

export function Procesando() {
  const { orch, detail, setDetail, go, notify } = useApp();
  const analysisId = detail!.analysis.id;
  const [status, setStatus] = useState<JobStatus | null>(null);
  const [error, setError] = useState<{ message: string; terminal: boolean; permanent: boolean } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const jobId = useRef<string | undefined>(undefined);
  const submitted = useRef(false);
  const finished = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const started = useRef(false);

  /**
   * mode «nuevo»: trabajo nuevo (jobId nuevo). «reenviar»: el envío no llegó a confirmarse; se
   * reintenta con el MISMO jobId (idempotente, RNF-DIS-02). «reanudar»: ya fue aceptado; solo se consulta.
   */
  const run = useCallback(
    async (mode: 'nuevo' | 'reenviar' | 'reanudar') => {
      setError(null);
      finished.current = false; // un reintento vuelve a tener un trabajo que cancelar al salir
      if (mode === 'nuevo') {
        jobId.current = undefined;
        submitted.current = false;
        setStatus(null);
      }
      abort.current = new AbortController();
      try {
        const d = await orch.runFullAnalysis(analysisId, {
          jobId: jobId.current,
          resume: mode === 'reanudar',
          signal: abort.current.signal,
          onJob: (id) => (jobId.current = id),
          onSubmitted: () => (submitted.current = true),
          onProgress: setStatus,
        });
        finished.current = true;
        setDetail(d);
        notify('ok', 'Análisis completado.');
        go('resultados');
      } catch (e) {
        if ((e as Error).name === 'AbortError') return; // la cancelación la gestiona cancel()
        const terminal = Boolean((e as { details?: { terminal?: boolean } }).details?.terminal);
        if (terminal) finished.current = true; // el orquestador ya dejó el análisis como estaba
        const permanent = PERMANENT.has((e as Error).name);
        if (permanent) finished.current = true; // el envío no se aceptó: no hay nada que cancelar
        setError({ message: userMessage(e), terminal, permanent });
      }
    },
    [orch, analysisId, setDetail, go, notify],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run('nuevo');
    return () => {
      // Al salir de la vista (p. ej. a Historial) el trabajo se cancela: no queda vivo en el servidor
      // ocupando la cola ni el análisis en «Procesando» (M1).
      abort.current?.abort();
      if (!finished.current && jobId.current) void orch.cancelAnalysis(analysisId, jobId.current);
    };
  }, [run, orch, analysisId]);

  async function cancel() {
    setCancelling(true);
    abort.current?.abort();
    try {
      if (jobId.current) await orch.cancelAnalysis(analysisId, jobId.current);
      finished.current = true;
    } finally {
      go('especificar'); // RF-07: cancelar retorna a Especificar
    }
  }

  const current = status?.stage ? STAGES.findIndex((s) => s.id === status.stage) : -1;
  const pct = Math.round((status?.progress ?? 0) * 100);
  const queued = status?.state === 'queued';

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
          <strong>El análisis se interrumpió.</strong> {error.message}
          {!error.terminal && !error.permanent && (
            <p>
              Su análisis local se conserva.{' '}
              {submitted.current
                ? 'Al reintentar se retoma el mismo trabajo, sin duplicarlo.'
                : 'Al reintentar se vuelve a enviar con el mismo identificador, sin duplicarlo.'}
            </p>
          )}
          <div className="row">
            {error.permanent ? null : error.terminal ? (
              <button className="primary" onClick={() => void run('nuevo')}>
                Analizar de nuevo
              </button>
            ) : (
              <button className="primary" onClick={() => void run(submitted.current ? 'reanudar' : 'reenviar')}>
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
