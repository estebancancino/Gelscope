// Vista Importar (RF-01 a RF-05).
import { useState } from 'react';
import type { ImageInfo } from '../../../shared/types';
import { Field, Spinner } from '../components/widgets';
import { useApp } from '../context';
import { formatDate, userMessage } from '../labels';

export function Importar() {
  const { api, orch, openAnalysis, fail } = useApp();
  const [image, setImage] = useState<ImageInfo | null>(null);
  const [source, setSource] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [analyst, setAnalyst] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [names, setNames] = useState<string[]>([]);

  async function choose() {
    setError(null);
    const path = await api.selectImageFile();
    if (!path) return; // se canceló el diálogo
    setBusy(true);
    try {
      const info = await api.importImage(path); // valida (RF-02) y copia (RF-03)
      setImage(info);
      setSource(path);
      setPreview(info.previewPath ? await api.getPreviewDataUrl(info.previewPath) : null);
    } catch (e) {
      setImage(null);
      setPreview(null);
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function suggest(value: string) {
    setAnalyst(value);
    setNames(value.trim() ? await api.listAnalystNames(value).catch(() => []) : []);
  }

  const ready = Boolean(image && code.trim() && analyst.trim());

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!image || !ready) return;
    setBusy(true);
    try {
      const { analysis } = await orch.startAnalysis(image, {
        sampleCode: code,
        analyst,
        description,
        notes,
        sourcePath: source,
      });
      await openAnalysis(analysis.id, 'especificar');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="view two-col" aria-labelledby="t-importar">
      <div>
        <h1 id="t-importar">Importar imagen</h1>
        <p className="muted">Seleccione una imagen de gel guardada por el software de la cámara (TIFF, PNG o JPEG).</p>
        <div className="row">
          <button className="primary" onClick={choose} disabled={busy}>
            {image ? 'Elegir otra imagen…' : 'Seleccionar imagen…'}
          </button>
          {busy && <Spinner label="Validando imagen…" />}
        </div>
        {error && (
          <div className="alert alert-error" role="alert">
            <strong>No se pudo usar el archivo.</strong> {error} Seleccione otro archivo.
          </div>
        )}
        {image && (
          <dl className="meta" aria-label="Datos de la imagen">
            <dt>Formato</dt>
            <dd>{image.format.toUpperCase()}</dd>
            <dt>Dimensiones</dt>
            <dd>
              {image.width} × {image.height} px
            </dd>
            <dt>Huella SHA-256</dt>
            <dd title={image.sha256}>{image.sha256.slice(0, 16)}…</dd>
            <dt>Importada</dt>
            <dd>{formatDate(image.importedAt)}</dd>
          </dl>
        )}

        <form onSubmit={submit} className="form" aria-label="Datos de la muestra">
          <h2>Datos de la muestra</h2>
          <Field label="Código de muestra" required>
            <input value={code} onChange={(e) => setCode(e.target.value)} name="sampleCode" autoComplete="off" />
          </Field>
          <Field label="Analista" required>
            <input value={analyst} onChange={(e) => void suggest(e.target.value)} name="analyst" list="analistas" autoComplete="off" />
            <datalist id="analistas">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </Field>
          <Field label="Descripción">
            <input value={description} onChange={(e) => setDescription(e.target.value)} name="description" />
          </Field>
          <Field label="Notas">
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} name="notes" />
          </Field>
          <p className="hint">La fecha y la hora se registran automáticamente al continuar.</p>
          <div className="row end">
            <button type="submit" className="primary" disabled={!ready || busy}>
              Continuar a Especificar
            </button>
          </div>
        </form>
      </div>
      <div className="preview-pane" aria-label="Vista previa">
        {preview ? <img src={preview} alt="Vista previa del gel" /> : <div className="canvas-empty">La vista previa aparecerá aquí.</div>}
      </div>
    </section>
  );
}
