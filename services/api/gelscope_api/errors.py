"""Errores de la API en application/problem+json (RFC 9457)."""
from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

PROBLEM_JSON = "application/problem+json"


class ApiError(Exception):
    status = 500
    code = "model_error"
    title = "Error interno"

    def __init__(self, detail: str | None = None, job_id: str | None = None,
                 retry_after: int | None = None):
        super().__init__(detail or self.title)
        self.detail = detail
        self.job_id = job_id
        self.retry_after = retry_after

    def problem(self) -> dict:
        body = {
            "type": "https://gelscope/errors/" + self.code.replace("_", "-"),
            "title": self.title,
            "status": self.status,
            "code": self.code,
        }
        if self.detail:
            body["detail"] = self.detail
        if self.job_id:
            body["jobId"] = self.job_id
        return body


class ImageTooLarge(ApiError):
    status, code, title = 413, "image_too_large", "Imagen demasiado grande"


class UnsupportedMedia(ApiError):
    status, code, title = 415, "unsupported_media", "Formato no admitido"


class InvalidSpec(ApiError):
    status, code, title = 422, "invalid_spec", "Especificación no válida"


class JobConflict(ApiError):
    status, code, title = 409, "job_conflict", "Conflicto de trabajo"


class JobNotFound(ApiError):
    status, code, title = 404, "job_not_found", "Trabajo no encontrado"


class JobNotReady(ApiError):
    status, code, title = 409, "job_not_ready", "Resultado no disponible"


class JobExpired(ApiError):
    status, code, title = 410, "job_expired", "Trabajo expirado"


class ModelError(ApiError):
    status, code, title = 500, "model_error", "Error del modelo"


class ServiceUnavailable(ApiError):
    status, code, title = 503, "service_unavailable", "Servicio no disponible"


def generic_problem(status: int, detail: str | None = None) -> ApiError:
    """Error del framework (ruta inexistente, método no permitido, cuerpo mal formado).

    Sale como problem+json; `code` sigue el enum del contrato: 404 → job_not_found, otros 4xx →
    invalid_spec, 5xx → model_error.
    """
    base = JobNotFound if status == 404 else InvalidSpec if status < 500 else ModelError
    err = base(detail)
    err.status = status
    return err


def problem_response(exc: ApiError) -> JSONResponse:
    headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after is not None else None
    return JSONResponse(exc.problem(), status_code=exc.status, media_type=PROBLEM_JSON,
                        headers=headers)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError):
        return problem_response(exc)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException):
        text = {404: "La ruta no existe", 405: "Método no permitido"}.get(exc.status_code)
        resp = problem_response(generic_problem(exc.status_code, text or "Solicitud no válida"))
        if exc.headers:
            resp.headers.update(exc.headers)  # p. ej. Allow en 405
        return resp

    @app.exception_handler(Exception)
    async def _unexpected(_: Request, exc: Exception):
        # Sin el texto de la excepción: puede traer rutas o datos; el detalle va al registro.
        logging.getLogger("gelscope").exception("error no controlado", exc_info=exc)
        return problem_response(generic_problem(500, "Error interno del servicio"))

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(p) for p in first.get("loc", ()))
        return problem_response(InvalidSpec(f"{loc}: {first.get('msg', 'solicitud no válida')}"))
