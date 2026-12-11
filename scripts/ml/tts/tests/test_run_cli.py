"""run.py end to end where no GPU is needed: data preparation from local recordings, and GPU
planning. Needs numpy and scipy; never downloads anything."""
import contextlib
import csv
import io
import json
import sys
import tempfile
import types
import unittest
import wave
from pathlib import Path
from unittest import mock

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
        self.assertEqual(self.report["licence"], kit.NOT_STATED)  # our own recordings, no licence given
        self.assertEqual([s["name"] for s in self.report["sources"]],
                         [f"own recordings ({Path(self.tmp.name) / 'recordings' / 'clips.csv'})",
                          f"own recordings ({Path(self.tmp.name) / 'officer' / 'clips.csv'})"])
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
            self.assertEqual(set(row), {"audio", "text", "ref_audio", "language", "id", "audio_sha"})
            self.assertEqual((row["ref_audio"], row["language"]), (ref, "Auto"))
            self.assertTrue(Path(row["audio"]).exists())

    def test_audio_is_trimmed_24khz_mono_16bit(self):
        for path in [Path(r["audio"]) for r in self.rows("train")[:5]] + [self.data / "ref.wav"]:
            with wave.open(str(path), "rb") as handle:
                self.assertEqual((handle.getnchannels(), handle.getsampwidth(), handle.getframerate()),
                                 (1, 2, kit.SAMPLE_RATE))
                self.assertAlmostEqual(handle.getnframes() / kit.SAMPLE_RATE, 2.2, delta=0.06)

