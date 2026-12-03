"""FastAPI entrypoint for the standalone vasista22 Tamil ASR microservice."""

from contextlib import asynccontextmanager
import hmac
import os
import sys
import tempfile
from typing import Optional

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Response, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
import psutil

from .config import settings
from .model import engine

# Ensure clean UTF-8 logs on Windows and Linux without charmap errors
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
        sys.stderr.reconfigure(encoding="utf-8", errors="backslashreplace")
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        engine.load()
    except Exception as exc:
        print(f"[ASR] Startup preload warning: {exc}")
    yield


app = FastAPI(
    title="Sangam Tamil ASR Service",
    description="Standalone vasista22/whisper-tamil-small speech-to-text API",
    version=settings.service_version,
    lifespan=lifespan,
)

if settings.allow_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allow_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )


def verify_api_key(x_api_key: Optional[str] = Header(default=None, alias="X-API-Key")) -> None:
    """Enforce X-API-Key authentication when ENGINE_API_KEY is configured."""
    expected = settings.engine_api_key
    if not expected:
        return
    if not x_api_key or not hmac.compare_digest(x_api_key, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid X-API-Key",
        )


def _health_payload() -> dict:
    proc = psutil.Process(os.getpid())
    memory_mb = round(proc.memory_info().rss / (1024 * 1024), 1)
    return {
        "status": "ready" if engine.is_loaded else "standby",
        "version": settings.service_version,
        "model_id": settings.model_id,
        "is_loaded": engine.is_loaded,
        "memory_mb": memory_mb,
        "cpu_threads": settings.cpu_threads,
        "default_beam_size": settings.beam_size,
        "max_concurrent_transcriptions": settings.max_concurrent_transcriptions,
        "auth_enabled": bool(settings.engine_api_key),
    }


@app.get("/health")
def health():
    """Container liveness and status probe."""
    return _health_payload()


@app.get("/ready")
def readiness(response: Response):
    """Readiness probe: returns 503 until vasista22 model is loaded in RAM."""
    payload = _health_payload()
    if not engine.is_loaded:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return payload


@app.post("/transcribe", dependencies=[Depends(verify_api_key)])
def transcribe_audio(
    file: UploadFile = File(...),
    language: Optional[str] = Query(default=None, description="Language code (default: ta, or auto)"),
    beam_size: Optional[int] = Query(default=None, ge=1, le=10, description="Beam search width (1-10)"),
    denoise: Optional[bool] = Query(default=None, description="Apply STFT spectral denoising + RMS normalization"),
):
    """Decode and transcribe an uploaded audio file using vasista22/whisper-tamil-small."""
    max_bytes = settings.max_upload_mb * 1024 * 1024
    content = file.file.read(max_bytes + 1)

    if not content:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded audio file is empty")
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Audio exceeds {settings.max_upload_mb} MB upload limit",
        )

    suffix = os.path.splitext(file.filename or "")[1] or ".wav"
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(content)
            tmp_path = tmp.name

        return engine.transcribe_file(
            tmp_path,
            language=language,
            beam_size=beam_size,
            apply_denoise=denoise,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host=settings.host, port=settings.port)
