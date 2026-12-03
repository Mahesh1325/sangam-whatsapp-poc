"""Runtime configuration loaded from environment variables."""

from dataclasses import dataclass, field
import os
from pathlib import Path
from typing import List


BASE_DIR = Path(__file__).resolve().parent.parent


def _parse_bool(value: str, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def _parse_csv(value: str) -> List[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def resolve_model_dir() -> str:
    """Resolve local CTranslate2 model directory with override support."""
    env_dir = os.getenv("MODEL_DIR", "").strip()
    if env_dir:
        return env_dir

    candidates = [
        BASE_DIR / "models" / "whisper-ta-small",
        BASE_DIR / "voice-engine" / "models" / "whisper-ta-small",
    ]
    for path in candidates:
        if path.exists():
            return str(path)

    return str(candidates[0])


@dataclass(frozen=True)
class Settings:
    service_version: str = "3.0.0"
    model_id: str = "vasista22/whisper-tamil-small"
    model_dir: str = field(default_factory=resolve_model_dir)
    host: str = field(default_factory=lambda: os.getenv("HOST", "0.0.0.0"))
    port: int = field(default_factory=lambda: int(os.getenv("PORT", "5005")))
    engine_api_key: str = field(default_factory=lambda: os.getenv("ENGINE_API_KEY", "").strip())
    cpu_threads: int = field(default_factory=lambda: max(1, int(os.getenv("CPU_THREADS", "4"))))
    beam_size: int = field(default_factory=lambda: max(1, int(os.getenv("BEAM_SIZE", "3"))))
    denoise_enabled: bool = field(default_factory=lambda: _parse_bool(os.getenv("DENOISE_ENABLED"), True))
    default_language: str = field(default_factory=lambda: os.getenv("DEFAULT_LANGUAGE", "ta").strip() or "ta")
    max_concurrent_transcriptions: int = field(
        default_factory=lambda: max(1, int(os.getenv("MAX_CONCURRENT_TRANSCRIPTIONS", "2")))
    )
    max_upload_mb: int = field(default_factory=lambda: max(1, int(os.getenv("MAX_UPLOAD_MB", "25"))))
    allow_origins: List[str] = field(default_factory=lambda: _parse_csv(os.getenv("ALLOW_ORIGINS", "")))


settings = Settings()
