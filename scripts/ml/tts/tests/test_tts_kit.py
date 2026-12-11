"""Decisions of the voice training kit (tts_kit.py). Standard library only."""
import json
import math
import sys
import unittest
from unittest import mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import tts_kit as kit  # noqa: E402

REPO = HERE.parents[3]
LOCALES = REPO / "ag-extension-dashboard" / "src" / "frontend" / "public" / "locales"


def clip(clip_id, seconds, speaker="1", text="a sentence", role="train"):
    return kit.Clip(clip_id, role, speaker, seconds, text, f"/{clip_id}.wav")


class LanguagesTest(unittest.TestCase):
    def test_licences_follow_waxal_dataset_card_per_provider(self):
        # The card's table: University of Ghana CC-BY-4.0, every other provider CC-BY-SA-4.0.
        for code in ("lug", "swa", "nyn", "ach", "hau", "yor", "ibo", "pcm", "ful", "kik", "luo"):
            self.assertEqual(kit.LANGUAGES[code].licence, kit.CC_BY_SA, code)
        for code in ("twi", "fat", "ewe", "bau"):
            self.assertEqual(kit.LANGUAGES[code].licence, kit.CC_BY, code)
        self.assertEqual(kit.LANGUAGES["nya"].licence, kit.CC_BY_SA)

    def test_app_codes_are_locales_the_app_has(self):
        for lang in kit.LANGUAGES.values():
            if lang.app_code:
                self.assertTrue((LOCALES / f"{lang.app_code}.json").exists(), lang.code)

    def test_waxal_configs_name_the_tts_subset(self):
        for lang in kit.LANGUAGES.values():
            if lang.source is kit.WAXAL:
                self.assertEqual(lang.source.config.format(code=lang.code), f"{lang.code}_tts")

    def test_gated_recognisers_are_marked(self):
        for lang in kit.LANGUAGES.values():
            self.assertEqual(lang.asr_gated, lang.asr_model == kit.SUNBIRD_SALT, lang.code)

    def test_readme_table_matches_the_kit(self):
        readme = (HERE.parent / "README.md").read_text(encoding="utf-8")
        rows = {}
        for line in readme.splitlines():
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cells) == 6 and cells[0] in kit.LANGUAGES:
                rows[cells[0]] = cells
        self.assertEqual(set(rows), set(kit.LANGUAGES))
        for code, cells in rows.items():
            lang = kit.LANGUAGES[code]
            self.assertEqual(cells[4], lang.licence, code)
            self.assertEqual(cells[2], lang.app_code or "", code)
            self.assertEqual(cells[5] == "listening only", lang.asr_model is None, code)


class PlatformTest(unittest.TestCase):
    def test_detects_each_platform(self):
        never = lambda path: False  # noqa: E731
        self.assertEqual(kit.detect_platform({"KAGGLE_KERNEL_RUN_TYPE": "Batch"}, never), "kaggle")
        self.assertEqual(kit.detect_platform({}, lambda p: p == "/kaggle/working"), "kaggle")
        self.assertEqual(kit.detect_platform({"COLAB_RELEASE_TAG": "release"}, never), "colab")
        self.assertEqual(kit.detect_platform({"COLAB_GPU": "1"}, never), "colab")
        self.assertEqual(kit.detect_platform({}, lambda p: p == "/content"), "local")

    def test_colab_keeps_work_on_drive_only_when_mounted(self):
        mounted = kit.default_dirs("colab", drive_mounted=True)
        self.assertEqual(mounted.save, "/content/drive/MyDrive/gpexts-tts")
        self.assertTrue(mounted.persistent)
        bare = kit.default_dirs("colab", drive_mounted=False)
        self.assertFalse(bare.save.startswith("/content/drive"))
        self.assertFalse(bare.persistent)

    def test_kaggle_output_is_kept_only_in_a_saved_version(self):
        batch = kit.default_dirs("kaggle", kaggle_run_type="Batch")
        self.assertEqual(batch.save, "/kaggle/working/gpexts-tts")
        self.assertTrue(batch.persistent)
        self.assertFalse(kit.default_dirs("kaggle", kaggle_run_type="Interactive").persistent)

    def test_local_uses_the_current_folder(self):
        dirs = kit.default_dirs("local", cwd="/home/me")
        self.assertEqual((dirs.work, dirs.save), ("/home/me/tts-work/work", "/home/me/tts-work/save"))

    def test_run_and_speaker_names(self):
        self.assertEqual(kit.run_name("lug", "0.6b", False), "lug-0.6b")
        self.assertEqual(kit.run_name("lug", "0.6b", True), "lug-0.6b-smoke")
        self.assertEqual(kit.speaker_name("lug"), "gpexts_lug")


