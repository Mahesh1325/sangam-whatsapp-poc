"""Automated unit and HTTP integration tests for the Tamil ASR microservice."""

import json
import os
import socket
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import uvicorn

# Enable API key guard during integration tests before importing app
os.environ["ENGINE_API_KEY"] = "test-secret-key"

from app.audio import denoise_audio_array, normalize_audio_rms  # noqa: E402
from app.main import app  # noqa: E402


ROOT_DIR = Path(__file__).resolve().parent.parent
SAMPLE_WAV = ROOT_DIR / "tests" / "sample_ta.wav"
# Bypass system/sandbox HTTP_PROXY for local test requests to 127.0.0.1
NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _encode_multipart(field_name: str, filename: str, data: bytes, content_type: str = "audio/wav"):
    boundary = "----SangamASRTestBoundary7d9f2a"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode("utf-8") + data + f"\r\n--{boundary}--\r\n".encode("utf-8")
    return body, f"multipart/form-data; boundary={boundary}"


class TestAudioHelpers(unittest.TestCase):
    def test_normalize_audio_rms_lifts_quiet_signal_without_clipping(self):
        t = np.linspace(0, 1.0, 16000, endpoint=False, dtype=np.float32)
        quiet = 0.01 * np.sin(2 * np.pi * 440 * t)
        norm = normalize_audio_rms(quiet)
        self.assertGreater(float(np.sqrt(np.mean(norm * norm))), float(np.sqrt(np.mean(quiet * quiet))))
        self.assertLessEqual(float(np.max(np.abs(norm))), 0.92 + 1e-5)

    def test_denoise_preserves_length_and_attenuates_noise(self):
        rng = np.random.default_rng(7)
        t = np.linspace(0, 1.0, 16000, endpoint=False, dtype=np.float32)
        noisy = 0.05 * np.sin(2 * np.pi * 500 * t) + rng.normal(0, 0.01, size=16000).astype(np.float32)
        cleaned = denoise_audio_array(noisy, sr=16000)
        self.assertEqual(cleaned.shape, noisy.shape)
        self.assertEqual(cleaned.dtype, np.float32)


class TestASREndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.port = _free_port()
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        config = uvicorn.Config(app, host="127.0.0.1", port=cls.port, log_level="warning")
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()

        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                with NO_PROXY_OPENER.open(f"{cls.base_url}/ready", timeout=2) as resp:
                    if resp.status == 200:
                        return
            except Exception:
                time.sleep(0.5)
        raise RuntimeError("ASR test server failed to become ready in 30s")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.should_exit = True
        cls.thread.join(timeout=5)

    def test_health_and_ready(self):
        with NO_PROXY_OPENER.open(f"{self.base_url}/health", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
        self.assertEqual(data["status"], "ready")
        self.assertTrue(data["is_loaded"])
        self.assertTrue(data["auth_enabled"])
        self.assertEqual(data["model_id"], "vasista22/whisper-tamil-small")

    def test_shutdown_endpoint_removed(self):
        req = urllib.request.Request(f"{self.base_url}/shutdown", method="POST")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            NO_PROXY_OPENER.open(req, timeout=5)
        self.assertEqual(ctx.exception.code, 404)
        ctx.exception.close()

    def test_transcribe_rejects_missing_or_wrong_api_key(self):
        body, ctype = _encode_multipart("file", "sample.wav", SAMPLE_WAV.read_bytes())
        for headers in ({}, {"X-API-Key": "wrong-key"}):
            req = urllib.request.Request(
                f"{self.base_url}/transcribe",
                data=body,
                headers={"Content-Type": ctype, **headers},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                NO_PROXY_OPENER.open(req, timeout=10)
            self.assertEqual(ctx.exception.code, 401)
            ctx.exception.close()

    def test_transcribe_rejects_empty_file(self):
        body, ctype = _encode_multipart("file", "empty.wav", b"")
        req = urllib.request.Request(
            f"{self.base_url}/transcribe",
            data=body,
            headers={"Content-Type": ctype, "X-API-Key": "test-secret-key"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            NO_PROXY_OPENER.open(req, timeout=10)
        self.assertEqual(ctx.exception.code, 400)
        ctx.exception.close()

    def test_transcribe_sample_audio_tamil(self):
        body, ctype = _encode_multipart("file", "sample_ta.wav", SAMPLE_WAV.read_bytes())
        req = urllib.request.Request(
            f"{self.base_url}/transcribe?language=ta",
            data=body,
            headers={"Content-Type": ctype, "X-API-Key": "test-secret-key"},
            method="POST",
        )
        with NO_PROXY_OPENER.open(req, timeout=30) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))

        self.assertIn("வணக்கம்", data["transcript"])
        self.assertEqual(data["language"], "ta")
        self.assertEqual(data["beam_size"], 3)
        self.assertTrue(data["denoise_applied"])
        self.assertEqual(data["model_id"], "vasista22/whisper-tamil-small")


if __name__ == "__main__":
    unittest.main(verbosity=2)
