import type { ReactNode } from 'react';
import type { ReviewStatus } from '../../../shared/types';
import { REVIEW_LABEL } from '../labels';

const STEPS = ['Importar', 'Especificar', 'Resultados', 'Exportar'] as const;

/** Indicador de cuatro pasos del flujo principal (SRS 3.1.1). */
export function StepIndicator({ current, reachable, onGo }: { current: number; reachable: number; onGo: (step: number) => void }) {
  return (
    <ol className="steps" aria-label="Pasos del análisis">
      {STEPS.map((label, i) => {
        const state = i === current ? 'current' : i < current ? 'done' : 'todo';
        return (
          <li key={label} className={`step step-${state}`} aria-current={i === current ? 'step' : undefined}>
            <button disabled={i > reachable} onClick={() => onGo(i)}>
              <span className="step-num" aria-hidden>
                {state === 'done' ? '✓' : i + 1}
              </span>
              <span>{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Estado de revisión con símbolo y texto: no depende solo del color (RNF-USA-02). */
export function ReviewBadge({ status }: { status: ReviewStatus }) {
  const l = REVIEW_LABEL[status];
  return (
    <span className={`badge badge-${status}`}>
      <span aria-hidden className="badge-icon">
        {l.icon}
      </span>
      {l.text}
    </span>
  );
}

export function Field({ label, children, hint, required }: { label: string; children: ReactNode; hint?: string; required?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {required && <abbr title="Obligatorio"> *</abbr>}
      </span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="spinner-row" role="status">
      <span className="spinner" aria-hidden />
      {label}
    </span>
  );
}

export function ConfirmDialog(props: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="overlay" role="presentation">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h3 id="dlg-title">{props.title}</h3>
        <div className="dialog-body">{props.children}</div>
        <div className="row end">
          <button onClick={props.onCancel}>Cancelar</button>
          <button className={props.danger ? 'danger' : 'primary'} onClick={props.onConfirm} autoFocus>
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Imagen con una capa SVG en píxeles de la imagen original. */
export function GelCanvas(props: {
  imageUrl: string | null;
  width: number;
  height: number;
  svgRef?: React.Ref<SVGSVGElement>;
  children?: ReactNode;
  className?: string;
  svgProps?: React.SVGProps<SVGSVGElement>;
}) {
  const unit = Math.max(props.width, props.height) / 900;
  return (
    <div className={`canvas ${props.className ?? ''}`} style={{ aspectRatio: `${props.width} / ${props.height}` }}>
      {props.imageUrl ? <img src={props.imageUrl} alt="Imagen del gel" draggable={false} /> : <div className="canvas-empty">Cargando imagen…</div>}
      <svg
        ref={props.svgRef}
        viewBox={`0 0 ${props.width} ${props.height}`}
        preserveAspectRatio="none"
        data-unit={unit}
        {...props.svgProps}
      >
        {props.children}
      </svg>
    </div>
  );
}