class TextTest(unittest.TestCase):
    def test_apostrophes_and_quotes_become_one_form(self):
        self.assertEqual(kit.clean_text("Bw’oba n‘Olwokuna ʼya"), "Bw'oba n'Olwokuna 'ya")
        self.assertEqual(kit.clean_text("“Emmere” «nnungi»"), '"Emmere" "nnungi"')

    def test_composes_marks_and_keeps_tones_case_and_punctuation(self):
        self.assertEqual(kit.clean_text("Òwé"), "Òwé")
        self.assertEqual(kit.clean_text("Ọ̀rọ̀, Àgbẹ̀!"), "Ọ̀rọ̀, Àgbẹ̀!")

    def test_whitespace_and_control_characters(self):
        self.assertEqual(kit.clean_text("  a\t\tb\n c\x00d\x07 "), "a b cd")
        self.assertEqual(kit.clean_text(""), "")

    def test_cer_text_drops_tones_punctuation_and_case(self):
        self.assertEqual(kit.normalise_for_cer("Ọ̀rọ̀, ÀGBẸ̀!"), "oro agbe")
        self.assertEqual(kit.normalise_for_cer("n'Olwokuna"), "n olwokuna")

    def test_edit_distance_and_cer(self):
        self.assertEqual(kit.edit_distance("kitten", "sitting"), 3)
        self.assertEqual(kit.edit_distance("", "abc"), 3)
        self.assertEqual(kit.edit_distance("abc", "abc"), 0)
        self.assertAlmostEqual(kit.char_error_rate("abcd", "abed"), 0.25)
        self.assertEqual(kit.char_error_rate("Ọ̀rọ̀", "oro"), 0.0)
        self.assertEqual(kit.char_error_rate("", ""), 0.0)
        self.assertEqual(kit.char_error_rate("", "x"), 1.0)


class ClipsTest(unittest.TestCase):
    def test_clip_problems(self):
        rules = kit.ClipRules()
        self.assertIsNone(kit.clip_problem("Onaasaala e Juma", 2.0, rules))
        self.assertEqual(kit.clip_problem(" a ", 2.0, rules), "no text")
        self.assertEqual(kit.clip_problem("abcdef", 0.99, rules), "too short")
        self.assertIsNone(kit.clip_problem("abcdef", 1.0, rules))
        self.assertEqual(kit.clip_problem("abcdef", math.nan, rules), "too short")
        self.assertEqual(kit.clip_problem("a" * 100, 20.01, rules), "too long")
        self.assertIsNone(kit.clip_problem("a" * 100, 20.0, rules))
        self.assertEqual(kit.clip_problem("ab cd", 2.0, rules), "too few characters for its length")
        self.assertIsNone(kit.clip_problem("abcdef", 2.0, rules))
        self.assertEqual(kit.clip_problem("a" * 61, 2.0, rules), "too many characters for its length")
        self.assertIsNone(kit.clip_problem("a" * 60, 2.0, rules))

    def test_choose_speaker_by_most_audio(self):
        clips = [clip("a", 5, "2"), clip("b", 5, "2"), clip("c", 8, "1"), clip("d", 1, "3")]
        choice = kit.choose_speaker(clips, "auto")
        self.assertEqual(choice.speaker, "2")
        self.assertIn("2 other speaker", choice.reason)

    def test_choose_speaker_ties_named_all_and_missing(self):
        tie = [clip("a", 5, "9"), clip("b", 5, "10")]
        self.assertEqual(kit.choose_speaker(tie, "auto").speaker, "10")
        self.assertEqual(kit.choose_speaker(tie, "9").speaker, "9")
        self.assertIsNone(kit.choose_speaker(tie, "all").speaker)
        with self.assertRaises(ValueError):
            kit.choose_speaker(tie, "7")
        self.assertIsNone(kit.choose_speaker([clip("a", 5, None)], "auto").speaker)

    def test_keeps(self):
        choice = kit.SpeakerChoice("1", "")
        self.assertTrue(kit.keeps(choice, clip("a", 1, "1")))
        self.assertFalse(kit.keeps(choice, clip("a", 1, "2")))
        self.assertTrue(kit.keeps(kit.SpeakerChoice(None, ""), clip("a", 1, "2")))

    def test_reference_is_about_six_seconds(self):
        clips = [clip("a", 2.0), clip("b", 9.0), clip("c", 6.4), clip("d", 5.6), clip("e", 12.0)]
        self.assertEqual(kit.choose_reference(clips).id, "c")  # 0.4 from 6 either way: lower id wins
        self.assertEqual(kit.choose_reference([clip("a", 2.0), clip("b", 14.0)]).id, "a")
        with self.assertRaises(ValueError):
            kit.choose_reference([])

    def test_drop_overlap_ignores_case_and_punctuation(self):
        evals = [clip("t1", 3, text="Kasooli kakula."), clip("t2", 3, text="Emmere ennungi")]
        kept, dropped = kit.drop_overlap(evals, ["kasooli KAKULA"])
        self.assertEqual([c.id for c in kept], ["t2"])
        self.assertEqual(dropped, 1)

    def test_own_recordings_split_is_stable_and_about_five_percent_each(self):
        ids = [f"clip{i}" for i in range(4000)]
        roles = kit.split_own_recordings(ids)
        self.assertEqual(roles, kit.split_own_recordings(list(reversed(ids))))
        share = {r: sum(1 for v in roles.values() if v == r) / len(ids) for r in ("train", "validation", "test")}
        self.assertAlmostEqual(share["test"], 0.05, delta=0.015)
        self.assertAlmostEqual(share["validation"], 0.05, delta=0.015)

    def test_safe_name(self):
        self.assertEqual(kit.safe_name("lug_449"), "lug_449")  # safe ids stay readable
        self.assertRegex(kit.safe_name("../a b/é"), r"^_a_b__-[0-9a-f]{12}$")
        self.assertRegex(kit.safe_name("..."), r"^clip-[0-9a-f]{12}$")
        self.assertLessEqual(len(kit.safe_name("x" * 500)), 120)
        # Ids that clean to the same text never share a file.
        names = {kit.safe_name(i) for i in ("a b", "a_b", "a/b", "x" * 130, "x" * 131)}
        self.assertEqual(len(names), 5)
        self.assertEqual(kit.safe_name("a b"), kit.safe_name("a b"))

    def test_hold_out_about_five_percent_by_id(self):
        clips = [clip(f"c{i}", 3.0) for i in range(400)]
        train, held = kit.hold_out(clips)
        self.assertEqual(len(train) + len(held), 400)
        self.assertAlmostEqual(len(held) / 400, 0.05, delta=0.03)
        self.assertEqual(kit.hold_out(list(reversed(clips)))[1], [c for c in reversed(clips) if c in held])
        _, test = kit.hold_out(clips, bucket="test")
        self.assertTrue(test)
        self.assertFalse({c.id for c in test} & {c.id for c in held})
        few = [clip(f"x{i}", 3.0) for i in range(20)]
        self.assertGreaterEqual(len(kit.hold_out(few)[1]), 1)
        self.assertEqual(kit.hold_out(few[:3], share=0.0)[1], [])

    def test_raw_line_asks_for_auto_language(self):
        self.assertEqual(kit.qwen_raw_line("/a.wav", "text", "/ref.wav"),
                         {"audio": "/a.wav", "text": "text", "ref_audio": "/ref.wav", "language": "Auto"})


