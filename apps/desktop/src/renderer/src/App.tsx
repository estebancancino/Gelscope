import { StepIndicator } from './components/widgets';
import { useApp, type Route } from './context';
import { isClassic } from './labels';
import { Configuracion } from './views/Configuracion';
import { Especificar } from './views/Especificar';
import { Exportar } from './views/Exportar';
import { Historial } from './views/Historial';
import { Importar } from './views/Importar';
import { Procesando } from './views/Procesando';
import { Resultados } from './views/Resultados';

const FLOW: Route[] = ['importar', 'especificar', 'procesando', 'resultados', 'exportar'];
const stepOf = (r: Route): number => (r === 'importar' ? 0 : r === 'especificar' ? 1 : r === 'exportar' ? 3 : 2);

export function App() {
  const { route, go, detail, health, refreshHealth, newAnalysis } = useApp();
  const inFlow = FLOW.includes(route);
  const reachable = !detail ? 0 : detail.result ? 3 : 1;

  function goStep(step: number) {
    go(['importar', 'especificar', 'resultados', 'exportar'][step] as Route);
  }
  function goAnalysis() {
    go(!detail ? 'importar' : detail.result ? 'resultados' : 'especificar');
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span aria-hidden>🧬</span> Gelscope
        </div>
        <nav aria-label="Navegación principal">
          <button className={inFlow ? 'nav on' : 'nav'} aria-current={inFlow ? 'page' : undefined} onClick={goAnalysis}>
            Análisis
          </button>
          <button className={route === 'historial' ? 'nav on' : 'nav'} aria-current={route === 'historial' ? 'page' : undefined} onClick={() => go('historial')}>
            Historial
          </button>
          <button className={route === 'configuracion' ? 'nav on' : 'nav'} aria-current={route === 'configuracion' ? 'page' : undefined} onClick={() => go('configuracion')}>
            Configuración
          </button>
        </nav>
        <div className="spacer" />
        {detail && inFlow && <span className="current-sample" title="Análisis abierto">Muestra {detail.analysis.sampleCode}</span>}
        <button onClick={newAnalysis}>Nuevo análisis</button>
        <button
          className={`health health-${health.state === 'ok' && health.info.status === 'degraded' ? 'degraded' : health.state}`}
          onClick={() => void refreshHealth()}
          data-testid="health"
          title={health.state === 'ok' && health.info.warning ? health.info.warning : 'Comprobar conexión con el servidor'}
        >
          {health.state === 'ok' && health.info.status === 'degraded' && `⚠ Modelo no cargado · ${health.info.model.name}`}
          {health.state === 'ok' && health.info.status !== 'degraded' && `● Servidor conectado · ${health.info.model.name}${isClassic(health.info.model.name) ? ' · ⚠ no apto para fotos reales' : ''}`}
          {health.state === 'checking' && '◌ Comprobando servidor…'}
          {health.state === 'error' && '✗ Sin conexión al servidor'}
        </button>
      </header>
      {inFlow && <StepIndicator current={stepOf(route)} reachable={reachable} onGo={goStep} />}
      <main>
        {route === 'importar' && <Importar />}
        {route === 'especificar' && detail && <Especificar key={detail.analysis.id} />}
        {route === 'procesando' && detail && <Procesando key={detail.analysis.id} />}
        {route === 'resultados' && detail && <Resultados />}
        {route === 'exportar' && detail && <Exportar />}
        {route === 'historial' && <Historial />}
        {route === 'configuracion' && <Configuracion />}
      </main>
    </div>
  );
}
