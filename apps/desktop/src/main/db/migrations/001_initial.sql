-- Gelscope · Base de datos local (SQLite)
-- Modelo físico derivado del SRS 0.1.0 (4.1 Modelo lógico de datos) y del Contrato de funciones v0.1.
-- Convenciones: identificadores UUID v4 como TEXT, fechas ISO 8601 con zona horaria como TEXT,
-- booleanos como INTEGER 0/1, coordenadas en píxeles de la imagen original, listas como JSON en TEXT.

PRAGMA foreign_keys = ON;

CREATE TABLE analista (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    creado_en   TEXT    NOT NULL
);

CREATE TABLE analisis (
    id                  TEXT    PRIMARY KEY,                          -- UUID v4
    codigo_muestra      TEXT    NOT NULL CHECK (length(trim(codigo_muestra)) > 0),
    analista_id         INTEGER NOT NULL REFERENCES analista(id),
    creado_en           TEXT    NOT NULL,
    descripcion         TEXT,
    notas               TEXT,
    estado              TEXT    NOT NULL DEFAULT 'draft'
                        CHECK (estado IN ('draft','processing','results_pending_review','reviewed','exported')),
    resultado_obsoleto  INTEGER NOT NULL DEFAULT 0 CHECK (resultado_obsoleto IN (0,1)),   -- RF-17
    version_modelo      TEXT
);

CREATE TABLE imagen (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id     TEXT    NOT NULL UNIQUE REFERENCES analisis(id) ON DELETE CASCADE,
    ruta_local      TEXT    NOT NULL,                                 -- copia administrada (RF-03)
    ruta_origen     TEXT,
    formato         TEXT    NOT NULL CHECK (formato IN ('tiff','png','jpeg')),
    ancho_px        INTEGER NOT NULL CHECK (ancho_px > 0),
    alto_px         INTEGER NOT NULL CHECK (alto_px > 0),
    sha256          TEXT    NOT NULL CHECK (length(sha256) = 64),
    importada_en    TEXT    NOT NULL,
    ruta_anotada    TEXT
);

CREATE TABLE especificacion (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id             TEXT    NOT NULL UNIQUE REFERENCES analisis(id) ON DELETE CASCADE,
    recorte_x               INTEGER,
    recorte_y               INTEGER,
    recorte_ancho           INTEGER,
    recorte_alto            INTEGER,
    rotacion_grados         REAL    NOT NULL DEFAULT 0,
    numero_carriles         INTEGER CHECK (numero_carriles > 0),
    separadores_x_json      TEXT,                                     -- [x1, x2, ...]
    zona_ruido_json         TEXT,                                     -- {x, y, ancho, alto}
    umbral_bandas           REAL    NOT NULL CHECK (umbral_bandas BETWEEN 0 AND 1),
    umbral_cuestionable     REAL    NOT NULL CHECK (umbral_cuestionable BETWEEN 0 AND 1),
    marcador_nombre         TEXT,
    marcador_escala_json    TEXT,                                     -- pesos conocidos del marcador
    actualizada_en          TEXT    NOT NULL
);

CREATE TABLE especificacion_carril (
    especificacion_id   INTEGER NOT NULL REFERENCES especificacion(id) ON DELETE CASCADE,
    indice              INTEGER NOT NULL CHECK (indice >= 1),
    tipo                TEXT    NOT NULL CHECK (tipo IN ('marker','control','sample','empty','excluded')),
    PRIMARY KEY (especificacion_id, indice)
);

CREATE TABLE trabajo (
    id              TEXT    PRIMARY KEY,                              -- jobId enviado a la API
    analisis_id     TEXT    NOT NULL REFERENCES analisis(id) ON DELETE CASCADE,
    tarea           TEXT    NOT NULL CHECK (tarea IN ('lanes','full')),
    estado          TEXT    NOT NULL
                    CHECK (estado IN ('queued','running','completed','failed','cancelled','expired')),
    etapa           TEXT,
    enviado_en      TEXT    NOT NULL,
    finalizado_en   TEXT,
    error_codigo    TEXT
);

CREATE TABLE resultado (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id         TEXT    NOT NULL REFERENCES analisis(id) ON DELETE CASCADE,
    trabajo_id          TEXT    NOT NULL UNIQUE REFERENCES trabajo(id),
    modelo_nombre       TEXT    NOT NULL,
    modelo_version      TEXT    NOT NULL,
    recibido_en         TEXT    NOT NULL,
    vigente             INTEGER NOT NULL DEFAULT 1 CHECK (vigente IN (0,1)),
    advertencias_json   TEXT,
    resumen_json        TEXT
);
-- Solo un resultado vigente por análisis
CREATE UNIQUE INDEX ux_resultado_vigente ON resultado(analisis_id) WHERE vigente = 1;