T4 = kit.Gpu("Tesla T4", (7, 5), 15.0)
P100 = kit.Gpu("Tesla P100-PCIE-16GB", (6, 0), 15.9)
L4 = kit.Gpu("NVIDIA L4", (8, 9), 22.5)
A100_80 = kit.Gpu("NVIDIA A100-SXM4-80GB", (8, 0), 79.2)


class PlanTest(unittest.TestCase):
    def test_free_t4_trains_small_model_in_fp16_with_8bit_optimizer(self):
        plan = kit.plan_training([T4], "0.6b")
        self.assertTrue(plan.ok, plan.reason)
        self.assertEqual((plan.precision, plan.load_dtype, plan.optimizer), ("fp16", "float32", "adamw8bit"))
        self.assertEqual((plan.batch_size, plan.grad_accum), (1, 8))  # under 16 GB: one clip at a time
        self.assertLessEqual(plan.est_memory_gb, T4.memory_gb * 0.92)

    def test_gradient_accumulation_rounds_up_to_the_effective_batch(self):
        self.assertEqual(kit.plan_training([L4], "0.6b", effective_batch=9).grad_accum, 5)
        self.assertEqual(kit.plan_training([L4], "0.6b", effective_batch=1).grad_accum, 1)

    def test_t4_cannot_hold_the_large_model(self):
        plan = kit.plan_training([T4], "1.7b")
        self.assertFalse(plan.ok)
        self.assertIn("Use --base 0.6b", plan.reason)

    def test_bf16_gpus_keep_float32_weights_while_they_fit(self):
        small = kit.plan_training([L4], "0.6b")
        self.assertEqual((small.precision, small.load_dtype, small.optimizer), ("bf16", "float32", "adamw"))
        self.assertEqual(small.batch_size, 2)  # 22.5 GiB leaves 20.7 usable: below the 22 for batch 4
        big = kit.plan_training([A100_80], "1.7b")
        self.assertEqual((big.load_dtype, big.optimizer, big.batch_size, big.grad_accum), ("float32", "adamw", 8, 1))

    def test_bf16_weights_only_when_float32_does_not_fit(self):
        plan = kit.plan_training([L4], "1.7b")
        self.assertEqual((plan.ok, plan.precision, plan.load_dtype, plan.optimizer), (True, "bf16", "bfloat16", "adamw"))
        mid = kit.plan_training([kit.Gpu("NVIDIA A100-SXM4-40GB", (8, 0), 39.4)], "1.7b")
        self.assertEqual((mid.load_dtype, mid.optimizer), ("float32", "adamw"))  # 35.3 of 36.2 GB
        tight = kit.plan_training([kit.Gpu("NVIDIA A10G", (8, 6), 22.0)], "1.7b", optimizer="adamw8bit")
        self.assertEqual((tight.load_dtype, tight.optimizer), ("bfloat16", "adamw8bit"))

    def test_refuses_bf16_without_hardware_support(self):
        plan = kit.plan_training([T4], "0.6b", precision="bf16")
        self.assertFalse(plan.ok)
        self.assertIn("no native bfloat16", plan.reason)

    def test_explicit_optimizer_that_does_not_fit(self):
        self.assertFalse(kit.plan_training([T4], "0.6b", optimizer="adamw").ok)
        self.assertTrue(kit.plan_training([T4], "0.6b", precision="fp32").ok)

    def test_no_gpu_unknown_base_and_bad_values(self):
        self.assertEqual(kit.plan_training([], "0.6b").reason, kit.NO_GPU)
        self.assertFalse(kit.plan_training([T4], "7b").ok)
        self.assertFalse(kit.plan_training([T4], "0.6b", precision="int4").ok)
        self.assertFalse(kit.plan_training([T4], "0.6b", optimizer="sgd").ok)

    def test_warnings(self):
        self.assertTrue(any("bitsandbytes" in w for w in kit.plan_training([P100], "0.6b").warnings))
        self.assertFalse(kit.plan_training([T4], "0.6b").warnings)
        self.assertTrue(any("uses one" in w for w in kit.plan_training([T4, T4], "0.6b").warnings))

    def test_memory_estimate(self):
        # 1e9 parameters, float32 weights and gradients (8 bytes) plus 8-bit Adam (2 bytes).
        self.assertAlmostEqual(kit.estimate_memory_gb(10**9, 4, "adamw8bit"), 10e9 / kit.GIB + kit.HEADROOM_GB)
        self.assertAlmostEqual(kit.estimate_memory_gb(10**9, 2, "adamw"), 8e9 / kit.GIB + kit.HEADROOM_GB)
        # Autocast keeps a 16-bit copy of float32 weights; bfloat16 weights need none.
        self.assertAlmostEqual(kit.estimate_memory_gb(10**9, 4, "adamw8bit", autocast=True), 12e9 / kit.GIB + kit.HEADROOM_GB)
        self.assertAlmostEqual(kit.estimate_memory_gb(10**9, 2, "adamw", autocast=True), 8e9 / kit.GIB + kit.HEADROOM_GB)

    def test_memory_check_adds_the_optimizer_state(self):
        self.assertAlmostEqual(kit.optimizer_state_gb(10**9, 4, "adamw"), 8e9 / kit.GIB)
        self.assertAlmostEqual(kit.optimizer_state_gb(10**9, 2, "adamw"), 4e9 / kit.GIB)
        self.assertAlmostEqual(kit.optimizer_state_gb(10**9, 4, "adamw8bit"), 2e9 / kit.GIB)
        self.assertEqual(kit.memory_verdict(10.0, 1.7, 15.0)[0], "ok")
        self.assertEqual(kit.memory_verdict(12.0, 1.7, 15.0)[0], "tight")  # 13.7 > 13.5
        self.assertEqual(kit.memory_verdict(12.3, 1.7, 15.0)[0], "too_big")  # 14.0 > 13.95
        status, message = kit.memory_verdict(21.0, 14.4, 36.0)  # fp32 AdamW on 1.7b: the step would not fit
        self.assertEqual(status, "too_big")
        self.assertIn("adamw8bit", message)

    def test_parse_gpu(self):
        self.assertEqual(kit.parse_gpu("Tesla T4, 7.5, 15"), T4)
        self.assertEqual(kit.parse_gpu("X,8,40").capability, (8, 0))
        with self.assertRaises(ValueError):
            kit.parse_gpu("Tesla T4")


