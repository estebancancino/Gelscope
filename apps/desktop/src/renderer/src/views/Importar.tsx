// Vista Importar (RF-01 a RF-05) y datos del laboratorio (D-88).
import { useState } from 'react';
import type { AnalysisType, ImageInfo, SampleType } from '../../../shared/types';
import { parseNumber } from '../geometry';
import {
  ANALYSIS_TYPE_LABEL,
  DEFAULT_TOLERANCE_PCT,
  presetsFor,
  SAMPLE_TYPE_LABEL,
  sampleTypesFor,
  targetLabel,
  unitFor,
  type LabData,
} from '../labData';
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
  // D-88: todo opcional.
  const [analysisType, setAnalysisType] = useState<AnalysisType | ''>('');
  const [sampleType, setSampleType] = useState<SampleType | ''>('');
  const [presetId, setPresetId] = useState('');
  const [targetText, setTargetText] = useState('');
  const [toleranceText, setToleranceText] = useState(String(DEFAULT_TOLERANCE_PCT));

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

  function chooseType(t: AnalysisType | '') {
    setAnalysisType(t);
    const origins = t ? sampleTypesFor(t) : [];
    // Proteína tiene un solo origen posible; si el origen anterior ya no corresponde, se limpia.
    setSampleType(origins.length === 1 ? origins[0] : sampleType && origins.includes(sampleType) ? sampleType : '');
    if (presetId && !presetsFor(t || undefined).some((p) => p.id === presetId)) setPresetId('');
  }

  const unit = analysisType ? unitFor(analysisType) : 'bp';
  const presets = presetsFor(analysisType || undefined);
  const selectedPreset = presets.find((p) => p.id === presetId);
  const targetValue = targetText.trim() ? parseNumber(targetText) : null;
  const tolerance = parseNumber(toleranceText);
  const labErrors = [
    ...(targetText.trim() && targetValue === null ? ['El valor buscado debe ser un número mayor que cero (p. ej. «750» o «66,2»).'] : []),
    ...(targetValue !== null && (tolerance === null || tolerance > 100) ? ['La tolerancia debe estar entre 0 y 100 %.'] : []),
  ];

  const ready = Boolean(image && code.trim() && analyst.trim()) && labErrors.length === 0;

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!image || !ready) return;
    setBusy(true);
    try {
      const lab: LabData = {
        analysisType: analysisType || undefined,
        sampleType: sampleType || undefined,
        presetId: presetId || undefined,
        target: targetValue !== null ? { value: targetValue, unit, tolerancePct: tolerance ?? DEFAULT_TOLERANCE_PCT } : undefined,
      };
      const { analysis } = await orch.startAnalysis(
        image,
        { sampleCode: code, analyst, description, notes, sourcePath: source },
        lab,
      );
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

          <fieldset aria-label="Datos del laboratorio">
            <legend>Datos del laboratorio (opcional)</legend>
            <div className="row wrap" role="radiogroup" aria-label="Tipo de análisis">
              <span className="field-label">Tipo de análisis</span>
              {(['', 'dna', 'protein'] as const).map((t) => (
                <label key={t || 'none'} className="row">
                  <input type="radio" name="analysisType" checked={analysisType === t} onChange={() => chooseType(t)} />
                  {t ? ANALYSIS_TYPE_LABEL[t] : 'Sin indicar'}
                </label>
              ))}
            </div>
            <Field label="Origen de la muestra">
              <select
                aria-label="Origen de la muestra"
                value={sampleType}
                disabled={!analysisType}
                onChange={(e) => setSampleType(e.target.value as SampleType | '')}
              >
                <option value="">{analysisType ? 'Sin indicar' : 'Elija primero el tipo de análisis'}</option>
                {(analysisType ? sampleTypesFor(analysisType) : []).map((o) => (
                  <option key={o} value={o}>
                    {SAMPLE_TYPE_LABEL[o]}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Marcador de peso"
              hint={
                selectedPreset
                  ? `${selectedPreset.manufacturer} ${selectedPreset.catalog} · ${selectedPreset.range}${selectedPreset.confirmed ? '' : ' · pesos preliminares, por confirmar con la ficha técnica'}`
                  : analysisType === 'protein'
                    ? 'Aún no hay marcadores de proteína en la lista: ingréselo en kDa en Especificar.'
                    : 'Sin elegir se usa el marcador predeterminado de Configuración. Se puede cambiar en Especificar.'
              }
            >
              <select aria-label="Marcador de peso" value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                <option value="">{analysisType === 'protein' ? 'Ingresar en Especificar (kDa)' : 'Predeterminado de Configuración'}</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.weights}>
                    {p.name} ({p.manufacturer} {p.catalog}){p.weights ? '' : ' · faltan los pesos de la ficha'}
                  </option>
                ))}
              </select>
            </Field>
            <div className="row wrap top">
              <Field label={`${targetLabel(analysisType || undefined)} (${unit})`} hint="La banda que se espera encontrar en las muestras">
                <input value={targetText} onChange={(e) => setTargetText(e.target.value)} name="target" inputMode="decimal" placeholder="opcional" />
              </Field>
              <Field label="Tolerancia (%)" hint={`Por defecto ${DEFAULT_TOLERANCE_PCT} %`}>
                <input value={toleranceText} onChange={(e) => setToleranceText(e.target.value)} name="tolerance" inputMode="decimal" disabled={!targetText.trim()} />
              </Field>
            </div>
            {labErrors.map((m) => (
              <div key={m} className="alert alert-error" role="alert">
                {m}
              </div>
            ))}
          </fieldset>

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
