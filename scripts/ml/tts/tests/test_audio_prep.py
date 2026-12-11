"""Audio handling (audio_prep.py). Needs numpy and scipy."""
import io
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import audio_prep  # noqa: E402


def tone(seconds, rate, freq=220.0, amplitude=0.5):
    t = np.arange(int(seconds * rate)) / rate
    return (amplitude * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def pcm_wav(samples, rate, width=2, channels=1):
    """WAV bytes written with the standard library, independently of audio_prep.write_wav."""
    data = np.asarray(samples, dtype=np.float64)
    if width == 1:
        raw = np.clip(np.round(data * 127 + 128), 0, 255).astype(np.uint8).tobytes()
    elif width == 2:
        raw = np.clip(np.round(data * 32767), -32768, 32767).astype("<i2").tobytes()
    elif width == 3:
        ints = np.clip(np.round(data * (2 ** 23 - 1)), -(2 ** 23), 2 ** 23 - 1).astype(np.int64)
        ints = np.where(ints < 0, ints + 2 ** 24, ints).astype(np.uint32)
        raw = np.stack([(ints >> s) & 0xFF for s in (0, 8, 16)], axis=-1).astype(np.uint8).tobytes()
    else:
        raw = np.clip(np.round(data * (2 ** 31 - 1)), -(2 ** 31), 2 ** 31 - 1).astype("<i4").tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(width)
        handle.setframerate(rate)
        handle.writeframes(raw)
    return buffer.getvalue()


class ReadTest(unittest.TestCase):
    def test_reads_every_pcm_width(self):
        samples = np.array([0.0, 0.5, -0.5, 0.25, -1.0], dtype=np.float32)
        for width, tolerance in ((1, 1 / 64), (2, 1e-4), (3, 1e-6), (4, 1e-8)):
            data, rate = audio_prep._read_pcm_wav(pcm_wav(samples, 16_000, width))
            self.assertEqual(rate, 16_000)
            np.testing.assert_allclose(data, samples, atol=tolerance, err_msg=f"{width}-byte samples")

    def test_eight_bit_samples_keep_both_ends(self):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as handle:  # raw unsigned bytes, not through pcm_wav
            handle.setnchannels(1)
            handle.setsampwidth(1)
            handle.setframerate(8000)
            handle.writeframes(bytes([0, 128, 255]))
        data, _ = audio_prep._read_pcm_wav(buffer.getvalue())
        np.testing.assert_array_equal(data, np.array([-1.0, 0.0, 127 / 128], dtype=np.float32))

    def test_a_cut_off_wav_is_unreadable(self):
        whole = pcm_wav(np.zeros(100, dtype=np.float32), 8000, 2)
        with self.assertRaisesRegex(ValueError, "incomplete"):
            audio_prep._read_pcm_wav(whole[:-20])  # the header still promises 100 frames

    def test_reads_stereo_as_frames_by_channels(self):
        interleaved = np.array([0.5, -0.5, 0.25, -0.25], dtype=np.float32)
        data, _ = audio_prep._read_pcm_wav(pcm_wav(interleaved, 8000, 2, channels=2))
        self.assertEqual(data.shape, (2, 2))
        np.testing.assert_allclose(audio_prep.to_mono(data), [0.0, 0.0], atol=1e-4)

    def test_reads_from_a_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.wav"
            path.write_bytes(pcm_wav(tone(0.1, 8000), 8000))
            data, rate = audio_prep._read_pcm_wav(str(path))
            self.assertEqual((len(data), rate), (800, 8000))


class ProcessTest(unittest.TestCase):
    def test_resample_changes_length_and_keeps_pitch(self):
        out = audio_prep.resample(tone(1.0, 44_100, freq=440.0), 44_100, 24_000)
        self.assertEqual(len(out), 24_000)
        spectrum = np.abs(np.fft.rfft(out))
        self.assertAlmostEqual(np.argmax(spectrum) * 24_000 / len(out), 440.0, delta=2.0)
        self.assertEqual(len(audio_prep.resample(np.zeros(0, np.float32), 44_100, 24_000)), 0)

    def test_trim_keeps_speech_and_a_little_padding(self):
        rate = 24_000
        clip = np.concatenate([np.zeros(rate), tone(1.0, rate), np.zeros(2 * rate)]).astype(np.float32)
        trimmed = audio_prep.trim_silence(clip, rate)
        self.assertAlmostEqual(len(trimmed) / rate, 1.2, delta=0.06)  # 1 s of tone, 100 ms each side
        self.assertEqual(len(audio_prep.trim_silence(np.zeros(rate, np.float32), rate)), 0)

    def test_trim_hears_speech_in_the_last_partial_frame(self):
        rate = 24_000  # 25 ms frames are 600 samples
        clip = np.concatenate([np.zeros(600), tone(300 / rate, rate)]).astype(np.float32)
        trimmed = audio_prep.trim_silence(clip, rate)
        self.assertGreaterEqual(len(trimmed), 300)
        self.assertLessEqual(len(trimmed), len(clip))
        np.testing.assert_array_equal(trimmed[-300:], clip[-300:])

    def test_non_finite_audio_is_rejected_when_read(self):
        class FakeSoundfile:
            @staticmethod
            def read(handle, dtype, always_2d):
                return np.array([0.1, np.nan, 0.2], np.float32), 16_000
        with mock.patch.dict(sys.modules, {"soundfile": FakeSoundfile}):
            with self.assertRaises(ValueError):
                audio_prep.read_audio(b"float wav with a NaN")
            FakeSoundfile.read = staticmethod(lambda handle, dtype, always_2d: (np.array([0.1, 0.2], np.float32), 8000))
            samples, rate = audio_prep.read_audio(b"fine")
        self.assertEqual((len(samples), rate), (2, 8000))

    def test_trim_keeps_quiet_speech_within_top_db(self):
        rate = 16_000
        clip = np.concatenate([tone(0.5, rate, amplitude=0.5), tone(0.5, rate, amplitude=0.01)])
        self.assertEqual(len(audio_prep.trim_silence(clip, rate, top_db=40)), len(clip))
        self.assertLess(len(audio_prep.trim_silence(clip, rate, top_db=30)), len(clip))

    def test_level_reaches_target_without_clipping(self):
        levelled = audio_prep.level(tone(1.0, 16_000, amplitude=0.01))
        rms_db = 20 * np.log10(np.sqrt(np.mean(levelled.astype(np.float64) ** 2)))
        self.assertAlmostEqual(rms_db, -20.0, delta=0.1)
        spiky = np.zeros(16_000, np.float32)
        spiky[100] = 1.0
        spiky[200:300] = 0.001
        self.assertLessEqual(np.max(np.abs(audio_prep.level(spiky))), 10 ** (-1 / 20) + 1e-6)
        silent = np.zeros(10, np.float32)
        np.testing.assert_array_equal(audio_prep.level(silent), silent)

    def test_prepare_clip(self):
        rate = 44_100
        stereo = np.stack([tone(1.0, rate), tone(1.0, rate)], axis=1)
        padded = np.concatenate([np.zeros((rate, 2), np.float32), stereo, np.zeros((rate, 2), np.float32)])
        out = audio_prep.prepare_clip(padded, rate, 24_000)
        self.assertEqual(out.ndim, 1)
        self.assertAlmostEqual(audio_prep.seconds(out, 24_000), 1.2, delta=0.06)

    def test_write_wav_is_16_bit_mono(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "out.wav")
            audio_prep.write_wav(path, np.array([0.0, 1.5, -1.5, 0.5], np.float32), 24_000)
            with wave.open(path, "rb") as handle:
                self.assertEqual((handle.getnchannels(), handle.getsampwidth(), handle.getframerate()), (1, 2, 24_000))
                values = np.frombuffer(handle.readframes(4), dtype="<i2")
            np.testing.assert_array_equal(values, [0, 32767, -32768, 16384])


if __name__ == "__main__":
    unittest.main()
