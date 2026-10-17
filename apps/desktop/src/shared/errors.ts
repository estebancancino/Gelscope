// Errores con nombre: nunca se devuelve null para indicar un fallo.
// Los mensajes están en español porque pueden mostrarse al usuario.

export class GelscopeError extends Error {
  constructor(
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

function defineError(name: string, defaultMessage: string) {
  const cls = class extends GelscopeError {
    constructor(message?: string, details?: Record<string, unknown>) {
      super(message ?? defaultMessage, details);
      this.name = name;
    }
  };
  Object.defineProperty(cls, 'name', { value: name });
  return cls;
}

// M3 · importación y persistencia
export const UnsupportedFormatError = defineError(
  'UnsupportedFormatError',
  'El archivo no es una imagen TIFF, PNG o JPEG.',
);
export const EmptyFileError = defineError('EmptyFileError', 'El archivo está vacío.');
export const CorruptImageError = defineError(
  'CorruptImageError',
  'La imagen está dañada o no se puede leer.',
);
export const StorageError = defineError('StorageError', 'No se pudo guardar la información.');
export const ValidationError = defineError('ValidationError', 'Los datos ingresados no son válidos.');
export const NotFoundError = defineError('NotFoundError', 'No se encontró el elemento solicitado.');
export const IncompatibleBackupError = defineError(
  'IncompatibleBackupError',
  'El respaldo no es compatible con esta versión de Gelscope.',
);
export const NothingToUndoError = defineError('NothingToUndoError', 'No hay decisiones para deshacer.');

// M1 · cliente API
export const NetworkError = defineError(
  'NetworkError',
  'No hay conexión con el servidor de análisis. Revise su red e intente de nuevo.',
);
export const ServiceUnavailableError = defineError(
  'ServiceUnavailableError',
  'El servicio de análisis no está disponible por ahora.',
);
export const ImageTooLargeError = defineError('ImageTooLargeError', 'La imagen supera el tamaño máximo permitido.');
export const UnsupportedMediaError = defineError('UnsupportedMediaError', 'El servidor no admite este formato de imagen.');
export const InvalidSpecError = defineError('InvalidSpecError', 'La especificación del análisis no es válida.');
export const JobConflictError = defineError('JobConflictError', 'Ya existe un trabajo con ese identificador y otra imagen.');
export const JobNotFoundError = defineError('JobNotFoundError', 'El servidor no encontró el trabajo.');
export const JobNotReadyError = defineError('JobNotReadyError', 'El resultado todavía no está disponible.');
export const JobExpiredError = defineError('JobExpiredError', 'El resultado expiró y fue eliminado del servidor.');
export const ModelServiceError = defineError('ModelServiceError', 'El modelo no pudo procesar la imagen.');
export const InvalidResponseError = defineError('InvalidResponseError', 'La respuesta del servidor no tiene el formato esperado.');

// M4 · exportación
export const ExportError = defineError('ExportError', 'No se pudo generar el archivo de exportación.');
export const ExportBlockedError = defineError(
  'ExportBlockedError',
  'El resultado está desactualizado: vuelva a procesar el análisis antes de exportar.',
);

const REGISTRY: Record<string, new (message?: string, details?: Record<string, unknown>) => GelscopeError> = {
  UnsupportedFormatError, EmptyFileError, CorruptImageError, StorageError, ValidationError,
  NotFoundError, IncompatibleBackupError, NothingToUndoError, NetworkError,
  ServiceUnavailableError, ImageTooLargeError, UnsupportedMediaError, InvalidSpecError,
  JobConflictError, JobNotFoundError, JobNotReadyError, JobExpiredError, ModelServiceError,
  InvalidResponseError, ExportError, ExportBlockedError,
};

export interface SerializedError {
  name: string;
  message: string;
  details?: Record<string, unknown>;
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    const details = err instanceof GelscopeError ? err.details : undefined;
    return { name: err.name, message: err.message, ...(details ? { details } : {}) };
  }
  return { name: 'Error', message: String(err) };
}

/** Reconstruye un error con nombre a partir de su forma serializada (IPC). */
export function deserializeError(s: SerializedError): Error {
  const Ctor = REGISTRY[s.name];
  if (Ctor) return new Ctor(s.message, s.details);
  const e = new Error(s.message);
  e.name = s.name;
  return e;
}
