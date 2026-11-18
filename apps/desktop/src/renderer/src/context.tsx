import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { GelscopeApi } from '../../shared/ipc';
import type { AnalysisDetail, HealthInfo } from '../../shared/types';
import { userMessage } from './labels';
import { createOrchestrator, type Orchestrator } from './orchestrator';

export type Route = 'importar' | 'especificar' | 'procesando' | 'resultados' | 'exportar' | 'historial' | 'configuracion';

export type Health = { state: 'checking' } | { state: 'ok'; info: HealthInfo } | { state: 'error'; message: string };

export interface Toast {
  kind: 'info' | 'error' | 'ok';
  text: string;
}

export interface AppCtx {
  api: GelscopeApi;
  orch: Orchestrator;
  route: Route;
  go: (r: Route) => void;
  detail: AnalysisDetail | null;
  imageUrl: string | null;
  /** Abre un análisis existente (sin duplicarlo) y va a la vista indicada. */
  openAnalysis: (id: string, route?: Route) => Promise<void>;
  reload: () => Promise<AnalysisDetail | null>;
  setDetail: (d: AnalysisDetail | null) => void;
  newAnalysis: () => void;
  /** Olvida el análisis abierto sin cambiar de vista (p. ej. tras eliminarlo o restaurar un respaldo). */
  clearAnalysis: () => void;
  health: Health;
  refreshHealth: () => Promise<void>;
  toast: Toast | null;
  notify: (kind: Toast['kind'], text: string) => void;
  fail: (e: unknown) => void;
  /** Analista que revisa (por defecto, el del análisis). */
  reviewer: string;
  setReviewer: (n: string) => void;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp fuera de AppProvider');
  return c;
}

export function AppProvider({ api, children }: { api: GelscopeApi; children: ReactNode }) {
  const orch = useMemo(() => createOrchestrator(api), [api]);
  const [route, setRoute] = useState<Route>('importar');
  const [detail, setDetailState] = useState<AnalysisDetail | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [health, setHealth] = useState<Health>({ state: 'checking' });
  const [toast, setToast] = useState<Toast | null>(null);
  const [reviewer, setReviewer] = useState('');

  const notify = useCallback((kind: Toast['kind'], text: string) => setToast({ kind, text }), []);

  // Los avisos informativos se cierran solos; los errores esperan a que la persona los lea.
  useEffect(() => {
    if (!toast || toast.kind === 'error') return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  const fail = useCallback((e: unknown) => setToast({ kind: 'error', text: userMessage(e) }), []);

  const refreshHealth = useCallback(async () => {
    setHealth({ state: 'checking' });
    try {
      setHealth({ state: 'ok', info: await api.checkHealth() });
    } catch (e) {
      setHealth({ state: 'error', message: userMessage(e) });
    }
  }, [api]);

  useEffect(() => {
    void refreshHealth(); // RNF-DIS-02: al abrir la app
  }, [refreshHealth]);

  const analysisId = detail?.analysis.id;
  useEffect(() => {
    let alive = true;
    setImageUrl(null);
    if (analysisId) {
      api.getImageDataUrl(analysisId, 'preview').then((u) => alive && setImageUrl(u), () => alive && setImageUrl(null));
    }
    return () => {
      alive = false;
    };
  }, [api, analysisId]);

  const setDetail = useCallback((d: AnalysisDetail | null) => {
    setDetailState(d);
    if (d) setReviewer((r) => r || d.analysis.analyst);
  }, []);

  const reload = useCallback(async () => {
    if (!analysisId) return null;
    try {
      const d = await api.getAnalysis(analysisId);
      setDetailState(d);
      return d;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [api, analysisId, fail]);

  const openAnalysis = useCallback(
    async (id: string, to?: Route) => {
      try {
        const d = await api.getAnalysis(id);
        setDetailState(d);
        setReviewer(d.analysis.analyst);
        setRoute(to ?? (d.result ? 'resultados' : 'especificar'));
      } catch (e) {
        fail(e);
      }
    },
    [api, fail],
  );

  const clearAnalysis = useCallback(() => {
    setDetailState(null);
    setReviewer('');
  }, []);

  const newAnalysis = useCallback(() => {
    setDetailState(null);
    setReviewer('');
    setRoute('importar');
  }, []);

  const value: AppCtx = {
    api, orch, route, go: setRoute, detail, imageUrl, openAnalysis, reload, setDetail, newAnalysis, clearAnalysis,
    health, refreshHealth, toast, notify, fail, reviewer, setReviewer,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {toast && (
        <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          <button className="link" onClick={() => setToast(null)} aria-label="Cerrar aviso">
            Cerrar
          </button>
        </div>
      )}
    </Ctx.Provider>
  );
}
