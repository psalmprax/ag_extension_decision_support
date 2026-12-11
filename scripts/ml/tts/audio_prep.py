"""
Audio handling for the voice training kit: decode, mono, trim silence, resample to 24 kHz,
level, and write 16-bit WAV. Needs numpy and scipy (both preinstalled on Colab and Kaggle);
soundfile is used to decode compressed formats when it is installed.
"""
from __future__ import annotations

import io
import math
import wave
from fractions import Fraction
from typing import Union

import numpy as np
from scipy.signal import resample_poly

AudioInput = Union[bytes, str]


def read_audio(source: AudioInput) -> tuple[np.ndarray, int]:
    """(samples, sample rate) from WAV/FLAC/MP3 bytes or a path. Samples are float32 in
    [-1, 1], shaped (frames,) or (frames, channels)."""
    try:
        import soundfile as sf
    except ImportError:
        sf = None
    if sf is not None:
        handle = io.BytesIO(source) if isinstance(source, (bytes, bytearray)) else source
        samples, rate = sf.read(handle, dtype="float32", always_2d=False)
        samples, rate = np.asarray(samples, dtype=np.float32), int(rate)
    else:
        samples, rate = _read_pcm_wav(source)
    if not np.isfinite(samples).all():
        raise ValueError("audio contains NaN or infinite samples")
    return samples, rate


def _read_pcm_wav(source: AudioInput) -> tuple[np.ndarray, int]:
    handle = io.BytesIO(source) if isinstance(source, (bytes, bytearray)) else open(source, "rb")
    with handle, wave.open(handle, "rb") as wav:
        width, channels, rate = wav.getsampwidth(), wav.getnchannels(), wav.getframerate()
        frames = wav.getnframes()
        raw = wav.readframes(frames)
    if len(raw) != frames * channels * width:  # A cut-off file: unreadable, not a shorter clip.
        raise ValueError(f"WAV data is incomplete: {len(raw)} bytes for {frames} frames of {channels} x {width} bytes")
    if width == 1:
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif width == 2:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 3:
        bytes3 = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        ints = bytes3[:, 0] | (bytes3[:, 1] << 8) | (bytes3[:, 2] << 16)
        ints = np.where(ints >= 1 << 23, ints - (1 << 24), ints)
        data = ints.astype(np.float32) / float(1 << 23)
    elif width == 4:
        data = np.frombuffer(raw, dtype="<i4").astype(np.float32) / float(1 << 31)
    else:
        raise ValueError(f"Unsupported WAV sample width: {width} bytes (install soundfile)")
    if channels > 1:
        data = data.reshape(-1, channels)
    return data, rate


def to_mono(samples: np.ndarray) -> np.ndarray:
    samples = np.asarray(samples, dtype=np.float32)
    return samples.mean(axis=1) if samples.ndim == 2 else samples


def resample(samples: np.ndarray, rate_in: int, rate_out: int) -> np.ndarray:
    if rate_in == rate_out or len(samples) == 0:
        return samples.astype(np.float32, copy=False)
    ratio = Fraction(rate_out, rate_in)
    return resample_poly(samples, ratio.numerator, ratio.denominator).astype(np.float32)


def trim_silence(samples: np.ndarray, rate: int, top_db: float = 40.0, frame_ms: float = 25.0,
                 pad_ms: float = 100.0) -> np.ndarray:
    """Cut leading and trailing frames quieter than the loudest frame minus top_db, keeping
    pad_ms either side. Long silences teach the model to pause or to stop late."""
    frame = max(1, int(rate * frame_ms / 1000))
    if len(samples) == 0:
        return samples
    # Every frame, the last one over the samples it has: speech at the very end must count.
    bounds = list(range(0, len(samples), frame))
    rms = np.array([np.sqrt(np.mean(samples[b:b + frame].astype(np.float64) ** 2)) for b in bounds])
    peak = float(rms.max())
    if peak <= 0.0:
        return samples[:0]
    loud = np.nonzero(20.0 * np.log10(np.maximum(rms, 1e-12) / peak) > -top_db)[0]
    if len(loud) == 0:
        return samples[:0]
    pad = int(rate * pad_ms / 1000)
    start = max(0, int(loud[0]) * frame - pad)
    end = min(len(samples), (int(loud[-1]) + 1) * frame + pad)
    return samples[start:end]


def level(samples: np.ndarray, target_dbfs: float = -20.0, peak_dbfs: float = -1.0) -> np.ndarray:
    """Bring speech to the same loudness (RMS) across clips without clipping."""
    rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) if len(samples) else 0.0
    if rms <= 1e-9:
        return samples
    gain = 10 ** (target_dbfs / 20) / rms
    peak = float(np.max(np.abs(samples))) * gain
    ceiling = 10 ** (peak_dbfs / 20)
    if peak > ceiling:
        gain *= ceiling / peak
    return (samples * gain).astype(np.float32)


def prepare_clip(samples: np.ndarray, rate: int, rate_out: int) -> np.ndarray:
    """Mono, trimmed, resampled and levelled: what every training clip goes through."""
    mono = to_mono(samples)
    trimmed = trim_silence(mono, rate)
    return level(resample(trimmed, rate, rate_out))


def write_wav(path: str, samples: np.ndarray, rate: int) -> None:
    pcm = np.clip(np.round(np.asarray(samples, dtype=np.float64) * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(path, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm.tobytes())


def seconds(samples: np.ndarray, rate: int) -> float:
    return len(samples) / float(rate) if rate else math.nan