class VoiceChoiceTest(unittest.TestCase):
    """Which clips train, validate and give the reference voice."""

    @staticmethod
    def ids(prefix, counts):
        pool = kit.split_own_recordings([f"{prefix}{i:03d}" for i in range(2000)])
        return [i for role, n in counts.items() for i in sorted(k for k, r in pool.items() if r == role)[:n]]

    def prepare(self, root, rows, *extra_args, extra_rows=None):
        argv = ["prepare", "--language", "lug", "--source", f"local:{write_clips(root / 'rec', rows)}",
                "--work-dir", str(root / "work"), "--save-dir", str(root / "save"), *extra_args]
        if extra_rows:
            argv += ["--extra", f"local:{write_clips(root / 'officer', extra_rows)}"]
        code, output = quiet(argv)
        self.assertEqual(code, 0, output)
        data = root / "work" / "data" / "lug"
        return data, json.loads((data / "data_report.json").read_text())

    def test_reference_comes_from_the_dataset_voice_not_our_recordings(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in self.ids("a", {"train": 25, "test": 2})]
            extra = [(f"o{i}", 6.0, "Ekirime kino kyetaaga amazzi mangi nnyo buli lunaku", "officer") for i in range(3)]
            _, report = self.prepare(Path(tmp), rows, extra_rows=extra)
            self.assertTrue(report["reference_clip"].startswith("own_a"), report["reference_clip"])

    def test_validation_is_held_out_from_the_chosen_voice(self):
        with tempfile.TemporaryDirectory() as tmp:
            a_ids = self.ids("a", {"train": 40, "test": 2})
            b_ids = self.ids("b", {"train": 10, "validation": 3})
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in a_ids]
            rows += [(i, 2.0, f"Sentence number {i} read", "B") for i in b_ids]
            data, report = self.prepare(Path(tmp), rows)
            validation = {r["id"] for r in run.read_jsonl(data / "validation_raw.jsonl")}
            train = {r["id"] for r in run.read_jsonl(data / "train_raw.jsonl")}
            self.assertTrue(validation)
            self.assertTrue(all(v.startswith("own_a") for v in validation), validation)
            self.assertFalse(validation & train)
            self.assertTrue(any("held out" in note for note in report["notes"]))
            for role in ("train", "validation", "test"):
                for row in run.read_jsonl(data / f"{role}_raw.jsonl"):
                    self.assertTrue(Path(row["audio"]).exists(), row["id"])

    def test_test_sentences_are_held_out_from_the_chosen_voice(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Speaker A's training clips include two whose id hashes into the test slice.
            pool = [i for i in self.ids("a", {"train": 400})]
            held_slice = kit.split_own_recordings([f"own_{i}" for i in pool])
            chosen = [i for i in pool if held_slice[f"own_{i}"] == "test"][:2]
            chosen += [i for i in pool if held_slice[f"own_{i}"] == "train"][:38]
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in chosen + self.ids("a", {"validation": 3})]
            rows += [(i, 2.0, f"Sentence number {i} read", "B") for i in self.ids("b", {"train": 5, "test": 3})]
            data, report = self.prepare(Path(tmp), rows)
            test = {r["id"] for r in run.read_jsonl(data / "test_raw.jsonl")}
            validation = {r["id"] for r in run.read_jsonl(data / "validation_raw.jsonl")}
            self.assertEqual(test, {f"own_{i}" for i in chosen[:2]})  # the test slice, not another slice
            self.assertFalse(test & validation)
            self.assertTrue(any("No test clips of this voice" in note for note in report["notes"]))

    def test_the_dataset_version_of_the_earlier_run_is_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            dirs = kit.Dirs(f"{tmp}/work", f"{tmp}/save", True, "")
            self.assertEqual(run.pinned_revision(dirs, "lug", False, False), "")
            kept = Path(tmp) / "save" / "data" / "lug"
            kept.mkdir(parents=True)
            (kept / "data_report.json").write_text(json.dumps({"source_revision": "abc123def"}))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(run.pinned_revision(dirs, "lug", False, False), "abc123def")
            self.assertEqual(run.pinned_revision(dirs, "lug", False, True), "")
            self.assertEqual(run.pinned_revision(dirs, "lug", True, False), "")

    def test_a_kaggle_version_reuses_the_dataset_version_of_an_earlier_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            dirs = kit.Dirs(f"{tmp}/work", f"{tmp}/save", True, "")
            earlier = Path(tmp) / "input" / "data_report.json"
            earlier.parent.mkdir()
            earlier.write_text(json.dumps({"source_revision": "fedcba987"}))
            with mock.patch.dict("os.environ", {"KAGGLE_KERNEL_RUN_TYPE": "Batch"}), \
                    mock.patch.object(run.kit, "kaggle_earlier_outputs", return_value=[str(earlier)]), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(run.pinned_revision(dirs, "lug", False, False), "fedcba987")

    def test_prepare_keeps_its_report_in_the_save_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in self.ids("a", {"train": 20, "test": 2})]
            self.prepare(Path(tmp), rows)
            self.assertTrue((Path(tmp) / "save" / "data" / "lug" / "data_report.json").exists())

    def test_new_audio_under_the_same_name_changes_the_prepared_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in self.ids("a", {"train": 20, "test": 2})]
            data, _ = self.prepare(root, rows)
            before = run.file_hash(data / "train_raw.jsonl")
            first = rows[0][0]
            (root / "rec" / f"{first}.wav").write_bytes(pcm_wav(speech_like(2.5), RATE, channels=2))
            argv = ["prepare", "--language", "lug", "--source", f"local:{root / 'rec' / 'clips.csv'}",
                    "--work-dir", str(root / "work"), "--save-dir", str(root / "save")]
            self.assertEqual(quiet(argv)[0], 0)
            self.assertNotEqual(run.file_hash(data / "train_raw.jsonl"), before)

    def test_our_licence_and_credit_reach_the_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in self.ids("a", {"train": 20, "test": 2})]
            _, report = self.prepare(Path(tmp), rows, "--own-licence", "CC-BY-4.0", "--own-attribution", "Officer A")
            self.assertEqual(report["licence"], "CC-BY-4.0")
            self.assertEqual(report["sources"][0]["attribution"], "Officer A")

    def test_an_id_given_twice_gets_two_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ids = self.ids("a", {"train": 21})
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in ids]
            csv_path = write_clips(root / "rec", rows)
            with csv_path.open("a", encoding="utf-8") as handle:  # the first clip listed again, other text
                handle.write(f"{ids[0]},{ids[0]}.wav,Another sentence for the same id,A\n")
            argv = ["prepare", "--language", "lug", "--source", f"local:{csv_path}",
                    "--work-dir", str(root / "work"), "--save-dir", str(root / "save")]
            self.assertEqual(quiet(argv)[0], 0)
            data = root / "work" / "data" / "lug"
            audio = [r["audio"] for role in ("train", "validation", "test")
                     for r in run.read_jsonl(data / f"{role}_raw.jsonl") if r["id"] == f"own_{ids[0]}"]
            self.assertEqual(len(audio), 2)
            self.assertEqual(len(set(audio)), 2)

    def test_a_named_speaker_is_the_only_voice_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows = [(i, 2.0, f"Sentence number {i} read", "A") for i in self.ids("a", {"train": 20})]
            rows += [(i, 2.0, f"Sentence number {i} read", "B") for i in self.ids("b", {"train": 8})]
            data, report = self.prepare(Path(tmp), rows, "--speaker", "B")
            self.assertEqual(report["speaker"], "B")
            self.assertEqual(report["skipped"]["another speaker"], 20)
            self.assertEqual(sum(report["clips"].values()), 8)  # some may be held out for validation and test
            for role in ("train", "validation", "test"):
                self.assertTrue(all(r["id"].startswith("own_b") for r in run.read_jsonl(data / f"{role}_raw.jsonl")))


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
        self.local = root / "work" / "runs" / "lug-0.6b"
        self.saved = root / "save" / "runs" / "lug-0.6b"
        self.trained, self.encoded = [], []
        self.stop_early = False

        def fake_encode(raw, out, ref):
            self.encoded.append((raw.name, out.name, ref))
            out.write_text("")

        def fake_train(args, lang, plan, state, local, saved, base_dir, checkout, has_validation, budget_s):
            self.trained.append((state.epochs_done, plan.optimizer, has_validation, budget_s))
            self.max_steps = args.max_steps
            self.grad_accum = plan.grad_accum
            state.updates = (state.updates or 0) + 4 * (args.epochs - state.epochs_done)  # steps that learnt
            state.epochs_done = args.epochs
            state.early_stopped = self.stop_early
            (local / "training_state.json").write_text(state.to_json())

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
        self.assertEqual(self.trained, [(0, "adamw8bit", True, None)])
        self.assertEqual([e[:2] for e in self.encoded], [("train_raw.jsonl", "train.jsonl"),
                                                        ("validation_raw.jsonl", "validation.jsonl")])
        self.assertEqual(self.encoded[0][2], self.local / "ref.wav")
        self.assertTrue((self.local / "ref.wav").exists())

    def test_kaggle_gets_a_time_budget(self):
        with mock.patch.dict("os.environ", {"KAGGLE_KERNEL_RUN_TYPE": "Batch"}):
            self.assertEqual(self.train()[0], 0)
        self.assertEqual(self.trained[0][3], 540 * 60)
        self.assertEqual(self.train("--epochs", "4", "--time-budget-minutes", "30")[0], 0)
        self.assertEqual(self.trained[1][3], 30 * 60)

    def test_a_smoke_epoch_has_room_for_the_scaler_warm_up(self):
        for gpu in ("Tesla T4,7.5,15", "NVIDIA L4,8.9,22.5", "NVIDIA A100-SXM4-40GB,8.0,40"):
            plan = kit.plan_training([kit.parse_gpu(gpu)], "0.6b")  # default effective batch
            batches = min(-(-run.SMOKE_CLIPS["train"] // plan.batch_size), plan.grad_accum * kit.SMOKE_OPTIMIZER_STEPS)
            self.assertGreaterEqual(batches // plan.grad_accum, kit.SMOKE_OPTIMIZER_STEPS, gpu)
        # Two smoke epochs leave room for the longest warm-up the kit accepts (7 skips).
        self.assertGreaterEqual(2 * kit.SMOKE_OPTIMIZER_STEPS, kit.SCALER_WARMUP_STEPS)

    def test_smoke_training_reaches_an_optimizer_step(self):
        root = Path(self.tmp.name)
        csv_path = write_clips(root / "smoke", [(f"s{i:03d}", 2.0, f"Sentence number {i:03d} read here", "A")
                                                for i in range(40)])
        self.assertEqual(quiet(["prepare", "--language", "lug", "--smoke", "--source", f"local:{csv_path}",
                                *self.dirs])[0], 0)
        self.assertEqual(quiet(["train", "--language", "lug", "--smoke", "--gpu", "Tesla T4,7.5,15", *self.dirs])[0], 0)
        self.assertEqual(self.max_steps, 32)  # T4: batch 1, 8 batches per optimizer step, 4 steps

    def test_a_smoke_run_keeping_few_clips_of_its_voice_still_makes_its_steps(self):
        # Prepare caps the smoke clips before it picks the voice, so two voices halve them.
        root = Path(self.tmp.name)
        csv_path = write_clips(root / "voices", [(f"v{i:03d}", 2.0, f"Sentence number {i:03d} read here",
                                                  "A" if i % 2 else "B") for i in range(60)])
        self.assertEqual(quiet(["prepare", "--language", "lug", "--smoke", "--source", f"local:{csv_path}",
                                *self.dirs])[0], 0)
        kept = len(run.read_jsonl(root / "work" / "data" / "lug-smoke" / "train_raw.jsonl"))
        self.assertLess(kept, run.SMOKE_CLIPS["train"])
        self.assertEqual(quiet(["train", "--language", "lug", "--smoke", "--gpu", "Tesla T4,7.5,15", *self.dirs])[0], 0)
        self.assertEqual(self.max_steps, self.grad_accum * kit.SMOKE_OPTIMIZER_STEPS)
        self.assertGreaterEqual(kept // self.grad_accum, kit.SMOKE_OPTIMIZER_STEPS)

    def test_fresh_neither_restores_nor_keeps_the_saved_run(self):
        self.train()
        self.saved.mkdir(parents=True, exist_ok=True)
        (self.saved / "training_state.json").write_text((self.local / "training_state.json").read_text())
        import shutil
        shutil.rmtree(self.local)
        with mock.patch.object(run, "restore") as restore:
            self.assertEqual(self.train("--fresh")[0], 0)
        restore.assert_not_called()
        self.assertFalse((self.saved / "training_state.json").exists())
        self.assertEqual([t[0] for t in self.trained], [0, 0])

    def test_a_finished_run_whose_save_failed_is_saved_again(self):
        self.train()
        self.assertIsNone(run.read_state(self.saved))  # the stand-in training never saved
        code, output = self.train()
        self.assertEqual(code, 0, output)
        self.assertEqual(run.read_state(self.saved).epochs_done, 3)
        self.assertEqual(len(self.trained), 1)
        state = kit.TrainingState.from_json((self.local / "training_state.json").read_text())
        state.stopped = "Trained again since the last save."
        (self.local / "training_state.json").write_text(state.to_json())
        with mock.patch.object(run, "persist", return_value=False), self.assertRaises(SystemExit) as stop:
            self.train()
        self.assertIn("still fails", str(stop.exception))

    def test_an_unfinished_run_whose_copy_failed_is_copied_before_training_more(self):
        self.train()  # 3 epochs; the stand-in never copies, as when the final copy failed
        self.assertIsNone(run.read_state(self.saved))
        copied_before = []
        real_persist = run.persist

        def persist(*args, **kwargs):
            copied_before.append(len(self.trained))
            return real_persist(*args, **kwargs)

        with mock.patch.object(run, "persist", side_effect=persist):
            self.assertEqual(self.train("--epochs", "5")[0], 0)
        self.assertEqual(copied_before, [1])  # copied once, before the second training call
        self.assertEqual(run.read_state(self.saved).epochs_done, 3)
        self.assertEqual([t[0] for t in self.trained], [0, 3])

    def test_evaluation_refuses_data_the_run_was_not_trained_on(self):
        self.train()
        args = run.parser().parse_args(["evaluate", "--language", "lug", *self.dirs])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(run.evaluation_inputs(args)[5].epochs_done, 3)
        raw = Path(self.tmp.name) / "work" / "data" / "lug" / "train_raw.jsonl"
        raw.write_text(raw.read_text() + "\n")
        with self.assertRaises(SystemExit) as stop:
            run.evaluation_inputs(args)
        self.assertIn("not the data this run was trained on", str(stop.exception))

    def test_an_early_stop_is_final_until_fresh(self):
        self.stop_early = True
        self.train()
        code, output = self.train("--epochs", "8")
        self.assertEqual(code, 0)
        self.assertIn("already stopped", output)
        self.assertEqual(len(self.trained), 1)
        self.train("--epochs", "8", "--fresh")
        self.assertEqual([t[0] for t in self.trained], [0, 0])

    def test_a_new_session_continues_from_the_saved_run(self):
        self.train()
        self.saved.mkdir(parents=True, exist_ok=True)
        (self.saved / "training_state.json").write_text((self.local / "training_state.json").read_text())
        import shutil
        shutil.rmtree(self.local)  # the session's local disk is gone
        self.assertEqual(self.train("--epochs", "5")[0], 0)
        self.assertEqual([t[0] for t in self.trained], [0, 3])

    def test_a_kaggle_version_continues_from_an_earlier_output(self):
        earlier = Path(self.tmp.name) / "input" / "gpexts-tts" / "runs" / "lug-0.6b"
        self.train()
        earlier.mkdir(parents=True)
        (earlier / "training_state.json").write_text((self.local / "training_state.json").read_text())
        import shutil
        shutil.rmtree(self.local)
        with mock.patch.object(run, "earlier_runs", return_value=[earlier]):
            self.assertEqual(self.train("--epochs", "5")[0], 0)
        self.assertEqual([t[0] for t in self.trained], [0, 3])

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
        checkpoint = self.local / "checkpoints" / "epoch-2"
        checkpoint.mkdir(parents=True)
        (checkpoint / "model.safetensors").write_bytes(b"weights")
        with self.assertRaises(SystemExit) as stop:
            self.train("--lr", "1e-5", "--epochs", "6")
        self.assertIn("different settings", str(stop.exception))
        self.assertEqual(self.train("--lr", "1e-5", "--epochs", "6", "--fresh")[0], 0)
        self.assertEqual([t[0] for t in self.trained], [0, 0])
        self.assertFalse(checkpoint.exists())


def fake_checkpoint(folder: Path, stamp: str, weights: bytes = b"weights") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.safetensors").write_bytes(weights)
    (folder / "config.json").write_text('{"tts_model_type": "custom_voice"}')
    (folder / "checkpoint.json").write_text(stamp)
    return folder


class ModelFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_assembled_folder_keeps_the_speech_tokenizer(self):
        base = self.root / "base"
        (base / "speech_tokenizer").mkdir(parents=True)
        for name, text in (("config.json", "base config"), ("model.safetensors", "base weights"),
                           ("vocab.json", "vocab"), ("speech_tokenizer/config.json", "codec config"),
                           ("speech_tokenizer/model.safetensors", "codec weights")):
            (base / name).write_text(text)
        checkpoint = fake_checkpoint(self.root / "ckpt", "first", b"tuned")
        out = run.assemble(base, checkpoint, self.root / "out")
        self.assertEqual((out / "model.safetensors").read_bytes(), b"tuned")
        self.assertIn("custom_voice", (out / "config.json").read_text())
        self.assertEqual((out / "speech_tokenizer" / "config.json").read_text(), "codec config")
        self.assertEqual((out / "speech_tokenizer" / "model.safetensors").read_text(), "codec weights")
        self.assertEqual((out / "vocab.json").read_text(), "vocab")
        # The same path saved again by a later run must not reuse the old weights.
        fake_checkpoint(checkpoint, "second", b"retrained")
        run.assemble(base, checkpoint, self.root / "out")
        self.assertEqual((out / "model.safetensors").read_bytes(), b"retrained")

    def test_persist_copies_kept_checkpoints_and_state(self):
        local, saved = self.root / "local", self.root / "saved"
        fake_checkpoint(local / "checkpoints" / "epoch-1", "e1")
        fake_checkpoint(local / "checkpoints" / "epoch-2", "e2")
        (local / "training_state.json").write_text("{}")
        fake_checkpoint(saved / "checkpoints" / "epoch-0", "old")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(run.persist(local, saved, {1, 2}))
            self.assertEqual(run.checkpoint_epochs(saved), [1, 2])
            self.assertEqual((saved / "training_state.json").read_text(), "{}")
            fake_checkpoint(local / "checkpoints" / "epoch-2", "e2 again", b"newer")
            self.assertTrue(run.persist(local, saved, {2}))
        self.assertEqual(run.checkpoint_epochs(saved), [2])
        self.assertEqual((saved / "checkpoints" / "epoch-2" / "model.safetensors").read_bytes(), b"newer")

    def test_persist_failure_is_reported_not_fatal(self):
        local = self.root / "local"
        fake_checkpoint(local / "checkpoints" / "epoch-0", "e0")
        blocked = self.root / "drive-full"
        blocked.write_text("a file where a folder should be")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertFalse(run.persist(local, blocked / "run", {0}))
        self.assertIn("Training goes on", out.getvalue())

    def test_exact_resume_state_travels_with_the_run(self):
        local, saved = self.root / "local", self.root / "saved"
        fake_checkpoint(local / "checkpoints" / "epoch-4", "e4")
        (local / run.RESUME).mkdir()
        (local / run.RESUME / "optimizer.bin").write_bytes(b"adam")
        (local / run.RESUME / "epochs.txt").write_text("5")
        with contextlib.redirect_stdout(io.StringIO()):
            run.persist(local, saved, {4}, with_resume=False)
            self.assertIsNone(run.resume_epochs(saved))  # not kept where it would fill Drive
            run.persist(local, saved, {4}, with_resume=True)
            self.assertEqual(run.resume_epochs(saved), 5)
            (saved / "training_state.json").write_text(kit.TrainingState("lug", "0.6b", "k", 5).to_json())
            fresh = self.root / "new-session"
            run.restore(fresh, [saved])
            self.assertEqual((fresh / run.RESUME / "optimizer.bin").read_bytes(), b"adam")
            import shutil
            shutil.rmtree(local / run.RESUME)  # a later epoch trained past it
            run.persist(local, saved, {4}, with_resume=True)
        self.assertIsNone(run.resume_epochs(saved))

    def test_a_failed_restore_leaves_no_local_state(self):
        local, saved = self.root / "local", self.root / "saved"
        saved.mkdir()
        (saved / "training_state.json").write_text(kit.TrainingState("lug", "0.6b", "k", epochs_done=2).to_json())
        (saved / "checkpoints").mkdir()
        (saved / "checkpoints" / "broken").symlink_to(self.root / "missing")  # the copy fails here
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(OSError):
            run.restore(local, [saved])
        self.assertIsNone(run.read_state(local))  # so the next run restores again

    def test_a_save_cut_off_while_pruning_keeps_the_new_state(self):
        local, saved = self.root / "local", self.root / "saved"
        fake_checkpoint(local / "checkpoints" / "epoch-2", "e2")
        (local / "training_state.json").write_text("new state")
        fake_checkpoint(saved / "checkpoints" / "epoch-0", "e0")
        (saved / "training_state.json").write_text("old state")
        real_rmtree = run.shutil.rmtree

        def rmtree(path, *args, **kwargs):
            if str(path).endswith("epoch-0"):
                raise OSError("cut off")
            return real_rmtree(path, *args, **kwargs)

        with mock.patch.object(run.shutil, "rmtree", side_effect=rmtree), contextlib.redirect_stdout(io.StringIO()):
            self.assertFalse(run.persist(local, saved, {2}))
        self.assertEqual((saved / "training_state.json").read_text(), "new state")
        self.assertEqual(run.checkpoint_epochs(saved), [0, 2])

    def test_restore_only_fills_an_empty_local_folder(self):
        local, saved = self.root / "local", self.root / "saved"
        state = kit.TrainingState("lug", "0.6b", "k", epochs_done=4)
        saved.mkdir()
        (saved / "training_state.json").write_text(state.to_json())
        fake_checkpoint(saved / "checkpoints" / "epoch-3", "e3")
        with contextlib.redirect_stdout(io.StringIO()):
            run.restore(local, [saved])
        self.assertEqual(run.read_state(local).epochs_done, 4)
        self.assertEqual(run.checkpoint_epochs(local), [3])
        (saved / "training_state.json").write_text(kit.TrainingState("lug", "0.6b", "k", epochs_done=9).to_json())
        run.restore(local, [saved])
        self.assertEqual(run.read_state(local).epochs_done, 4)


class PublishTest(unittest.TestCase):
    """The model card and scores published must be those of the checkpoint published."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.dirs = ["--work-dir", str(root / "work"), "--save-dir", str(root / "save")]
        local = root / "work" / "runs" / "lug-0.6b"
        self.saved = root / "save" / "runs" / "lug-0.6b"
        state = kit.TrainingState("lug", "0.6b", "k", epochs_done=3, best_epoch=1, updates=12)
        local.mkdir(parents=True)
        (local / "training_state.json").write_text(state.to_json())
        self.best = fake_checkpoint(local / "checkpoints" / "epoch-1", '{"saved": "first"}')
        fake_checkpoint(local / "checkpoints" / "epoch-2", '{"saved": "later"}')
        self.evaluated(1, '{"saved": "first"}')
        base = root / "base"
        base.mkdir()
        (base / "vocab.json").write_text("v")
        patch = mock.patch.object(run, "base_snapshot", return_value=base)
        patch.start()
        self.addCleanup(patch.stop)

    def evaluated(self, epoch, stamp, card="card", folder="eval"):
        """A complete evaluation as evaluate leaves it."""
        result = self.saved / folder
        result.mkdir(parents=True, exist_ok=True)
        (result / "MODEL_CARD.md").write_text(card)
        (result / "eval.json").write_text(json.dumps({"checkpoint": f"epoch-{epoch}"}))
        (result / "manifest.json").write_text(json.dumps({"checkpoint": f"epoch-{epoch}", "checkpoint_stamp": stamp}))

    def publish(self, *extra):
        return quiet(["publish", "--language", "lug", *self.dirs, *extra])

    def test_publishes_the_checkpoint_that_was_evaluated(self):
        code, output = self.publish()
        self.assertEqual(code, 0, output)
        folder = Path(self.tmp.name) / "save" / "export" / "lug-0.6b-epoch-1"
        self.assertEqual((folder / "model.safetensors").read_bytes(), b"weights")
        self.assertEqual((folder / "README.md").read_text(), "card")
        self.assertEqual(json.loads((folder / "eval.json").read_text()), {"checkpoint": "epoch-1"})

    def test_asking_for_a_checkpoint_of_the_base_weights_is_a_plain_error(self):
        local = Path(self.tmp.name) / "work" / "runs" / "lug-0.6b"
        state = kit.TrainingState.from_json((local / "training_state.json").read_text())
        state.base_epochs = [2]
        (local / "training_state.json").write_text(state.to_json())
        with self.assertRaises(SystemExit) as stop:  # not a ValueError traceback
            run.main(["publish", "--language", "lug", *self.dirs, "--checkpoint", "epoch-2"])
        self.assertIn("base model's weights", str(stop.exception))

    def test_a_failed_reevaluation_leaves_the_last_complete_one_to_publish(self):
        partial = self.saved / "eval.partial"  # cut off before its manifest and card were written
        partial.mkdir()
        (partial / "eval.json").write_text(json.dumps({"checkpoint": "epoch-2"}))
        with self.assertRaisesRegex(SystemExit, "incomplete"):
            run.finish_evaluation(self.saved)
        code, output = self.publish()
        self.assertEqual(code, 0, output)
        folder = Path(self.tmp.name) / "save" / "export" / "lug-0.6b-epoch-1"
        self.assertEqual(json.loads((folder / "eval.json").read_text()), {"checkpoint": "epoch-1"})

    def test_a_complete_reevaluation_replaces_the_last_one_whole(self):
        self.evaluated(1, '{"saved": "first"}', card="second card", folder="eval.partial")
        self.assertEqual(run.finish_evaluation(self.saved), self.saved / "eval")
        self.assertFalse((self.saved / "eval.partial").exists())
        self.assertFalse((self.saved / "eval.previous").exists())
        self.assertEqual((self.saved / "eval" / "MODEL_CARD.md").read_text(), "second card")

    def test_a_swap_cut_off_between_its_renames_still_publishes(self):
        (self.saved / "eval").rename(self.saved / "eval.previous")
        self.assertEqual(run.evaluation_result(self.saved), self.saved / "eval.previous")
        code, output = self.publish()
        self.assertEqual(code, 0, output)

    def test_only_a_failed_copy_as_training_stops_fails_the_step(self):
        local, saved = Path("work/runs/x"), Path("save/runs/x")
        run.final_copy_check(True, True, local, saved)
        run.final_copy_check(False, False, local, saved)  # periodic: retried at the next save
        with self.assertRaises(SystemExit) as stop:
            run.final_copy_check(False, True, local, saved)
        self.assertIn("run train again in this session", str(stop.exception))

    def test_a_learning_rate_that_cannot_train_is_refused(self):
        for lr in ("0", "-1e-5", "nan", "inf", "fast"):
            with self.assertRaises(SystemExit):
                run.parser().parse_args(["train", "--language", "lug", "--lr", lr])
        self.assertEqual(run.parser().parse_args(["train", "--language", "lug", "--lr", "3e-5"]).lr, 3e-5)

    def test_a_run_that_learnt_nothing_is_neither_evaluated_nor_published(self):
        local = Path(self.tmp.name) / "work" / "runs" / "lug-0.6b"
        state = kit.TrainingState.from_json((local / "training_state.json").read_text())
        state.updates = 0
        (local / "training_state.json").write_text(state.to_json())
        for step in ("publish", "evaluate"):
            with self.assertRaises(SystemExit) as stop:
                run.main([step, "--language", "lug", *self.dirs])
            self.assertIn("checkpoints are the base model", str(stop.exception))

    def test_a_run_from_an_earlier_training_recipe_is_neither_evaluated_nor_published(self):
        local = Path(self.tmp.name) / "work" / "runs" / "lug-0.6b"
        old = json.loads((local / "training_state.json").read_text())
        del old["recipe"]  # written before the recipe was recorded: recipe 1
        (local / "training_state.json").write_text(json.dumps(old))
        for step in ("publish", "evaluate"):
            with self.assertRaises(SystemExit) as stop:
                run.main([step, "--language", "lug", *self.dirs])
            self.assertIn("train --fresh", str(stop.exception))

    def test_a_state_from_before_steps_were_counted_is_still_published(self):
        local = Path(self.tmp.name) / "work" / "runs" / "lug-0.6b"
        old = json.loads((local / "training_state.json").read_text())
        del old["updates"], old["skipped_in_a_row"]
        (local / "training_state.json").write_text(json.dumps(old))
        code, output = self.publish()
        self.assertEqual(code, 0, output)

    def test_refuses_another_checkpoint_than_the_one_evaluated(self):
        with self.assertRaises(SystemExit) as stop:
            self.publish("--checkpoint", "latest")
        self.assertIn("are for epoch-1, not epoch-2", str(stop.exception))
        self.assertIn("evaluate --checkpoint epoch-2", str(stop.exception))

    def test_refuses_an_evaluation_of_an_earlier_save_of_that_epoch(self):
        fake_checkpoint(self.best, '{"saved": "retrained"}')
        with self.assertRaises(SystemExit) as stop:
            self.publish()
        self.assertIn("earlier save", str(stop.exception))


class SaveIfBehindTest(unittest.TestCase):
    """Copying a run whose last copy failed, before training more."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.local, self.saved = root / "work" / "run", root / "save" / "run"
        self.write(self.local, epochs=3)
        fake_checkpoint(self.local / "checkpoints" / "epoch-2", '{"saved": "2"}')
        (self.local / run.RESUME).mkdir()
        (self.local / run.RESUME / "epochs.txt").write_text("3")

    @staticmethod
    def write(folder, epochs, key="k"):
        folder.mkdir(parents=True, exist_ok=True)
        state = kit.TrainingState("lug", "0.6b", key, epochs_done=epochs, updates=4)
        (folder / "training_state.json").write_text(state.to_json())

    def test_the_resume_state_follows_the_platform_choice(self):
        run.save_if_behind(self.local, self.saved, with_resume=False)  # Colab with Drive: kept off it
        self.assertEqual(run.read_state(self.saved).epochs_done, 3)
        self.assertFalse((self.saved / run.RESUME).exists())
        self.write(self.local, epochs=3, key="k")  # same run, one more change to copy
        state = run.read_state(self.local)
        state.stopped = "later"
        (self.local / "training_state.json").write_text(state.to_json())
        run.save_if_behind(self.local, self.saved, with_resume=True)
        self.assertEqual(run.resume_epochs(self.saved), 3)

    def test_a_further_or_different_saved_run_is_not_overwritten(self):
        for epochs, key in ((5, "k"), (3, "other")):
            self.write(self.saved, epochs=epochs, key=key)
            with self.assertRaisesRegex(SystemExit, "not overwriting"):
                run.save_if_behind(self.local, self.saved, with_resume=False)
            self.assertEqual(run.read_state(self.saved).epochs_done, epochs)

    def test_earlier_outputs_from_an_old_recipe_are_not_restored(self):
        old, new = Path(self.tmp.name) / "old", Path(self.tmp.name) / "new"
        self.write(new, epochs=1)
        old.mkdir()
        legacy = json.loads(run.read_state(new).to_json())
        del legacy["recipe"]
        (old / "training_state.json").write_text(json.dumps(legacy))
        self.assertEqual(run.current_recipe_runs([old, new, Path(self.tmp.name) / "empty"]),
                         [new, Path(self.tmp.name) / "empty"])


class ListeningTestFilesTest(unittest.TestCase):
    def test_sheet_names_files_that_exist_and_levels_match(self):
        import audio_prep
        rate = 24_000
        # Two sources can share an id: each sentence keeps its own files and line.
        tests = [{"id": "own_Ekyalo kya Musa's", "text": "Ekyalo kya Musa"}, {"id": "lug_449", "text": "Onaasaala"},
                 {"id": "lug_449", "text": "Ekibuga"}]
        keys = kit.eval_keys([t["id"] for t in tests])
        quiet_tone = np.concatenate([np.zeros(rate // 2), tone(1.0, rate, amplitude=0.02)]).astype(np.float32)
        loud_tone = tone(1.0, rate, amplitude=0.6)
        real = {k: (quiet_tone, rate) for k in keys}
        synth = {k: (loud_tone, rate) for k in keys}
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            run.write_listening_test(out, keys, tests, real, synth)
            with (out / "listening" / "sheet.csv").open(encoding="utf-8") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual([r["id"] for r in rows], keys)
            self.assertEqual([r["text"] for r in rows], [t["text"] for t in tests])
            self.assertEqual(len({r["a"] for r in rows} | {r["b"] for r in rows}), 2 * len(tests))
            for row in rows:
                levels = []
                for side in ("a", "b"):
                    samples, _ = audio_prep._read_pcm_wav(str(out / "listening" / row[side]))
                    levels.append(20 * np.log10(np.sqrt(np.mean(samples.astype(np.float64) ** 2))))
                self.assertAlmostEqual(levels[0], levels[1], delta=0.5)
            key = (out / "listening_key.csv").read_text(encoding="utf-8")
            self.assertIn("real", key)
            self.assertFalse((out / "listening" / "listening_key.csv").exists())


class FakeHub:
    """Stands in for huggingface_hub, recording what would be uploaded."""

    def __init__(self, private=None):
        self.private, self.created, self.uploaded = private, [], []
        hub = self

        class RepositoryNotFoundError(Exception):
            pass

        class HfApi:
            def repo_info(self, repo_id, repo_type):
                if hub.private is None:
                    raise RepositoryNotFoundError(repo_id)
                return types.SimpleNamespace(private=hub.private)

            def create_repo(self, repo_id, repo_type, private):
                hub.created.append((repo_id, private))

            def upload_folder(self, **kwargs):
                hub.uploaded.append(kwargs["repo_id"])

        self.modules = {"huggingface_hub": types.SimpleNamespace(HfApi=HfApi),
                        "huggingface_hub.utils": types.SimpleNamespace(RepositoryNotFoundError=RepositoryNotFoundError)}


class UploadTest(unittest.TestCase):
    def upload(self, hub):
        with mock.patch.dict(sys.modules, hub.modules), contextlib.redirect_stdout(io.StringIO()):
            run.upload_private(Path("/tmp/folder"), "me/voice", "message")

    def test_refuses_a_public_repository(self):
        hub = FakeHub(private=False)
        with self.assertRaises(SystemExit) as stop:
            self.upload(hub)
        self.assertIn("is public", str(stop.exception))
        self.assertEqual(hub.uploaded, [])

    def test_creates_a_private_repository_when_missing(self):
        hub = FakeHub(private=None)
        self.upload(hub)
        self.assertEqual((hub.created, hub.uploaded), ([("me/voice", True)], ["me/voice"]))

    def test_uploads_to_an_existing_private_repository(self):
        hub = FakeHub(private=True)
        self.upload(hub)
        self.assertEqual((hub.created, hub.uploaded), ([], ["me/voice"]))


class HubRowsTest(unittest.TestCase):
    def test_reads_the_pinned_revision_and_skips_rows_without_audio(self):
        calls = {}

        class Stream:
            def cast_column(self, column, feature):
                calls["cast"] = (column, feature)
                return iter([{"id": "lug_1", "speaker_id": 4, "text": "Kasooli", "audio": {"bytes": b"RIFF"}},
                             {"id": None, "speaker_id": None, "text": None, "audio": {"path": "a.wav", "bytes": None}},
                             {"id": "lug_3", "speaker_id": 4, "text": "x", "audio": None}])

        def load_dataset(repo, config, split, streaming, revision):
            calls["load"] = (repo, config, split, streaming, revision)
            return Stream()

        fake = types.SimpleNamespace(load_dataset=load_dataset, Audio=lambda decode: ("Audio", decode))
        with mock.patch.dict(sys.modules, {"datasets": fake}), contextlib.redirect_stdout(io.StringIO()):
            rows = list(run.hub_rows(kit.LANGUAGES["lug"], "validation", "abc123"))
        self.assertEqual(calls["load"], ("google/WaxalNLP", "lug_tts", "validation", True, "abc123"))
        self.assertEqual(calls["cast"], ("audio", ("Audio", False)))
        self.assertEqual([(r.id, r.speaker, r.text, r.audio) for r in rows],
                         [("lug_1", "4", "Kasooli", b"RIFF"), ("lug_validation_1", None, "", "a.wav")])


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

    def test_smoke_train_is_two_short_epochs(self):
        args = run.apply_smoke(run.parser().parse_args(["train", "--language", "lug", "--smoke", "--epochs", "10"]))
        self.assertEqual((args.epochs, args.max_steps), (2, 4))
        full = run.apply_smoke(run.parser().parse_args(["train", "--language", "lug", "--epochs", "10"]))
        self.assertEqual((full.epochs, full.max_steps), (10, 0))
        prepare = run.apply_smoke(run.parser().parse_args(["prepare", "--language", "lug", "--smoke"]))
        self.assertFalse(hasattr(prepare, "max_steps"))


if __name__ == "__main__":
    unittest.main()