class TrainingStateTest(unittest.TestCase):
    def test_a_run_from_an_earlier_training_recipe_is_not_continued(self):
        old = kit.TrainingState.from_json('{"language": "lug", "base": "0.6b", "key": "k", "epochs_done": 2}')
        self.assertEqual(old.recipe, 1)
        decision, why = kit.resume_decision(old, "k", False)
        self.assertEqual(decision, "conflict")
        self.assertIn("earlier version of the kit's training", why)
        self.assertEqual(kit.resume_decision(old, "k", True)[0], "start")
        self.assertEqual(kit.TrainingState("lug", "0.6b", "k").recipe, kit.TRAINING_RECIPE)
        self.assertEqual(kit.resume_decision(kit.TrainingState("lug", "0.6b", "k", 2), "k", False)[0], "resume")
        current = kit.settings_key(a=1)
        with mock.patch.object(kit, "TRAINING_RECIPE", kit.TRAINING_RECIPE + 1):
            self.assertNotEqual(kit.settings_key(a=1), current)  # the recipe is part of the fingerprint

    def test_settings_key(self):
        self.assertEqual(kit.settings_key(a=1, b="x"), kit.settings_key(b="x", a=1))
        self.assertNotEqual(kit.settings_key(a=1), kit.settings_key(a=2))

    def test_resume_decision(self):
        state = kit.TrainingState("lug", "0.6b", "k1", epochs_done=3)
        self.assertEqual(kit.resume_decision(None, "k1", False)[0], "start")
        self.assertEqual(kit.resume_decision(state, "k1", False)[0], "resume")
        self.assertEqual(kit.resume_decision(state, "k2", False)[0], "conflict")
        self.assertEqual(kit.resume_decision(state, "k2", True)[0], "start")

    def test_record_epoch_tracks_best_and_stops_after_patience(self):
        state = kit.TrainingState("lug", "0.6b", "k", updates=5)
        self.assertEqual(kit.record_epoch(state, 0, 3.0, 2), (False, ""))
        self.assertFalse(kit.record_epoch(state, 1, 2.5, 2)[0])
        self.assertEqual(state.best_epoch, 1)
        self.assertFalse(kit.record_epoch(state, 2, math.nan, 2)[0])
        self.assertEqual(state.best_epoch, 1)
        self.assertFalse(state.early_stopped)
        stop, why = kit.record_epoch(state, 3, 2.6, 2)
        self.assertTrue(stop)
        self.assertIn("epoch 1", why)
        self.assertEqual(state.epochs_done, 4)
        self.assertTrue(state.early_stopped)
        self.assertEqual(kit.resume_decision(state, "k", False)[0], "finished")
        self.assertEqual(kit.resume_decision(state, "k", True)[0], "start")
        self.assertEqual(kit.resume_decision(state, "other", False)[0], "conflict")

    def test_without_validation_loss_it_never_stops_early(self):
        state = kit.TrainingState("lug", "0.6b", "k", updates=5)
        for epoch in range(5):
            self.assertFalse(kit.record_epoch(state, epoch, math.nan, 1)[0])
        self.assertIsNone(state.best_epoch)

    def test_state_round_trips(self):
        state = kit.TrainingState("lug", "0.6b", "k", 2, {"0": 1.5, "1": 1.2}, 1, "done", True)
        self.assertEqual(kit.TrainingState.from_json(state.to_json()), state)
        older = json.dumps({"language": "lug", "base": "0.6b", "key": "k", "epochs_done": 2})
        self.assertFalse(kit.TrainingState.from_json(older).early_stopped)

    def test_exact_resume_state_is_kept_except_on_colab_drive(self):
        self.assertTrue(kit.keep_resume_state("kaggle", False))
        self.assertTrue(kit.keep_resume_state("local", False))
        self.assertTrue(kit.keep_resume_state("colab", False))
        self.assertFalse(kit.keep_resume_state("colab", True))
        self.assertTrue(kit.keep_resume_state("colab", True, "on"))
        self.assertFalse(kit.keep_resume_state("kaggle", False, "off"))

    def test_resume_from_the_checkpoint_the_state_saved(self):
        self.assertEqual(kit.resume_point([1, 3], 4), 3)
        self.assertEqual(kit.resume_point([1, 3], 3), 1)  # epoch-3 is a stray copy: the state never saw it
        self.assertEqual(kit.resume_point([1, 3], 2), 1)
        self.assertIsNone(kit.resume_point([1, 3], 1))
        self.assertIsNone(kit.resume_point([], 5))

    @staticmethod
    def steps(state, *skipped):
        for one in skipped:
            kit.count_step(state, one)
        return state

    def test_an_epoch_without_an_optimizer_step_is_not_saved(self):
        state = kit.TrainingState("lug", "0.6b", "k")
        self.assertIn("NaN or infinite", kit.epoch_problem(state, 0, 3))
        self.assertIn("fewer batches than one gradient-accumulation", kit.epoch_problem(state, 0, 0))
        self.assertIsNone(kit.epoch_problem(self.steps(state, False), 1, 0))

    def test_skips_while_the_fp16_scaler_warms_up_are_not_a_failure(self):
        warm = kit.SCALER_WARMUP_STEPS
        state = self.steps(kit.TrainingState("lug", "0.6b", "k"), *[True] * (warm - 1))
        self.assertIsNone(kit.epoch_problem(state, warm - 1, 0))
        self.assertIn("still finding its scale", kit.epoch_warning(state, 0, warm - 1))
        self.steps(state, False)  # the scale was found
        self.assertEqual((state.updates, state.skipped_in_a_row), (1, 0))
        self.assertIsNone(kit.epoch_warning(state, 1, warm))
        self.assertIsNone(kit.epoch_warning(state, 0, 0))

    def test_skips_in_a_row_count_across_short_epochs(self):
        warm = kit.SCALER_WARMUP_STEPS
        state = kit.TrainingState("lug", "0.6b", "k")
        for _ in range(warm // 2):  # epochs of two steps each, every one skipped
            self.steps(state, True, True)
        self.assertIsNone(kit.epoch_problem(self.steps(kit.TrainingState("lug", "0.6b", "k"), True, True), 2, 0))
        self.assertIn(f"skipped the last {warm}", kit.epoch_problem(state, 2, 0))
        self.assertIsNone(kit.epoch_warning(state, 0, 2))  # a failure, not a warning
        state = kit.TrainingState.from_json(state.to_json())  # carried to the next session
        self.assertEqual(state.skipped_in_a_row, warm)

    def test_a_smoke_plan_fits_its_steps_into_the_clips_prepared(self):
        steps = kit.SMOKE_OPTIMIZER_STEPS
        t4 = kit.plan_training([T4], "0.6b")  # batch 1, 8 batches per step
        self.assertEqual(kit.smoke_plan(t4, 8 * steps).grad_accum, 8)
        self.assertEqual(kit.smoke_plan(t4, 100).grad_accum, 8)  # never more than the real plan
        self.assertEqual(kit.smoke_plan(t4, 3 * steps + 1).grad_accum, 3)
        self.assertEqual(kit.smoke_plan(t4, 2).grad_accum, 1)
        l4 = kit.plan_training([L4], "0.6b")
        small = kit.smoke_plan(l4, 12)
        self.assertEqual((small.batch_size, small.grad_accum), (l4.batch_size, max(1, 12 // (l4.batch_size * steps))))

    def test_an_untrained_run_is_not_evaluated(self):
        state = kit.TrainingState("lug", "0.6b", "k")
        self.assertIn("base model", kit.untrained_problem(state))
        self.assertIsNone(kit.untrained_problem(self.steps(state, False)))
        legacy = kit.TrainingState.from_json('{"language": "lug", "base": "0.6b", "key": "k"}')
        self.assertIsNone(kit.untrained_problem(legacy))

    def test_a_run_that_never_changed_the_weights_is_not_trained(self):
        state = self.steps(kit.TrainingState("lug", "0.6b", "k"), True, True, True)
        self.assertIn("No optimizer step in this run has changed the weights", kit.run_problem(state))
        self.assertIsNone(kit.run_problem(self.steps(state, False)))
        legacy = kit.TrainingState.from_json('{"language": "lug", "base": "0.6b", "key": "k", "epochs_done": 3}')
        self.assertIsNone(legacy.updates)  # not counted before: unknown, not zero
        self.assertIsNone(kit.run_problem(legacy))
        self.assertEqual(self.steps(legacy, False).updates, 1)

    def test_persisting_every_few_epochs_and_on_stop(self):
        self.assertEqual([e for e in range(6) if kit.should_persist(e, 2, False)], [1, 3, 5])
        self.assertEqual([e for e in range(3) if kit.should_persist(e, 1, False)], [0, 1, 2])
        self.assertTrue(kit.should_persist(0, 3, True))

    def test_resume_from_the_place_that_went_furthest(self):
        def at(epochs):
            return kit.TrainingState("lug", "0.6b", "k", epochs_done=epochs)
        self.assertEqual(kit.pick_resume_source([("a", at(2)), ("b", at(5)), ("c", None)]), "b")
        self.assertEqual(kit.pick_resume_source([("a", at(3)), ("b", at(3))]), "a")
        self.assertIsNone(kit.pick_resume_source([("a", None)]))

    def test_kaggle_earlier_versions_and_budget(self):
        found = {"/kaggle/input/*/gpexts-tts/runs/lug-0.6b": ["/kaggle/input/v3/gpexts-tts/runs/lug-0.6b"],
                 "/kaggle/input/*/*/gpexts-tts/runs/lug-0.6b": ["/kaggle/input/me/v4/gpexts-tts/runs/lug-0.6b"]}
        self.assertEqual(kit.kaggle_previous_runs("lug-0.6b", lambda pattern: found.get(pattern, [])),
                         ["/kaggle/input/me/v4/gpexts-tts/runs/lug-0.6b", "/kaggle/input/v3/gpexts-tts/runs/lug-0.6b"])
        self.assertEqual(kit.default_time_budget("kaggle"), 540.0)
        reports = {"/kaggle/input/*/gpexts-tts/data/lug/data_report.json": ["/kaggle/input/v2/gpexts-tts/data/lug/data_report.json"]}
        self.assertEqual(kit.kaggle_earlier_outputs("data/lug/data_report.json", lambda p: reports.get(p, [])),
                         ["/kaggle/input/v2/gpexts-tts/data/lug/data_report.json"])
        self.assertIsNone(kit.default_time_budget("colab"))

    def test_checkpoint_config_names_the_voice(self):
        base = {"tts_model_type": "base", "talker_config": {"hidden_size": 1024}}
        config = kit.checkpoint_config(base, "gpexts_lug")
        self.assertEqual(config["tts_model_type"], "custom_voice")
        self.assertEqual(config["talker_config"], {"hidden_size": 1024, "spk_id": {"gpexts_lug": 3000},
                                                   "spk_is_dialect": {"gpexts_lug": False}})
        self.assertEqual(base["tts_model_type"], "base")  # the base config is not changed

    def test_checkpoints_to_delete(self):
        self.assertEqual(kit.checkpoints_to_delete([0, 1, 2, 3], 1, 3), [0, 2])
        self.assertEqual(kit.checkpoints_to_delete([0, 1, 2], None, 2), [0, 1])
        self.assertEqual(kit.checkpoints_to_delete([4], 4, 4), [])

    def test_every_clip_gets_its_own_wav_file(self):
        used = set()
        names = [kit.unique_wav_name(stem, used) for stem in ("a", "a", "a-2", "a", "b")]
        self.assertEqual(names, ["a.wav", "a-2.wav", "a-2-2.wav", "a-3.wav", "b.wav"])
        self.assertEqual(used, set(names))

    def test_evaluation_keys_stay_unique_when_sources_share_an_id(self):
        keys = kit.eval_keys(["lug_1", "own_a b", "lug_1"])
        self.assertEqual(len(set(keys)), 3)
        self.assertEqual(keys[0], "000-lug_1")
        self.assertIn("lug_1", keys[2])
        self.assertEqual(keys, [kit.safe_name(k) for k in keys])  # usable as file names as they are

    def test_the_speaker_count_is_only_stated_when_known(self):
        self.assertEqual(kit.speaker_count(["A", "A"], 0), 1)
        self.assertEqual(kit.speaker_count(["A", "B", "A"], 0), 2)
        self.assertEqual(kit.speaker_count([None, None], 0), 1)  # a source with one narrator
        self.assertIsNone(kit.speaker_count([None, None], 3))  # own recordings of unknown voices
        self.assertIsNone(kit.speaker_count(["A", None], 0))
        self.assertIsNone(kit.speaker_count([], 0))
        self.assertEqual(kit.speakers_phrase(1), ", one speaker")
        self.assertIn("2 speakers", kit.speakers_phrase(2))
        self.assertEqual(kit.speakers_phrase(None), "")

    def test_exact_resume_needs_the_optimizer_that_saved_it(self):
        self.assertEqual(kit.exact_resume(3, "adamw8bit", 3, "adamw8bit"), (True, ""))
        self.assertEqual(kit.exact_resume(2, "adamw8bit", 3, "adamw8bit"), (False, ""))  # stale: no note
        load, why = kit.exact_resume(3, "adamw8bit", 3, "adamw")
        self.assertFalse(load)
        self.assertIn("fresh optimizer", why)
        self.assertFalse(kit.exact_resume(3, None, 3, "adamw")[0])  # saved before this was recorded

    def test_a_smoke_plan_shrinks_large_batches_to_fit_its_steps(self):
        steps = kit.SMOKE_OPTIMIZER_STEPS
        big = kit.TrainPlan(ok=True, reason="", batch_size=8, grad_accum=1)
        small = kit.smoke_plan(big, 12)
        self.assertEqual((small.batch_size, small.grad_accum), (12 // steps, 1))
        self.assertGreaterEqual(12 // (small.batch_size * small.grad_accum), steps)
        self.assertEqual(kit.smoke_plan(big, 2).batch_size, 1)
        self.assertIsNone(kit.smoke_note(steps))
        self.assertIn("Only 2 training clip(s)", kit.smoke_note(2))

    def test_the_fallback_held_out_clip_does_not_depend_on_order(self):
        clips = [kit.Clip(f"c{i:02d}", "train", "S", 3.0, "x", f"/a/{i}.wav") for i in range(20)]
        bucket = "nonexistent"  # no clip hashes into it, so the fallback picks one
        train, first = kit.hold_out(clips, bucket=bucket)
        self.assertEqual((len(first), len(train)), (1, 19))
        self.assertEqual(kit.hold_out(list(reversed(clips)), bucket=bucket)[1], first)
        self.assertEqual(kit.hold_out(clips[7:] + clips[:7], bucket=bucket)[1], first)

    def test_rolling_back_forgets_the_epochs_whose_checkpoints_are_missing(self):
        state = kit.TrainingState("lug", "0.6b", "k", epochs_done=4, val_losses={"0": 2.0, "1": 1.5, "2": 1.2, "3": 1.4},
                                  best_epoch=2, updates=9, skipped_in_a_row=3, base_epochs=[0])
        kit.roll_back(state, 1)
        self.assertEqual((state.epochs_done, state.best_epoch, state.val_losses), (2, 1, {"0": 2.0, "1": 1.5}))
        self.assertEqual((state.updates, state.skipped_in_a_row, state.base_epochs), (9, 0, [0]))
        kit.roll_back(state, 0)  # back to a checkpoint of the base weights
        self.assertEqual((state.epochs_done, state.best_epoch, state.updates), (1, None, 0))
        kit.roll_back(state, None)
        self.assertEqual((state.epochs_done, state.base_epochs, state.val_losses, state.updates), (0, [], {}, 0))
        legacy = kit.TrainingState.from_json('{"language": "lug", "base": "0.6b", "key": "k", "epochs_done": 2}')
        kit.roll_back(legacy, None)
        self.assertIsNone(legacy.updates)  # still unknown, not zero

    def test_base_weight_checkpoints_are_kept_but_never_picked(self):
        state = kit.TrainingState("lug", "0.6b", "k")  # fp16 warm-up: no step has changed the weights
        self.assertEqual(kit.record_epoch(state, 0, 2.0, 1), (False, ""))  # the base model's loss
        self.assertEqual((state.base_epochs, state.best_epoch), ([0], None))
        kit.count_step(state, False)  # training now learns, its first loss above the base model's
        self.assertEqual(kit.record_epoch(state, 1, 2.2, 1), (False, ""))
        self.assertEqual((state.base_epochs, state.best_epoch), ([0], 1))
        self.assertEqual(kit.checkpoints_to_delete([0, 1], state.best_epoch, 1), [0])
        self.assertEqual(kit.pick_checkpoint([0, 1], state.best_epoch, "best", state.base_epochs), 1)
        self.assertEqual(kit.pick_checkpoint([0, 1], None, "latest", state.base_epochs), 1)
        with self.assertRaisesRegex(ValueError, "base model's weights"):
            kit.pick_checkpoint([0, 1], 1, "epoch-0", state.base_epochs)
        with self.assertRaisesRegex(ValueError, "No checkpoints yet"):
            kit.pick_checkpoint([0], None, "latest", [0])
        self.assertEqual(kit.resume_point([0], 1), 0)  # still there to resume from
        legacy = kit.TrainingState.from_json('{"language": "lug", "base": "0.6b", "key": "k"}')
        kit.record_epoch(legacy, 0, 2.0, 1)
        self.assertEqual((legacy.base_epochs, legacy.best_epoch), ([], 0))

    def test_pick_checkpoint(self):
        self.assertEqual(kit.pick_checkpoint([1, 3], 1, "best"), 1)
        self.assertEqual(kit.pick_checkpoint([1, 3], None, "best"), 3)
        self.assertEqual(kit.pick_checkpoint([1, 3], 0, "best"), 3)
        self.assertEqual(kit.pick_checkpoint([1, 3], 1, "latest"), 3)
        self.assertEqual(kit.pick_checkpoint([1, 3], 1, "epoch-3"), 3)
        for wanted in ("epoch-2", "epoch-x", "newest"):
            with self.assertRaises(ValueError):
                kit.pick_checkpoint([1, 3], 1, wanted)
        with self.assertRaises(ValueError):
            kit.pick_checkpoint([], None, "best")

    def test_time_budget(self):
        self.assertTrue(kit.time_for_another_epoch(10_000, 500, None))
        self.assertTrue(kit.time_for_another_epoch(0, None, 60))
        self.assertFalse(kit.time_for_another_epoch(60, None, 60))
        self.assertTrue(kit.time_for_another_epoch(100, 100, 210))
        self.assertFalse(kit.time_for_another_epoch(100, 100, 209))


class JudgeTest(unittest.TestCase):
    def test_without_a_recogniser(self):
        self.assertEqual(kit.judge([], [], asr_available=False).status, "no_asr")
        failed = kit.judge([], [], asr_available=False, asr_error="OSError: gated repo")
        self.assertEqual(failed.status, "no_asr")
        self.assertIn("gated repo", failed.summary)

    def test_nothing_scored(self):
        self.assertEqual(kit.judge([], [], asr_available=True).status, "fail")
        self.assertEqual(kit.judge([0.1], [0.1, 0.2], asr_available=True).status, "fail")

    def test_recogniser_that_cannot_read_real_speech(self):
        verdict = kit.judge([0.36] * 10, [0.36] * 10, asr_available=True)
        self.assertEqual(verdict.status, "asr_unusable")
        self.assertEqual(kit.judge([0.35] * 10, [0.35] * 10, asr_available=True).status, "pass")

    def test_pass_and_fail_by_ratio(self):
        real = [0.10] * 20
        self.assertEqual(kit.judge(real, [0.17] * 20, asr_available=True).status, "pass")  # limit 0.17
        verdict = kit.judge(real, [0.18] * 20, asr_available=True)
        self.assertEqual(verdict.status, "fail")
        self.assertEqual((verdict.real_cer, verdict.synth_cer, verdict.sentences), (0.1, 0.18, 20))

    def test_fail_on_too_many_broken_sentences(self):
        real = [0.05] * 20
        one_bad = [0.0] * 19 + [0.9]  # 5% broken: allowed
        two_bad = [0.0] * 18 + [0.9, 0.9]
        self.assertEqual(kit.judge(real, one_bad, asr_available=True).status, "pass")
        self.assertEqual(kit.judge(real, two_bad, asr_available=True).status, "fail")

    def test_blind_pairs(self):
        ids = [f"s{i}" for i in range(40)]
        sheet, key = kit.blind_pairs(ids, seed=3)
        self.assertEqual(kit.blind_pairs(ids, seed=3), (sheet, key))
        self.assertEqual([row["id"] for row in sheet], ids)
        self.assertTrue(all({row["a"], row["b"]} == {"real", "model"} for row in key))
        self.assertTrue(all("real" not in json.dumps(row) and "model" not in json.dumps(row) for row in sheet))
        self.assertGreater(sum(row["a"] == "real" for row in key), 5)
        self.assertGreater(sum(row["a"] == "model" for row in key), 5)
        sheet, _ = kit.blind_pairs(["own_Ekyalo kya Musa's"], seed=1)
        name = kit.safe_name("own_Ekyalo kya Musa's")
        self.assertEqual((sheet[0]["a"], sheet[0]["b"]), (f"{name}_a.wav", f"{name}_b.wav"))


class ManifestTest(unittest.TestCase):
    def manifest(self, smoke=False):
        verdict = kit.judge([0.1] * 4, [0.1] * 4, asr_available=True)
        state = kit.TrainingState("lug", "0.6b", "k", 5, {"4": 1.0}, 4, "done")
        report = {"train_hours": 2.5, "sentences_with_digits": {"train": 0}}
        return kit.build_manifest(kit.LANGUAGES["lug"], base="0.6b", data_report=report, state=state,
                                  verdict=verdict, checkpoint="epoch-4", smoke=smoke, created="2026-12-09T00:00:00Z")

    def test_manifest_records_licence_source_and_pins(self):
        manifest = self.manifest()
        self.assertEqual(manifest["data"]["licence"], kit.CC_BY_SA)
        self.assertEqual(manifest["data"]["sources"][0]["name"], "google/WaxalNLP (lug_tts)")
        self.assertEqual(manifest["app_code"], "lg")
        self.assertEqual(manifest["qwen_tts_commit"], kit.QWEN_TTS_COMMIT)
        self.assertEqual(manifest["text_normalisation"], kit.TEXT_NORMALISATION)
        self.assertEqual(manifest["evaluation"]["status"], "pass")
        json.dumps(manifest)

    def test_own_recordings_are_credited_as_ours_not_waxal(self):
        report = {"train_hours": 1.0, "sources": [kit.own_source("officer.csv", "", "")]}
        manifest = kit.build_manifest(kit.LANGUAGES["lug"], base="0.6b", data_report=report, state=None,
                                      verdict=None, checkpoint="epoch-0", smoke=False, created="now")
        self.assertEqual(manifest["data"]["licence"], kit.NOT_STATED)
        card = kit.model_card(manifest)
        self.assertNotIn("WaxalNLP", card)
        self.assertNotIn("share-alike", card)
        self.assertIn("own recordings (officer.csv)", card)
        self.assertIn("no stated licence", card)
        both = {"sources": [kit.hub_source(kit.LANGUAGES["lug"]), kit.own_source("o.csv", "CC-BY-4.0", "Officer Nakato")]}
        mixed = kit.build_manifest(kit.LANGUAGES["lug"], base="0.6b", data_report=both, state=None, verdict=None,
                                   checkpoint="epoch-0", smoke=False, created="now")
        self.assertEqual(mixed["data"]["licence"], "CC-BY-SA-4.0; CC-BY-4.0")
        card = kit.model_card(mixed)
        self.assertIn("Officer Nakato", card)
        self.assertIn("share-alike", card)
        self.assertNotIn("no stated licence", card)

    def test_model_card_credits_and_warns(self):
        card = kit.model_card(self.manifest())
        self.assertIn(kit.CC_BY_SA, card)
        self.assertIn("arXiv:2602.02734", card)
        self.assertIn("private", card)
        self.assertIn("Training sentences with digits: 0", card)
        self.assertNotIn("Smoke run", card)
        self.assertIn("Smoke run", kit.model_card(self.manifest(smoke=True)))


if __name__ == "__main__":
    unittest.main()
