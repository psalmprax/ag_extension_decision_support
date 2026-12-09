"""run.py end to end where no GPU is needed: data preparation from local recordings, and GPU
planning. Needs numpy and scipy; never downloads anything."""
import contextlib
import csv
import io
import json
import sys
import tempfile
import unittest
import wave
from unittest import mock
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import run  # noqa: E402
import tts_kit as kit  # noqa: E402
from test_audio_prep import pcm_wav, tone  # noqa: E402

RATE = 44_100


def speech_like(seconds):
    """A tone between a second of silence either side, in stereo at 44.1 kHz."""
    body = tone(seconds, RATE)
    pad = np.zeros(RATE, np.float32)
    mono = np.concatenate([pad, body, pad])
    return np.stack([mono, mono], axis=1).reshape(-1)


def write_clips(folder: Path, rows):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "clips.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["id", "audio", "text", "speaker"])
        for clip_id, seconds, text, speaker in rows:
            name = f"{clip_id}.wav"
            if seconds is None:
                (folder / name).write_bytes(b"not audio at all")
            else:
                (folder / name).write_bytes(pcm_wav(speech_like(seconds), RATE, channels=2))
            writer.writerow([clip_id, name, text, speaker])
    return folder / "clips.csv"


def quiet(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = run.main(argv)
    return code, out.getvalue()


class PrepareLocalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        def pick(prefix, counts):
            """Ids whose hash puts them in each role, so every role has clips of this speaker."""
            pool = kit.split_own_recordings([f"{prefix}{i:03d}" for i in range(1000)])
            return [i for role, n in counts.items() for i in sorted(k for k, r in pool.items() if r == role)[:n]]

        ids = pick("a", {"train": 30, "validation": 3, "test": 4}) + pick("b", {"train": 15, "validation": 2, "test": 3})
        cls.roles = kit.split_own_recordings(ids)
        train_a = [i for i in ids if i.startswith("a") and cls.roles[i] == "train"]
        cls.test_a = [i for i in ids if i.startswith("a") and cls.roles[i] == "test"]
        assert train_a and cls.test_a, "fixture needs speaker a in train and test"
        rows = []
        for clip_id in ids:
            text = f"Sentence number {clip_id} is read aloud"  # 33 characters in 2 s
            rows.append((clip_id, 2.0, text, "A" if clip_id.startswith("a") else "B"))
        cls.repeated = cls.test_a[0]
        rows = [(i, s, f"Sentence number {train_a[0]} is read aloud" if i == cls.repeated else t, sp)
                for i, s, t, sp in rows]
        rows.append(("short", 0.3, "A sentence far too long for its clip", "A"))
        rows.append(("broken", None, "Unreadable file", "A"))
        cls.roles.update(kit.split_own_recordings(["short", "broken"]))
        main_csv = write_clips(root / "recordings", rows)
        extra_csv = write_clips(root / "officer", [(f"o{i}", 2.0, f"Ekirime kino kyetaaga amazzi {'abc'[i]}", "officer")
                                                   for i in range(3)])
        cls.work = root / "work"
        cls.code, cls.output = quiet(["prepare", "--language", "lug", "--source", f"local:{main_csv}",
                                      "--extra", f"local:{extra_csv}", "--work-dir", str(cls.work),
                                      "--save-dir", str(root / "save")])
        cls.data = cls.work / "data" / "lug"
        cls.report = json.loads((cls.data / "data_report.json").read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def rows(self, role):
        return run.read_jsonl(self.data / f"{role}_raw.jsonl")

    def test_succeeds_and_reports(self):
        self.assertEqual(self.code, 0, self.output)
        self.assertEqual(self.report["speaker"], "A")
        self.assertEqual(self.report["licence"], kit.CC_BY_SA)
        self.assertEqual(self.report["own_recordings"], 3)
        self.assertEqual(self.report["source_sample_rates"], {"44100": 61})  # 57 + short + 3 extra; broken unread
        self.assertEqual(self.report["skipped"].get("too short"), 1)
        self.assertEqual(sum(v for k, v in self.report["skipped"].items() if k.startswith("unreadable")), 1)
        self.assertEqual(self.report["sentences_with_digits"]["train"], 30)  # speaker A's, not the officer's

    def test_keeps_one_speaker_plus_our_recordings(self):
        train_ids = {row["id"] for row in self.rows("train")}
        expected = {f"own_{i}" for i, r in self.roles.items() if i.startswith("a") and r == "train"}
        self.assertEqual(train_ids, expected | {f"extra_own_o{i}" for i in range(3)})
        self.assertEqual(self.report["clips"]["train"], len(expected) + 3)
        self.assertEqual(list((self.data / "wavs" / "train").glob("own_b*")), [])

    def test_test_sentences_heard_in_training_are_dropped(self):
        test_ids = {row["id"] for row in self.rows("test")}
        self.assertNotIn(f"own_{self.repeated}", test_ids)
        self.assertEqual(test_ids, {f"own_{i}" for i in self.test_a if i != self.repeated})
        self.assertEqual(self.report["dropped_as_seen_in_training"]["test"], 1)

    def test_lines_are_what_the_upstream_recipe_reads(self):
        ref = str(self.data / "ref.wav")
        for row in self.rows("train"):
            self.assertEqual(set(row), {"audio", "text", "ref_audio", "language", "id"})
            self.assertEqual((row["ref_audio"], row["language"]), (ref, "Auto"))
            self.assertTrue(Path(row["audio"]).exists())

    def test_audio_is_trimmed_24khz_mono_16bit(self):
        for path in [Path(r["audio"]) for r in self.rows("train")[:5]] + [self.data / "ref.wav"]:
            with wave.open(str(path), "rb") as handle:
                self.assertEqual((handle.getnchannels(), handle.getsampwidth(), handle.getframerate()),
                                 (1, 2, kit.SAMPLE_RATE))
                self.assertAlmostEqual(handle.getnframes() / kit.SAMPLE_RATE, 2.2, delta=0.06)

class SmokePrepareTest(unittest.TestCase):
    def test_running_again_starts_clean(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            csv_path = write_clips(root / "rec", [(f"c{i}", 2.0, f"Sentence number {i} read here", "A")
                                                  for i in range(30)])
            argv = ["prepare", "--language", "lug", "--source", f"local:{csv_path}",
                    "--work-dir", str(root / "work"), "--save-dir", str(root / "save")]
            self.assertEqual(quiet(argv)[0], 0)
            stray = root / "work" / "data" / "lug" / "wavs" / "train" / "stray.wav"
            stray.write_bytes(b"x")
            self.assertEqual(quiet(argv)[0], 0)
            self.assertFalse(stray.exists())

    def test_smoke_caps_training_clips(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rows = [(f"c{i:03d}", 2.0, f"Sentence number {i:03d} read here", "A") for i in range(80)]
            csv_path = write_clips(root / "rec", rows)
            code, output = quiet(["prepare", "--language", "swa", "--smoke", "--source", f"local:{csv_path}",
                                  "--work-dir", str(root / "work"), "--save-dir", str(root / "save")])
            self.assertEqual(code, 0, output)
            report = json.loads((root / "work" / "data" / "swa-smoke" / "data_report.json").read_text())
            self.assertEqual(report["clips"]["train"], run.SMOKE_CLIPS["train"])
            self.assertTrue(report["smoke"])

    def test_unknown_speaker_stops_with_the_speakers_there_are(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            csv_path = write_clips(root / "rec", [(f"c{i}", 2.0, f"Sentence number {i} read here", "A")
                                                  for i in range(20)])
            with self.assertRaises(SystemExit) as stop:
                quiet(["prepare", "--language", "lug", "--source", f"local:{csv_path}", "--speaker", "Z",
                       "--work-dir", str(root / "work"), "--save-dir", str(root / "save")])
            self.assertIn("speakers: ['A']", str(stop.exception))

    def test_no_usable_clips_stops_with_a_reason(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            csv_path = write_clips(root / "rec", [("x", 0.2, "Too short to use at all", "A")])
            with self.assertRaises(SystemExit) as stop:
                quiet(["prepare", "--language", "lug", "--source", f"local:{csv_path}",
                       "--work-dir", str(root / "work"), "--save-dir", str(root / "save")])
            self.assertIn("No usable training clips", str(stop.exception))


class TrainOrchestrationTest(unittest.TestCase):
    """What train does around the GPU work: resuming, starting over, and stopping when done.
    The GPU steps are replaced by stand-ins that record how they were called."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        csv_path = write_clips(root / "rec", [(f"c{i:03d}", 2.0, f"Sentence number {i:03d} read here", "A")
                                              for i in range(60)])
        self.dirs = ["--work-dir", str(root / "work"), "--save-dir", str(root / "save")]
        self.assertEqual(quiet(["prepare", "--language", "lug", "--source", f"local:{csv_path}", *self.dirs])[0], 0)
        self.run_dir = root / "save" / "runs" / "lug-0.6b"
        self.trained, self.encoded = [], []

        def fake_encode(raw, out, ref):
            self.encoded.append((raw.name, out.name, ref))
            out.write_text("")

        def fake_train(args, lang, plan, state, run_dir, base_dir, checkout, has_validation):
            self.trained.append((state.epochs_done, plan.optimizer, has_validation))
            state.epochs_done = args.epochs
            (run_dir / "training_state.json").write_text(state.to_json())

        patches = [mock.patch.object(run, "ensure_qwen_checkout", return_value=root / "qwen"),
                   mock.patch.object(run, "base_snapshot", return_value=root / "base"),
                   mock.patch.object(run, "encode_codes", side_effect=fake_encode),
                   mock.patch.object(run, "train_model", side_effect=fake_train)]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        self.addCleanup(self.tmp.cleanup)

    def train(self, *extra):
        return quiet(["train", "--language", "lug", "--gpu", "Tesla T4,7.5,15", "--epochs", "3", *self.dirs, *extra])

    def test_first_run_starts_from_the_base_model(self):
        code, output = self.train()
        self.assertEqual(code, 0, output)
        self.assertEqual(self.trained, [(0, "adamw8bit", True)])
        self.assertEqual([e[:2] for e in self.encoded], [("train_raw.jsonl", "train.jsonl"),
                                                        ("validation_raw.jsonl", "validation.jsonl")])
        self.assertEqual(self.encoded[0][2], self.run_dir / "ref.wav")
        self.assertTrue((self.run_dir / "ref.wav").exists())

    def test_a_finished_run_is_not_trained_again(self):
        self.train()
        code, output = self.train()
        self.assertEqual(code, 0)
        self.assertIn("nothing to do", output)
        self.assertEqual(len(self.trained), 1)

    def test_more_epochs_resume_where_training_stopped(self):
        self.train()
        self.assertEqual(self.train("--epochs", "5")[0], 0)
        self.assertEqual([t[0] for t in self.trained], [0, 3])

    def test_different_settings_need_fresh(self):
        self.train()
        checkpoint = self.run_dir / "checkpoints" / "epoch-2"
        checkpoint.mkdir(parents=True)
        (checkpoint / "model.safetensors").write_bytes(b"weights")
        with self.assertRaises(SystemExit) as stop:
            self.train("--lr", "1e-5", "--epochs", "6")
        self.assertIn("different settings", str(stop.exception))
        self.assertEqual(self.train("--lr", "1e-5", "--epochs", "6", "--fresh")[0], 0)
        self.assertEqual([t[0] for t in self.trained], [0, 0])
        self.assertFalse(checkpoint.exists())


class PlanOnlyTest(unittest.TestCase):
    def test_plan_only_needs_no_gpu_or_torch(self):
        code, output = quiet(["train", "--language", "lug", "--plan-only", "--gpu", "Tesla T4,7.5,15"])
        self.assertEqual(code, 0)
        plan = json.loads(output)["plan"]
        self.assertEqual((plan["precision"], plan["optimizer"]), ("fp16", "adamw8bit"))
        code, output = quiet(["train", "--language", "lug", "--base", "1.7b", "--plan-only", "--gpu", "Tesla T4,7.5,15"])
        self.assertEqual(code, 2)
        self.assertFalse(json.loads(output)["plan"]["ok"])
        self.assertNotIn("torch", sys.modules)

    def test_train_without_prepared_data_says_what_to_do(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as stop:
                quiet(["train", "--language", "lug", "--gpu", "Tesla T4,7.5,15",
                       "--work-dir", f"{tmp}/w", "--save-dir", f"{tmp}/s"])
            self.assertIn("run the prepare step first", str(stop.exception))

    def test_smoke_train_is_one_short_epoch(self):
        args = run.apply_smoke(run.parser().parse_args(["train", "--language", "lug", "--smoke", "--epochs", "10"]))
        self.assertEqual((args.epochs, args.max_steps), (1, 4))
        full = run.apply_smoke(run.parser().parse_args(["train", "--language", "lug", "--epochs", "10"]))
        self.assertEqual((full.epochs, full.max_steps), (10, 0))
        prepare = run.apply_smoke(run.parser().parse_args(["prepare", "--language", "lug", "--smoke"]))
        self.assertFalse(hasattr(prepare, "max_steps"))


if __name__ == "__main__":
    unittest.main()
