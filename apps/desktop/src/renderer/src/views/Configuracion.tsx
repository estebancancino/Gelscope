// Vista Configuración (RF-25, RF-26, RNF-DIS-02).
import { useCallback, useEffect, useState } from 'react';
import type { BackupReport, Defaults, ExportFormat, RestoreReport } from '../../../shared/types';
import { ConfirmDialog, Field, Spinner } from '../components/widgets';
import { useApp } from '../context';
import { formatBytes, isClassic, WEIGHT_UNITS } from '../labels';
import { formatWeights, insecureRemote, parseWeightsDetailed } from '../geometry';

export function Configuracion() {
  const { api, orch, health, refreshHealth, fail, notify, clearAnalysis, detail } = useApp();
  const [cfg, setCfg] = useState<Defaults | null>(null);
  const [weights, setWeights] = useState('');
  const [busy, setBusy] = useState<'save' | 'backup' | 'restore' | null>(null);
  const [backup, setBackup] = useState<BackupReport | null>(null);
  const [restore, setRestore] = useState<RestoreReport | null>(null);
  const [restoreFrom, setRestoreFrom] = useState<string | null>(null);

  const load = useCallback(
    () =>
      orch.loadDefaults().then((c) => {
        setCfg(c);
        setWeights(formatWeights(c.marker.weights));
      }, fail),
    [orch, fail],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (!cfg) return <section className="view">Cargando configuración…</section>;
  const set = (patch: Partial<Defaults>) => setCfg({ ...cfg, ...patch });

  async function save() {
    setBusy('save');
    try {
      const parsed = parseWeightsDetailed(weights);
      if (parsed.ignored.length) {
        throw new Error(`No se entendieron estos pesos del marcador: ${parsed.ignored.join(' · ')}.`);
      }
      await orch.saveDefaults({ ...cfg!, marker: { ...cfg!.marker, weights: parsed.weights } });
      notify('ok', 'Configuración guardada. Los análisis nuevos usarán estos valores; los existentes no cambian.');
      await refreshHealth();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function chooseExportFolder() {
    const p = await api.selectFolder('Carpeta predeterminada de exportación');
    if (p) set({ exportFolder: p });
  }

  async function doBackup() {
    const dest = await api.selectFolder('Carpeta donde guardar el respaldo');
    if (!dest) return;
    setBusy('backup');
    setBackup(null);
    try {
      setBackup(await api.backupHistory(dest));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function pickRestore() {
    const src = await api.selectFolder('Carpeta del respaldo a restaurar');
    if (src) setRestoreFrom(src);
  }

  async function doRestore() {
    const src = restoreFrom!;
    setRestoreFrom(null);
    setBusy('restore');
    setRestore(null);
    try {
      setRestore(await api.restoreHistory(src));
      if (detail) clearAnalysis();
      // La base restaurada trae su propia configuración (URL de la API, marcador…): se vuelve a leer.
      await load();
      await refreshHealth();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  const toggleFormat = (f: ExportFormat) =>
    set({ exportFormats: cfg.exportFormats.includes(f) ? cfg.exportFormats.filter((x) => x !== f) : [...cfg.exportFormats, f] });

  return (
    <section className="view narrow" aria-labelledby="t-cfg">
      <h1 id="t-cfg">Configuración</h1>

      <div className="card">
        <h2>Servidor de análisis</h2>
        <Field label="URL de la API" hint="Ejemplo: https://gelscope.example.org">
          <input value={cfg.apiUrl} onChange={(e) => set({ apiUrl: e.target.value })} name="apiUrl" />
        </Field>
        {insecureRemote(cfg.apiUrl) && (
          <p className="alert alert-warn" role="alert" data-testid="http-warning">
            Esta dirección usa <strong>http://</strong> hacia un equipo remoto: las imágenes y los resultados viajarían sin cifrar. Use https://
            (RNF-SEG-01).
          </p>
        )}
        <div className="row">
          <button onClick={() => void save().then(() => refreshHealth())} className="primary" disabled={busy === 'save'}>
            Guardar y probar conexión
          </button>
        </div>
        <p role="status" data-testid="health-detail">
          {health.state === 'checking' && <Spinner label="Comprobando conexión…" />}
          {health.state === 'ok' && health.info.status === 'degraded' && (
            <>
              ⚠ Conectado, pero el servidor está degradado: {health.info.warning ?? 'el modelo no cargó'}. Con fotos reales el motor clásico no es fiable; avise al administrador.
            </>
          )}
          {health.state === 'ok' && health.info.status !== 'degraded' && (
            <>
              {isClassic(health.info.model.name) && <>⚠ Motor clásico: solo validado con geles sintéticos; con fotos reales falla. Configure el modelo U-Net (MODEL_PATH) en el servidor.<br /></>}
              ✓ Conectado. Modelo <strong>{health.info.model.name}</strong> {health.info.model.version} · límite {formatBytes(health.info.limits.maxImageBytes)} · cola {health.info.queue.pending}
            </>
          )}
          {health.state === 'error' && <>✗ Sin conexión: {health.message}</>}
        </p>
      </div>

      <div className="card">
        <h2>Valores predeterminados de los análisis nuevos</h2>
        <p className="hint">Se copian a la especificación de cada análisis al crearlo; cambiarlos aquí no modifica los análisis existentes.</p>
        <Field label="Marcador de peso (nombre)">
          <input value={cfg.marker.name} onChange={(e) => set({ marker: { ...cfg.marker, name: e.target.value } })} />
        </Field>
        <div className="row wrap">
          <Field label="Unidad">
            <select value={cfg.marker.unit} onChange={(e) => set({ marker: { ...cfg.marker, unit: e.target.value as 'bp' | 'kDa' } })}>
              {WEIGHT_UNITS.map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
          </Field>
          <Field label="Pesos conocidos (de mayor a menor)">
            <input value={weights} onChange={(e) => setWeights(e.target.value)} />
          </Field>
        </div>
        {cfg.marker.name.includes('NO REAL') && <p className="hint">⚠ El marcador de fábrica es un ejemplo y no corresponde a un marcador real del laboratorio.</p>}
        <div className="row wrap">
          <Field label={`Umbral de bandas: ${cfg.bandThreshold.toFixed(2)}`}>
            <input type="range" min={0} max={1} step={0.01} value={cfg.bandThreshold} onChange={(e) => set({ bandThreshold: Number(e.target.value) })} />
          </Field>
          <Field label={`Umbral de cuestionables: ${cfg.questionableThreshold.toFixed(2)}`}>
            <input type="range" min={0} max={1} step={0.01} value={cfg.questionableThreshold} onChange={(e) => set({ questionableThreshold: Number(e.target.value) })} />
          </Field>
        </div>
        <fieldset>
          <legend>Formatos de exportación</legend>
          {(['pdf', 'csv', 'png'] as ExportFormat[]).map((f) => (
            <label key={f} className="check inline">
              <input type="checkbox" checked={cfg.exportFormats.includes(f)} onChange={() => toggleFormat(f)} /> {f.toUpperCase()}
            </label>
          ))}
        </fieldset>
        <div className="row">
          <input readOnly value={cfg.exportFolder} placeholder="Carpeta de exportación predeterminada" aria-label="Carpeta de exportación predeterminada" className="grow" />
          <button onClick={() => void chooseExportFolder()}>Elegir carpeta…</button>
        </div>
        <div className="row end">
          <button className="primary" onClick={() => void save()} disabled={busy === 'save'}>
            Guardar configuración
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Respaldo del historial</h2>
        <p className="hint">Copia la base de datos y las imágenes en la carpeta que elija. Restaurar reemplaza el historial actual.</p>
        <div className="row">
          <button onClick={() => void doBackup()} disabled={busy !== null}>
            Crear respaldo…
          </button>
          <button onClick={() => void pickRestore()} disabled={busy !== null}>
            Restaurar respaldo…
          </button>
          {busy === 'backup' && <Spinner label="Creando respaldo…" />}
          {busy === 'restore' && <Spinner label="Restaurando…" />}
        </div>
        {backup && (
          <div className="alert alert-ok" role="status" data-testid="backup-report">
            Respaldo creado en <code>{backup.path}</code>: {backup.analyses} análisis, {backup.files} archivos, {formatBytes(backup.bytes)}.
          </div>
        )}
        {restore && (
          <div className={`alert ${restore.missingFiles.length || restore.corruptFiles.length || restore.brokenReferences ? 'alert-warn' : 'alert-ok'}`} role="status" data-testid="restore-report">
            <strong>Restauración terminada:</strong> {restore.restoredAnalyses} análisis y {restore.restoredFiles} archivos recuperados.
            {restore.missingFiles.length > 0 && (
              <>
                <p>Archivos faltantes en el respaldo ({restore.missingFiles.length}):</p>
                <ul>{restore.missingFiles.map((f) => <li key={f}><code>{f}</code></li>)}</ul>
              </>
            )}
            {restore.corruptFiles.length > 0 && (
              <>
                <p>Archivos dañados ({restore.corruptFiles.length}):</p>
                <ul>{restore.corruptFiles.map((f) => <li key={f}><code>{f}</code></li>)}</ul>
              </>
            )}
            {restore.previousBackup && <p>Copia del historial anterior: <code>{restore.previousBackup}</code></p>}
            {restore.brokenReferences > 0 && <p>{restore.brokenReferences} imágenes quedaron sin archivo.</p>}
          </div>
        )}
      </div>

      {restoreFrom && (
        <ConfirmDialog title="Restaurar respaldo" confirmLabel="Restaurar y reemplazar" danger onConfirm={() => void doRestore()} onCancel={() => setRestoreFrom(null)}>
          <p>
            Se reemplazará todo el historial actual por el de <code>{restoreFrom}</code>.
          </p>
          <p className="hint">Antes de reemplazarlo, Gelscope guarda una copia del historial actual en la carpeta «respaldos» de sus datos.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
