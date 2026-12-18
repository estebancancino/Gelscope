// Vista Exportar (RF-17, RF-21 a RF-24). Foto base y ADN del informe: D-88.
import { useEffect, useState } from 'react';
import type { BasePhoto, DnaMode, ExportFormat, ExportReport } from '../../../shared/types';
import { Spinner } from '../components/widgets';
import { useApp } from '../context';
import { formatDate, STATUS_LABEL } from '../labels';

const BASE_PHOTO: { id: BasePhoto; label: string }[] = [
  { id: 'none', label: 'No incluir' },
  { id: 'color', label: 'A color' },
  { id: 'grayscale', label: 'En escala de grises' },
];

const FORMATS: { id: ExportFormat; label: string; hint: string }[] = [
  { id: 'pdf', label: 'Informe PDF', hint: 'Identificación, imagen anotada, resultados, revisiones y notas' },
  { id: 'csv', label: 'Tabla CSV', hint: 'Una fila por banda y una por carril sin bandas' },
  { id: 'png', label: 'Imagen PNG anotada', hint: 'Con leyenda de estados' },
];

// Preferencia de esta persona en este equipo; si el almacenamiento no está disponible, se ignora.
const EXCEL_CSV_KEY = 'gelscope.csvExcelEs';
function readExcelCsv(): boolean {
  try {
    return localStorage.getItem(EXCEL_CSV_KEY) === '1';
  } catch {
    return false;
  }
}
function writeExcelCsv(on: boolean): void {
  try {
    localStorage.setItem(EXCEL_CSV_KEY, on ? '1' : '0');
  } catch {
    /* sin almacenamiento: la casilla vale solo para esta sesión */
  }
}

export function Exportar() {
  const { api, detail, reload, fail, go } = useApp();
  const d = detail!;
  const [formats, setFormats] = useState<ExportFormat[]>(['pdf', 'csv', 'png']);
  const [folder, setFolder] = useState('');
  const [excelCsv, setExcelCsv] = useState(readExcelCsv);
  const [basePhoto, setBasePhoto] = useState<BasePhoto>('none');
  const hasTarget = !!d.spec.target;
  const hasDna = !!d.result?.lanes.some((l) => l.bands.some((b) => b.dna));
  const [dnaMode, setDnaMode] = useState<DnaMode>(hasTarget ? 'target' : 'total');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ExportReport | null>(null);

  useEffect(() => {
    api.loadDefaults().then((c) => {
      setFormats(c.exportFormats.length ? c.exportFormats : ['pdf', 'csv', 'png']);
      setFolder(c.exportFolder);
    }, fail);
  }, [api, fail]);

  const stale = d.analysis.stale;
  const toggle = (f: ExportFormat) => setFormats((cur) => (cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f]));

  async function chooseFolder() {
    const p = await api.selectFolder('Carpeta de destino de la exportación');
    if (p) setFolder(p);
  }

  async function run() {
    setBusy(true);
    setReport(null);
    try {
      setReport(
        await api.exportAll({
          analysisId: d.analysis.id,
          formats,
          destFolder: folder,
          csvBom: true,
          csvDialect: excelCsv ? 'excel-es' : 'standard',
          basePhoto,
          dnaMode: hasDna ? dnaMode : undefined,
        }),
      );
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="view narrow" aria-labelledby="t-exp">
      <h1 id="t-exp">Exportar</h1>
      {stale && (
        <div className="alert alert-warn" role="alert">
          <strong>No se puede exportar.</strong> Los resultados no están vigentes porque cambió la especificación. Vuelva a analizar primero.
          <div className="row">
            <button className="primary" onClick={() => go('especificar')}>
              Ir a Especificar
            </button>
          </div>
        </div>
      )}
      <div className="card">
        <h2>Resumen del análisis</h2>
        <dl className="meta">
          <dt>Muestra</dt>
          <dd>{d.analysis.sampleCode}</dd>
          <dt>Analista</dt>
          <dd>{d.analysis.analyst}</dd>
          <dt>Registrado</dt>
          <dd>{formatDate(d.analysis.createdAt)}</dd>
          <dt>Estado</dt>
          <dd data-testid="status">{STATUS_LABEL[d.analysis.status]}</dd>
          <dt>Modelo</dt>
          <dd>{d.result ? `${d.result.model.name} ${d.result.model.version}` : '—'}</dd>
          <dt>Pendientes de revisión</dt>
          <dd>{d.pendingCount}</dd>
        </dl>
        {d.pendingCount > 0 && <p className="hint">Quedan elementos sin revisar: el informe los marcará como automáticos o dudosos.</p>}
      </div>

      <div className="card">
        <h2>Formatos</h2>
        {FORMATS.map((f) => (
          <label key={f.id} className="check">
            <input type="checkbox" checked={formats.includes(f.id)} onChange={() => toggle(f.id)} />
            <span>
              <strong>{f.label}</strong>
              <span className="hint"> — {f.hint}</span>
            </span>
          </label>
        ))}
        {formats.includes('csv') && (
          <label className="check">
            <input
              type="checkbox"
              checked={excelCsv}
              onChange={(e) => {
                setExcelCsv(e.target.checked);
                writeExcelCsv(e.target.checked);
              }}
            />
            <span>
              <strong>CSV para Excel en español</strong>
              <span className="hint"> — separa con punto y coma y usa coma decimal; desmárquelo para otros programas</span>
            </span>
          </label>
        )}
      </div>

      {formats.includes('pdf') && hasDna && (
        <fieldset className="card">
          <legend>ADN estimado en el informe</legend>
          <label className="check">
            <input type="radio" name="dna" checked={dnaMode === 'target'} disabled={!hasTarget} onChange={() => setDnaMode('target')} />
            <span>
              <strong>De la banda buscada</strong>
              {!hasTarget && <span className="hint"> — no se indicó banda buscada en Importar</span>}
            </span>
          </label>
          <label className="check">
            <input type="radio" name="dna" checked={dnaMode === 'total'} onChange={() => setDnaMode('total')} />
            <span>
              <strong>Total de cada carril</strong>
            </span>
          </label>
        </fieldset>
      )}

      <fieldset className="card">
        <legend>Foto base (sin anotaciones)</legend>
        <p className="hint">La foto original importada, como archivo PNG aparte.</p>
        {BASE_PHOTO.map((o) => (
          <label key={o.id} className="check">
            <input type="radio" name="base-photo" checked={basePhoto === o.id} onChange={() => setBasePhoto(o.id)} />
            <span>
              <strong>{o.label}</strong>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="card">
        <h2>Carpeta de destino</h2>
        <div className="row">
          <input readOnly value={folder} placeholder="Elija una carpeta…" aria-label="Carpeta de destino" className="grow" />
          <button onClick={() => void chooseFolder()}>Elegir carpeta…</button>
        </div>
      </div>

      <div className="row end">
        <button className="primary big" disabled={stale || busy || !folder || (formats.length === 0 && basePhoto === 'none')} onClick={() => void run()}>
          Exportar
        </button>
        {busy && <Spinner label="Generando archivos…" />}
      </div>

      {report && (
        <div className="alert alert-ok" role="status" data-testid="export-report">
          <strong>Exportación completada.</strong>
          <p>
            Carpeta: <code>{report.destFolder}</code>
          </p>
          <ul>
            {report.files.map((f) => (
              <li key={f.path}>
                {f.format.toUpperCase()}: <code>{f.fileName}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
