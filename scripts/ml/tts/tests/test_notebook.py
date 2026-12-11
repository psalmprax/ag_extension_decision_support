"""The Colab/Kaggle notebook: valid, saved without outputs, calls steps that exist, and keeps
the Hugging Face token out of its output. Standard library only."""
import ast
import json
import re
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import run  # noqa: E402

NOTEBOOK = HERE.parent / "train_tts.ipynb"


class NotebookTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.notebook = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
        cls.code_cells = ["".join(c["source"]) for c in cls.notebook["cells"] if c["cell_type"] == "code"]
        cls.code = "\n".join(cls.code_cells)

    def test_is_nbformat_4_with_unique_cell_ids(self):
        self.assertEqual(self.notebook["nbformat"], 4)
        ids = [c["id"] for c in self.notebook["cells"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(self.notebook["metadata"]["kernelspec"]["name"], "python3")

    def test_saved_without_outputs(self):
        for cell in self.notebook["cells"]:
            if cell["cell_type"] == "code":
                self.assertEqual(cell["outputs"], [])
                self.assertIsNone(cell["execution_count"])

    def test_every_cell_is_plain_python(self):
        # No shell magics: the same cells must run on Colab, Kaggle and a plain Jupyter.
        for index, source in enumerate(self.code_cells):
            compile(source, f"cell {index}", "exec")

    def test_calls_only_steps_run_py_has(self):
        steps = set(run.parser()._subparsers._group_actions[0].choices)
        called = set(re.findall(r'step\("([a-z]+)"', self.code))
        self.assertEqual(called, steps)

    def test_kit_names_it_uses_exist(self):
        import tts_kit
        for module, prefix in ((run, "kit_run."), (tts_kit, "tts_kit.")):
            for name in set(re.findall(re.escape(prefix) + r"([A-Za-z_]+)", self.code)):
                self.assertTrue(hasattr(module, name), f"{prefix}{name}")

    def test_step_arguments_parse(self):
        settings = {"LANGUAGE": "lug", "BASE": "0.6b", "EPOCHS": 10, "SMOKE": True, "SPEAKER": "auto"}
        common = ["--language", "lug", "--smoke"]
        for argv in (["prepare", *common, "--speaker", "auto"],
                     ["train", *common, "--base", "0.6b", "--epochs", "10", "--time-budget-minutes", "600"],
                     ["train", *common, "--base", "0.6b", "--plan-only"],
                     ["evaluate", *common, "--base", "0.6b"],
                     ["publish", *common, "--base", "0.6b", "--repo-id", "me/voice"]):
            run.parser().parse_args(argv)
        tree = ast.parse(self.code_cells[0])
        assigned = {t.id for node in ast.walk(tree) if isinstance(node, ast.Assign) for t in node.targets
                    if isinstance(t, ast.Name)}
        self.assertTrue(set(settings) <= assigned)

    def test_the_time_budget_is_passed_when_set_even_to_zero(self):
        cell = next(c for c in self.code_cells if 'step("train", *train_args)' in c)
        for budget, expected in ((None, None), (0, 0), (30, 30)):
            calls = []
            namespace = {"COMMON": ["--language", "lug"], "BASE": "0.6b", "EPOCHS": 10, "SMOKE": False,
                         "TIME_BUDGET_MINUTES": budget, "step": lambda *args: calls.append([str(a) for a in args])}
            exec(compile(cell, "train cell", "exec"), namespace)  # noqa: S102 - the notebook's own cell
            self.assertEqual(len(calls), 1)
            parsed = run.parser().parse_args(calls[0])
            self.assertEqual(parsed.time_budget_minutes, expected, budget)

    def test_a_smoke_run_trains_twice_to_check_resuming(self):
        cell = next(c for c in self.code_cells if 'step("train", *train_args)' in c)
        self.assertEqual(cell.count('step("train", *train_args)'), 2)
        self.assertIn("if SMOKE:", cell)

    def test_starts_with_a_smoke_run_and_fetches_the_kit_from_this_repo(self):
        self.assertIn("SMOKE = True", self.code_cells[0])
        self.assertIn('KIT_REPO = "https://github.com/psalmprax/ag_extension_decision_support"', self.code)
        self.assertIn('"sparse-checkout", "set", "scripts/ml/tts"', self.code)

    def test_token_is_read_from_the_platform_store_and_never_printed(self):
        self.assertIn("userdata.get(name)", self.code)
        self.assertIn("UserSecretsClient().get_secret(name)", self.code)
        for line in self.code.splitlines():
            if "print(" in line:
                self.assertNotRegex(line, r"hf_token|HF_TOKEN\"\]|environ\[")
        self.assertIn("del hf_token", self.code)


if __name__ == "__main__":
    unittest.main()
