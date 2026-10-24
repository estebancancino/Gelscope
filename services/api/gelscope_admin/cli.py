"""CLI de administración (se ejecuta por SSH en la VPS). No expone red.

Lee jobs.db y logs/ de GELSCOPE_HOME (o --home). Comandos:
  status | jobs list | jobs show <jobId> | logs tail | purge --expired | purge <jobId>
RF-27: la purga confirma que no quedan archivos temporales.
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

from gelscope_api.config import Settings
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.errors import ApiError
from gelscope_api.jobs_repo import Job, JobsRepo, iso
from gelscope_api.temp_store import UPLOADS_DIRNAME, TempStore, purge_expired, purge_job

EXIT_OK, EXIT_ERROR, EXIT_NOT_FOUND = 0, 1, 2


def _home(args: argparse.Namespace) -> Path:
    return Path(args.home or os.environ.get("GELSCOPE_HOME", "var"))


def _readonly(db: Path) -> sqlite3.Connection:
    if not db.is_file():
        raise FileNotFoundError(f"No existe {db}. ¿Es correcta la carpeta (--home / GELSCOPE_HOME)?")
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def _job_dict(row: sqlite3.Row, now: float, tmp: Path) -> dict:
    d = {
        "jobId": row["job_id"], "task": row["task"], "state": row["state"], "stage": row["stage"],
        "progress": row["progress"], "createdAt": iso(row["created_epoch"]),
        "updatedAt": iso(row["updated_epoch"]), "expiresAt": iso(row["expires_epoch"]),
        "expired": now >= row["expires_epoch"], "format": row["image_format"],
        "width": row["width"], "height": row["height"], "dataDeleted": bool(row["data_deleted"]),
        "tempFiles": sorted(p.name for p in (tmp / row["job_id"]).glob("*")) if (tmp / row["job_id"]).is_dir() else [],
    }
    if row["error_json"]:
        d["error"] = json.loads(row["error_json"])
    return d


def model_info(settings: Settings) -> dict:
    """Versión del modelo que cargaría la API, sin cargarlo (solo lee la configuración)."""
    if settings.engine == "fake":
        return {"name": "gelscope-fake", "version": "0.0.1", "loaded": True}
    if settings.model_path and Path(settings.model_path).is_file():
        return {"name": "gelscope-unet", "version": Path(settings.model_path).stem, "loaded": True}
    return {"name": ClassicEngine.name, "version": ClassicEngine.version, "loaded": True,
            "note": "sin pesos: motor clásico"}


def cmd_status(args: argparse.Namespace) -> int:
    home = _home(args)
    settings = Settings.from_env()
    con = _readonly(home / "jobs.db")
    now = time.time()
    counts = {r["state"]: r["n"] for r in con.execute("SELECT state, COUNT(*) AS n FROM jobs GROUP BY state")}
    running = con.execute("SELECT * FROM jobs WHERE state='running'").fetchone()
    tmp = home / "tmp"
    out = {
        "home": str(home),
        "queue": {"pending": counts.get("queued", 0), "running": counts.get("running", 0)},
        "runningJob": _job_dict(running, now, tmp) if running else None,
        "jobsByState": counts,
        "model": model_info(settings),
        "tmpDirs": (len([p for p in tmp.iterdir() if p.is_dir() and p.name != UPLOADS_DIRNAME])
                    if tmp.is_dir() else 0),
        "jobTtlSeconds": settings.job_ttl_seconds,
    }
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return EXIT_OK
    print(f"Carpeta de datos : {home}")
    print(f"Cola             : {out['queue']['pending']} en espera, {out['queue']['running']} en ejecución")
    if running:
        j = out["runningJob"]
        print(f"Trabajo en curso : {j['jobId']} ({j['task']}, etapa {j['stage']}, {j['progress']:.0%})")
    else:
        print("Trabajo en curso : ninguno")
    m = out["model"]
    print(f"Modelo           : {m['name']} {m['version']}" + (f" ({m['note']})" if "note" in m else ""))
    print("Por estado       : " + (", ".join(f"{k}={v}" for k, v in sorted(counts.items())) or "sin trabajos"))
    print(f"Carpetas en tmp/ : {out['tmpDirs']}")
    return EXIT_OK


def cmd_jobs_list(args: argparse.Namespace) -> int:
    con = _readonly(_home(args) / "jobs.db")
    sql, params = "SELECT * FROM jobs", []
    if args.state:
        sql += " WHERE state = ?"
        params.append(args.state)
    sql += " ORDER BY seq DESC LIMIT ?"
    params.append(max(0, args.limit))
    now, tmp = time.time(), _home(args) / "tmp"
    rows = [_job_dict(r, now, tmp) for r in con.execute(sql, params)]
    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return EXIT_OK
    if not rows:
        print("No hay trabajos.")
        return EXIT_OK
    print(f"{'JOB ID':36}  {'TAREA':5}  {'ESTADO':9}  {'ETAPA':16}  {'CREADO':25}  VENCE")
    for r in rows:
        print(f"{r['jobId']:36}  {r['task']:5}  {r['state']:9}  {str(r['stage'] or '-'):16}  {r['createdAt']:25}  {r['expiresAt']}")
    return EXIT_OK


def cmd_jobs_show(args: argparse.Namespace) -> int:
    home = _home(args)
    con = _readonly(home / "jobs.db")
    row = con.execute("SELECT * FROM jobs WHERE job_id = ?", (args.job_id,)).fetchone()
    if row is None:
        print(f"No existe el trabajo {args.job_id}.", file=sys.stderr)
        return EXIT_NOT_FOUND
    print(json.dumps(_job_dict(row, time.time(), home / "tmp"), ensure_ascii=False, indent=2))
    return EXIT_OK


def cmd_logs_tail(args: argparse.Namespace) -> int:
    log = _home(args) / "logs" / "gelscope-api.log"
    if not log.is_file():
        print(f"No hay registro en {log}.", file=sys.stderr)
        return EXIT_NOT_FOUND
    lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    if args.job:
        lines = [ln for ln in lines if f"job={args.job}" in ln]
    for ln in (lines[-args.lines:] if args.lines > 0 else []):
        print(ln)
    if args.follow:
        try:
            with log.open(encoding="utf-8", errors="replace") as fh:
                fh.seek(0, os.SEEK_END)
                while True:
                    ln = fh.readline()
                    if not ln:
                        time.sleep(0.5)
                    elif not args.job or f"job={args.job}" in ln:
                        print(ln, end="", flush=True)
        except KeyboardInterrupt:
            pass
    return EXIT_OK


def _writable(args: argparse.Namespace) -> tuple[JobsRepo, TempStore]:
    home = _home(args)
    if not (home / "jobs.db").is_file():
        raise FileNotFoundError(f"No existe {home / 'jobs.db'}. ¿Es correcta la carpeta (--home / GELSCOPE_HOME)?")
    return JobsRepo(home / "jobs.db", time.time), TempStore(home / "tmp")


def cmd_purge(args: argparse.Namespace) -> int:
    if bool(args.expired) == bool(args.job_id):
        print("Indique --expired o un jobId (no ambos).", file=sys.stderr)
        return EXIT_ERROR
    repo, store = _writable(args)
    try:
        if args.expired:
            n = purge_expired(repo, store, time.time(), orphan_grace_seconds=120)
            left = store.job_dirs()
            print(f"Trabajos expirados purgados: {n}. Carpetas restantes en tmp/: {len(left)}.")
            return EXIT_OK
        job: Job | None = repo.get(args.job_id)
        if job is None:
            print(f"No existe el trabajo {args.job_id}.", file=sys.stderr)
            return EXIT_NOT_FOUND
        done = purge_job(repo, store, args.job_id, "cancelled")
        gone = not store.job_dir(args.job_id).exists()
        print(f"Trabajo {args.job_id}: estado {done.state}; archivos temporales {'eliminados' if gone else 'AÚN PRESENTES'}.")
        return EXIT_OK if gone else EXIT_ERROR
    finally:
        repo.close()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="gelscope-admin", description="Administración de la API de Gelscope (solo local, sin red).")
    p.add_argument("--home", help="Carpeta de datos (por defecto GELSCOPE_HOME o ./var)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("status", help="Cola, trabajo en curso y versión del modelo")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_status)

    j = sub.add_parser("jobs", help="Consultar trabajos").add_subparsers(dest="jobs_cmd", required=True)
    jl = j.add_parser("list", help="Lista los trabajos recientes")
    jl.add_argument("--state", choices=["queued", "running", "completed", "failed", "cancelled", "expired"])
    jl.add_argument("--limit", type=int, default=50)
    jl.add_argument("--json", action="store_true")
    jl.set_defaults(fn=cmd_jobs_list)
    js = j.add_parser("show", help="Detalle de un trabajo")
    js.add_argument("job_id")
    js.set_defaults(fn=cmd_jobs_show)

    lg = sub.add_parser("logs", help="Registros").add_subparsers(dest="logs_cmd", required=True)
    lt = lg.add_parser("tail", help="Últimas líneas del registro")
    lt.add_argument("-n", "--lines", type=int, default=50)
    lt.add_argument("-f", "--follow", action="store_true")
    lt.add_argument("--job", help="Filtrar por jobId")
    lt.set_defaults(fn=cmd_logs_tail)

    pg = sub.add_parser("purge", help="Elimina datos temporales (RF-27)")
    pg.add_argument("job_id", nargs="?", help="Purga un trabajo concreto")
    pg.add_argument("--expired", action="store_true", help="Purga todos los trabajos vencidos")
    pg.set_defaults(fn=cmd_purge)
    return p


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):  # salida UTF-8 también en consolas con otra codificación
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    args = build_parser().parse_args(argv)
    try:
        return args.fn(args)
    except (FileNotFoundError, ApiError, sqlite3.Error) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return EXIT_ERROR


if __name__ == "__main__":
    raise SystemExit(main())