CREATE TABLE carril (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    resultado_id        INTEGER NOT NULL REFERENCES resultado(id) ON DELETE CASCADE,
    indice              INTEGER NOT NULL CHECK (indice >= 1),
    caja_x              INTEGER NOT NULL,
    caja_y              INTEGER NOT NULL,
    caja_ancho          INTEGER NOT NULL,
    caja_alto           INTEGER NOT NULL,
    tipo                TEXT    NOT NULL CHECK (tipo IN ('marker','control','sample','empty','excluded')),
    senal               TEXT    NOT NULL CHECK (senal IN ('present','absent','empty','excluded')),  -- RF-13
    confianza           REAL    NOT NULL CHECK (confianza BETWEEN 0 AND 1),
    cuestionable        INTEGER NOT NULL DEFAULT 0 CHECK (cuestionable IN (0,1)),
    motivos_json        TEXT,
    estado_revision     TEXT    NOT NULL DEFAULT 'automatico'
                        CHECK (estado_revision IN ('automatico','pendiente','confirmado','descartado','corregido')),
    UNIQUE (resultado_id, indice)
);

CREATE TABLE banda (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    carril_id           INTEGER NOT NULL REFERENCES carril(id) ON DELETE CASCADE,
    caja_x              INTEGER NOT NULL,
    caja_y              INTEGER NOT NULL,
    caja_ancho          INTEGER NOT NULL,
    caja_alto           INTEGER NOT NULL,
    y_centro            REAL    NOT NULL,
    confianza           REAL    NOT NULL CHECK (confianza BETWEEN 0 AND 1),
    peso_molecular      REAL,                                         -- NULL sin marcador válido (RF-14)
    unidad_peso         TEXT    CHECK (unidad_peso IN ('bp','kDa')),
    cuestionable        INTEGER NOT NULL DEFAULT 0 CHECK (cuestionable IN (0,1)),
    motivos_json        TEXT,
    estado_revision     TEXT    NOT NULL DEFAULT 'automatico'
                        CHECK (estado_revision IN ('automatico','pendiente','confirmado','descartado','corregido'))
);

CREATE TABLE decision_revision (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id         TEXT    NOT NULL REFERENCES analisis(id) ON DELETE CASCADE,
    carril_id           INTEGER REFERENCES carril(id) ON DELETE CASCADE,
    banda_id            INTEGER REFERENCES banda(id) ON DELETE CASCADE,
    accion              TEXT    NOT NULL CHECK (accion IN ('confirm','discard','correct')),
    valor_anterior_json TEXT,
    valor_nuevo_json    TEXT,
    analista_id         INTEGER NOT NULL REFERENCES analista(id),
    decidida_en         TEXT    NOT NULL,
    deshecha            INTEGER NOT NULL DEFAULT 0 CHECK (deshecha IN (0,1)),          -- RF-16 deshacer
    CHECK ((carril_id IS NULL) <> (banda_id IS NULL))                                   -- exactamente uno
);

CREATE TABLE exportacion (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id         TEXT    NOT NULL REFERENCES analisis(id) ON DELETE CASCADE,
    resultado_id        INTEGER NOT NULL REFERENCES resultado(id),
    carpeta_destino     TEXT    NOT NULL,
    exportada_en        TEXT    NOT NULL,
    resultado           TEXT    NOT NULL CHECK (resultado IN ('ok','error')),
    mensaje_error       TEXT
);

CREATE TABLE archivo_exportado (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    exportacion_id      INTEGER NOT NULL REFERENCES exportacion(id) ON DELETE CASCADE,
    formato             TEXT    NOT NULL CHECK (formato IN ('pdf','csv','png')),
    nombre_archivo      TEXT    NOT NULL,
    UNIQUE (exportacion_id, formato)
);

CREATE TABLE auditoria (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    analisis_id         TEXT    REFERENCES analisis(id) ON DELETE SET NULL,
    analista_id         INTEGER REFERENCES analista(id),
    accion              TEXT    NOT NULL,
    entidad             TEXT    NOT NULL,
    entidad_id          TEXT,
    valor_anterior      TEXT,
    valor_nuevo         TEXT,
    ocurrida_en         TEXT    NOT NULL
);

CREATE TABLE configuracion (
    clave               TEXT    PRIMARY KEY,                          -- p. ej. 'umbral_bandas', 'carpeta_exportacion'
    valor               TEXT    NOT NULL,
    actualizada_en      TEXT    NOT NULL
);

-- Índices para el historial (RF-19, RNF-REN-02: < 3 s con 5.000 análisis)
CREATE INDEX ix_analisis_codigo   ON analisis(codigo_muestra);
CREATE INDEX ix_analisis_analista ON analisis(analista_id);
CREATE INDEX ix_analisis_fecha    ON analisis(creado_en);
CREATE INDEX ix_analisis_estado   ON analisis(estado);
CREATE INDEX ix_trabajo_analisis  ON trabajo(analisis_id);
CREATE INDEX ix_carril_resultado  ON carril(resultado_id);
CREATE INDEX ix_banda_carril      ON banda(carril_id);
CREATE INDEX ix_decision_analisis ON decision_revision(analisis_id);
CREATE INDEX ix_auditoria_analisis ON auditoria(analisis_id);
