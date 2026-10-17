// Vista Historial (RF-19, RF-20, RNF-REN-02) y eliminación de análisis locales (SRS 3.4).
import { useCallback, useEffect, useState } from 'react';
import type { AnalysisFilters, AnalysisStatus, AnalysisSummary } from '../../../shared/types';
import { ConfirmDialog } from '../components/widgets';
import { useApp } from '../context';
import { formatDate, STATUS_LABEL } from '../labels';

const PAGE = 25;

/** Fecha "aaaa-mm-dd" local → instante ISO (inicio o fin del día). */
const dayStart = (d: string) => new Date(`${d}T00:00:00`).toISOString();
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999`).toISOString();

export function Historial() {
  const { api, openAnalysis, fail, notify, detail, clearAnalysis } = useApp();
  const [text, setText] = useState('');
  const [analyst, setAnalyst] = useState('');
  const [status, setStatus] = useState<AnalysisStatus | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<AnalysisSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [toDelete, setToDelete] = useState<AnalysisSummary | null>(null);

  const filters: AnalysisFilters = {
    text: text || undefined,
    analyst: analyst || undefined,
    status: status || undefined,
    from: from ? dayStart(from) : undefined,
    to: to ? dayEnd(to) : undefined,
  };
  const hasFilters = Boolean(text || analyst || status || from || to);
  const key = JSON.stringify(filters);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const f = JSON.parse(key) as AnalysisFilters;
      const [list, count] = await Promise.all([api.listAnalyses(f, { limit: PAGE, offset: page * PAGE }), api.countAnalyses(f)]);
      setRows(list);
      setTotal(count);
    } catch (e) {
      fail(e);
    } finally {
      setLoading(false);
    }
  }, [api, key, page, fail]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200); // espera a que termine de escribir
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => setPage(0), [key]);

  function clear() {
    setText('');
    setAnalyst('');
    setStatus('');
    setFrom('');
    setTo('');
  }

  async function confirmDelete() {
    const row = toDelete!;
    setToDelete(null);
    try {
      await api.deleteAnalysis(row.id);
      if (detail?.analysis.id === row.id) clearAnalysis();
      notify('ok', `Se eliminó el análisis ${row.sampleCode}.`);
      await load();
    } catch (e) {
      fail(e);
    }
  }

  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <section className="view" aria-labelledby="t-hist">
      <h1 id="t-hist">Historial</h1>
      <form className="filters" onSubmit={(e) => e.preventDefault()} aria-label="Búsqueda y filtros">
        <label className="field grow">
          <span className="field-label">Buscar (código, analista o descripción)</span>
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} name="buscar" />
        </label>
        <label className="field">
          <span className="field-label">Analista</span>
          <input value={analyst} onChange={(e) => setAnalyst(e.target.value)} name="analista" />
        </label>
        <label className="field">
          <span className="field-label">Estado</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as AnalysisStatus | '')} name="estado">
            <option value="">Todos</option>
            {(Object.keys(STATUS_LABEL) as AnalysisStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Desde</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} name="desde" />
        </label>
        <label className="field">
          <span className="field-label">Hasta</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} name="hasta" />
        </label>
        <button type="button" onClick={clear} disabled={!hasFilters}>
          Limpiar filtros
        </button>
      </form>

      {rows.length === 0 && !loading ? (
        <div className="empty" data-testid="empty-state">
          <p>{hasFilters ? 'Ningún análisis coincide con la búsqueda.' : 'Todavía no hay análisis guardados.'}</p>
          {hasFilters && <button onClick={clear}>Limpiar filtros</button>}
        </div>
      ) : (
        <table className="table" aria-label="Análisis guardados">
          <thead>
            <tr>
              <th>Código</th>
              <th>Analista</th>
              <th>Fecha</th>
              <th>Descripción</th>
              <th>Estado</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-testid="history-row">
                <td>
                  <strong>{r.sampleCode}</strong>
                </td>
                <td>{r.analyst}</td>
                <td>{formatDate(r.createdAt)}</td>
                <td>{r.description ?? '—'}</td>
                <td>
                  <span className="status">{STATUS_LABEL[r.status]}</span>
                  {r.stale && <span className="badge badge-pendiente"> Obsoleto</span>}
                  {r.pendingCount > 0 && <span className="muted"> · {r.pendingCount} pendientes</span>}
                </td>
                <td>
                  <div className="actions">
                    <button onClick={() => void openAnalysis(r.id)}>Abrir</button>
                    <button className="danger-link" onClick={() => setToDelete(r)}>
                      Eliminar
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="row between">
        <span className="muted">
          {total} análisis · página {page + 1} de {pages}
        </span>
        <div className="row">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
            Siguiente
          </button>
        </div>
      </div>

      {toDelete && (
        <ConfirmDialog title="Eliminar análisis" confirmLabel="Eliminar análisis" danger onConfirm={() => void confirmDelete()} onCancel={() => setToDelete(null)}>
          <p>
            Se eliminarán el análisis <strong>{toDelete.sampleCode}</strong> y su copia local de la imagen. Esta acción no se puede deshacer.
          </p>
          <p className="hint">Los archivos que ya exportó (PDF, CSV, PNG) no se borran.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
