"""Put a training run's output where the app reads it, or record why it was not installed.

Reads the run's out/ folder (plant-disease.onnx, manifest.json, MODEL_CARD.md) and updates
ag-extension-dashboard/src/frontend/models. A model that meets the field gate replaces the
listed model; one that does not leaves the folder's model alone and is recorded as
lastCandidate, which the app shows as the reason no disease model runs. The same gate is
checked again in the app (src/services/edgeModelManifest.ts, FIELD_EVALUATION_FLOOR).

A model trained with opt-in data whose rights are not verified (manifest "unverifiedData") is not
installed unless --allow-unverified-data is given, after someone has signed off on that data.

Usage: python scripts/ml/install_disease_model.py out ag-extension-dashboard/src/frontend/models [--allow-unverified-data]
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path

# Keep in step with FIELD_EVALUATION_FLOOR in edgeModelManifest.ts.
FLOOR = {"images": 300, "top3Accuracy": 0.7, "cropTop1Accuracy": 0.6}


def passes(evaluation: dict) -> bool:
    return (
        not evaluation.get("smoke")
        and evaluation.get("images", 0) >= FLOOR["images"]
        and evaluation.get("top3Accuracy", 0) >= FLOOR["top3Accuracy"]
        and evaluation.get("cropTop1Accuracy", 0) >= FLOOR["cropTop1Accuracy"]
    )


def main(out: Path, models: Path, allow_unverified_data: bool = False) -> int:
    entry = json.loads((out / "manifest.json").read_text())["models"][0]
    if entry.get("unverifiedData") and not allow_unverified_data:
        print(f"{entry['name']}: not installed: trained with data whose rights are not verified "
              f"({', '.join(entry['unverifiedData'])}). Add --allow-unverified-data only after signing off on it.")
        return 1
    evaluation = entry["fieldEvaluation"]
    manifest_path = models / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"models": []}
    if passes(evaluation):
        shutil.copyfile(out / entry["file"], models / entry["file"])
        shutil.copyfile(out / "MODEL_CARD.md", models / "MODEL_CARD.md")
        # The app loads the model at an address that carries this, so phones that keep the
        # last model for 30 days download a new one instead of mixing it with new labels.
        entry["sha256"] = hashlib.sha256((models / entry["file"]).read_bytes()).hexdigest()
        manifest = {"models": [entry]}
        verdict = "installed"
    else:
        manifest["lastCandidate"] = {"name": entry["name"], "fieldEvaluation": evaluation}
        verdict = "not installed: below the field gate"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{entry['name']}: {verdict} (top-3 {evaluation['top3Accuracy']:.1%}, crop top-1 {evaluation['cropTop1Accuracy']:.1%}, {evaluation['images']} photos)")
    return 0


if __name__ == "__main__":
    flags = [arg for arg in sys.argv[1:] if arg.startswith("--")]
    paths = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    if len(paths) != 2 or set(flags) - {"--allow-unverified-data"}:
        sys.exit(__doc__)
    sys.exit(main(Path(paths[0]), Path(paths[1]), "--allow-unverified-data" in flags))
