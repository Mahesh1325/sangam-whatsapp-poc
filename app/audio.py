"""Audio decoding, STFT spectral noise removal, RMS loudness normalization, and VAD chunking."""

from typing import List, Tuple
import time
import numpy as np
from faster_whisper.audio import decode_audio
from faster_whisper.vad import VadOptions, collect_chunks, get_speech_timestamps


SAMPLE_RATE = 16000


def denoise_audio_array(
    audio_array: np.ndarray,
    sr: int = SAMPLE_RATE,
    prop_decrease: float = 0.78,
) -> np.ndarray:
    """Apply sub-100Hz high-pass filter and vectorized STFT spectral gating."""
    if audio_array.size < sr // 4:
        return audio_array

    x = audio_array.astype(np.float32, copy=False)

    # 1. Attenuate low-frequency AC/fan hum and handling rumble (<60-100 Hz)
    freqs = np.fft.rfftfreq(len(x), d=1.0 / sr)
    spec_full = np.fft.rfft(x)
    hp_gain = np.clip((freqs - 60.0) / 40.0, 0.0, 1.0)
    x = np.fft.irfft(spec_full * hp_gain, n=len(x)).astype(np.float32)

    # 2. Vectorized Short-Time Fourier Transform (STFT) spectral gating
    n_fft, hop = 512, 128
    pad = (hop - (len(x) - n_fft) % hop) % hop + n_fft
    xp = np.pad(x, (n_fft // 2, pad))
    frames = np.lib.stride_tricks.sliding_window_view(xp, n_fft)[::hop]
    win = np.hanning(n_fft).astype(np.float32)
    stft = np.fft.rfft(frames * win, axis=1)
    mag = np.abs(stft)

    noise_floor = np.percentile(mag, 25, axis=0, keepdims=True)
    thresh = noise_floor * 1.45
    raw_mask = np.clip((mag - thresh) / (mag + 1e-8), 0.0, 1.0)
    sm = np.pad(raw_mask, ((1, 1), (0, 0)), mode="edge")
    smooth_mask = (sm[:-2] + sm[1:-1] + sm[2:]) / 3.0
    gain = (1.0 - prop_decrease) + prop_decrease * smooth_mask

    clean_frames = np.fft.irfft(stft * gain, n=n_fft, axis=1) * win
    out = np.zeros(len(xp), dtype=np.float32)
    wsum = np.zeros(len(xp), dtype=np.float32)
    win2 = win * win
    for i in range(len(clean_frames)):
        idx = i * hop
        out[idx : idx + n_fft] += clean_frames[i]
        wsum[idx : idx + n_fft] += win2
    out = out / np.maximum(wsum, 1e-6)
    return out[n_fft // 2 : n_fft // 2 + len(audio_array)].astype(np.float32)


def normalize_audio_rms(
    audio_array: np.ndarray,
    target_rms: float = 0.08,
    max_peak: float = 0.92,
) -> np.ndarray:
    """Gently lift quiet speech recordings without clipping peaks or amplifying silence."""
    if audio_array.size == 0:
        return audio_array
    x = audio_array.astype(np.float32, copy=False)
    rms = float(np.sqrt(np.mean(x * x)) + 1e-8)
    peak = float(np.max(np.abs(x)) + 1e-8)
    if rms < 1e-4:
        return x
    gain = min(target_rms / rms, 6.0, max_peak / peak)
    if gain < 1.0 and peak <= max_peak:
        gain = 1.0
    return (x * gain).astype(np.float32)


def preprocess_audio(file_path: str, apply_denoise: bool = True) -> Tuple[np.ndarray, float, float]:
    """Decode any FFmpeg-supported audio format into 16kHz mono float32, denoise, and normalize."""
    audio_array = decode_audio(file_path, sampling_rate=SAMPLE_RATE)
    duration_sec = round(len(audio_array) / float(SAMPLE_RATE), 2)
    denoise_ms = 0.0

    if apply_denoise and len(audio_array) >= 4000:
        t_dn = time.time()
        audio_array = denoise_audio_array(audio_array, sr=SAMPLE_RATE)
        denoise_ms = round((time.time() - t_dn) * 1000.0, 1)

    audio_array = normalize_audio_rms(audio_array)
    return audio_array, duration_sec, denoise_ms


def chunk_speech_vad(audio_array: np.ndarray) -> List[np.ndarray]:
    """Split speech on natural pauses into <=12s chunks with soft edge padding."""
    vad_opts = VadOptions(
        threshold=0.25,
        min_silence_duration_ms=400,
        max_speech_duration_s=12.0,
        speech_pad_ms=400,
    )
    speech_ts = get_speech_timestamps(audio_array, vad_opts)
    chunks, _ = collect_chunks(audio_array, speech_ts, max_duration=12.0)
    chunks = [c for c in chunks if len(c) >= 1600]

    if not chunks and len(audio_array) >= 1600:
        chunk_samples = 12 * SAMPLE_RATE
        chunks = [audio_array[i : i + chunk_samples] for i in range(0, len(audio_array), chunk_samples)]

    return chunks
