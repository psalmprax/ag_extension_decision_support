#!/usr/bin/env python3
"""
GPExts voice training kit: fine-tune Qwen3-TTS on studio recordings of one language, on a
free Colab or Kaggle GPU (train_tts.ipynb runs these steps) or any machine with a GPU.

  python scripts/ml/tts/run.py setup                            # Qwen3-TTS at the pinned commit + packages
  python scripts/ml/tts/run.py prepare  --language lug           # download, clean, choose one voice
  python scripts/ml/tts/run.py train    --language lug --base 0.6b
  python scripts/ml/tts/run.py evaluate --language lug --base 0.6b
  python scripts/ml/tts/run.py publish  --language lug --base 0.6b [--repo-id you/name]

Every step can be stopped and run again: prepare rewrites its folder, train resumes from the
last saved epoch, evaluate and publish read what train saved. --smoke runs each step on a
handful of clips to check the pipeline; its model is not a usable voice.

`train --plan-only --gpu "Tesla T4,7.5,15"` prints how a GPU would be used, without one.

The training loop is adapted from QwenLM/Qwen3-TTS finetuning/sft_12hz.py (Apache-2.0) at the
commit in tts_kit.QWEN_TTS_COMMIT. Changes: text embeddings pass through the model's text
projection as at inference, float16 training on float32 weights for GPUs without bfloat16, an optional 8-bit optimizer, SDPA attention, validation loss per epoch,
checkpoints without the base model's unchanged files, resuming, and a time budget.
"""
from __future__ import annotations

import argparse
import collections
import csv
import dataclasses
import glob
import hashlib
import itertools
import json
import math
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, NamedTuple, Optional, Union

sys.path.insert(0, str(Path(__file__).resolve().parent))

import tts_kit as kit  # noqa: E402


def log(message: str) -> None:
    print(message, flush=True)


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ----------------------------------------------------------------------------------------------
# Folders
# ----------------------------------------------------------------------------------------------

def resolve_dirs(args: argparse.Namespace) -> kit.Dirs:
    platform = kit.detect_platform(os.environ, os.path.exists)
    dirs = kit.default_dirs(platform, drive_mounted=os.path.isdir("/content/drive/MyDrive"),
                            kaggle_run_type=os.environ.get("KAGGLE_KERNEL_RUN_TYPE", ""),
                            cwd=os.getcwd())
    work = args.work_dir or dirs.work
    save = args.save_dir or dirs.save
    return kit.Dirs(work, save, dirs.persistent if not args.save_dir else True, dirs.note)


def data_dir(dirs: kit.Dirs, code: str, smoke: bool) -> Path:
    return Path(dirs.work) / "data" / (code + ("-smoke" if smoke else ""))


def read_jsonl(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def write_jsonl(path: Path, rows: list[dict]) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(path)


def positive_float(text: str) -> float:
    """argparse type: a finite number above zero (a learning rate of 0 or NaN trains nothing)."""
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a number") from None
    if not (math.isfinite(value) and value > 0):
        raise argparse.ArgumentTypeError(f"must be a finite number above 0, not {text}")
    return value


def write_text_atomic(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def write_json(path: Path, value: object) -> None:
    write_text_atomic(path, json.dumps(value, indent=2, ensure_ascii=False))


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


# ----------------------------------------------------------------------------------------------
# prepare
# ----------------------------------------------------------------------------------------------

class RawRow(NamedTuple):
    id: str
    role: str
    speaker: Optional[str]
    text: str
    audio: Union[bytes, str]


# Smoke training clips: enough for kit.SMOKE_OPTIMIZER_STEPS optimizer steps per epoch at the
# default effective batch of 8, so the float16 scaler's warm-up (up to 7 skips) cannot use up
# the smoke run's steps.
SMOKE_CLIPS = {"train": 32, "validation": 4, "test": 4}


def local_rows(csv_path: Path, speaker: str = "own") -> Iterator[RawRow]:
    """Our own recordings: a CSV with columns audio,text (and optionally id, speaker); audio
    paths are relative to the CSV. Split into train/validation/test by a hash of the id."""
    with csv_path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    missing = {"audio", "text"} - set(rows[0].keys() if rows else set())
    if missing:
        raise SystemExit(f"{csv_path} needs columns audio and text (missing: {sorted(missing)}).")
    ids = [(row.get("id") or Path(row["audio"]).stem) for row in rows]
    roles = kit.split_own_recordings(ids)
    for clip_id, row in zip(ids, rows):
        audio = (csv_path.parent / row["audio"]).resolve()
        yield RawRow(f"own_{clip_id}", roles[clip_id], row.get("speaker") or speaker, row["text"], str(audio))


def pinned_revision(dirs: kit.Dirs, code: str, smoke: bool, latest: bool) -> str:
    """The dataset version an earlier prepare used (kept in the save folder), so a new session
    prepares the same clips and training can continue; --latest-data takes the newest."""
    relative = f"data/{code}{'-smoke' if smoke else ''}/data_report.json"
    places = [Path(dirs.save) / relative]
    if kit.detect_platform(os.environ, os.path.exists) == "kaggle":
        places += [Path(p) for p in kit.kaggle_earlier_outputs(relative, glob.glob)]
    reports = [p for p in places if p.exists()]
    if latest or not reports:
        return ""
    revision = json.loads(reports[0].read_text(encoding="utf-8")).get("source_revision") or ""
    if revision:
        log(f"Using the dataset version of the earlier run ({revision[:8]}); --latest-data takes the newest.")
    return revision


def dataset_revision(lang: kit.Language) -> str:
    """The dataset's current commit, so every split of a run reads the same version."""
    from huggingface_hub import HfApi

    return HfApi().dataset_info(lang.source.repo).sha


def hub_rows(lang: kit.Language, role: str, revision: str) -> Iterator[RawRow]:
    from datasets import Audio, load_dataset

    src = lang.source
    config = src.config.format(code=lang.code)
    log(f"Reading {src.repo}@{revision[:8]} ({config}, {src.splits[role]}) ...")
    ds = load_dataset(src.repo, config, split=src.splits[role], streaming=True, revision=revision)
    ds = ds.cast_column(src.audio_column, Audio(decode=False))
    for index, row in enumerate(ds):
        audio = row[src.audio_column] or {}
        data = audio.get("bytes") or audio.get("path")
        if not data:
            continue
        speaker = str(row[src.speaker_column]) if src.speaker_column and row.get(src.speaker_column) is not None else None
        clip_id = str(row.get("id") or f"{lang.code}_{role}_{index}")
        yield RawRow(clip_id, role, speaker, row.get(src.text_column) or "", data)


def cmd_prepare(args: argparse.Namespace) -> int:
    import audio_prep

    lang = kit.LANGUAGES[args.language]
    dirs = resolve_dirs(args)
    out = data_dir(dirs, lang.code, args.smoke)
    if out.exists():
        shutil.rmtree(out)
    for role in ("train", "validation", "test"):
        (out / "wavs" / role).mkdir(parents=True, exist_ok=True)
    max_hours = args.max_hours if args.max_hours is not None else lang.max_hours
    rules = kit.ClipRules()
    skipped: collections.Counter[str] = collections.Counter()
    rates: collections.Counter[int] = collections.Counter()
    clips: dict[str, list[kit.Clip]] = {"train": [], "validation": [], "test": []}
    train_seconds = 0.0

    named = args.speaker not in ("auto", "all")
    speakers_seen: set[str] = set()
    used_names: dict[str, set[str]] = collections.defaultdict(set)  # file names taken, per split

    def take(row: RawRow, role: str, extra: bool = False) -> None:
        nonlocal train_seconds
        if role == "train" and not extra and row.speaker is not None:
            speakers_seen.add(row.speaker)
        if named and role == "train" and not extra and row.speaker is not None and row.speaker != args.speaker:
            skipped["another speaker"] += 1
            return
        text = kit.clean_text(row.text)
        try:
            samples, rate = audio_prep.read_audio(row.audio)
        except Exception as error:  # A damaged file is skipped and counted, never fatal.
            skipped[f"unreadable audio ({type(error).__name__})"] += 1
            return
        rates[rate] += 1
        prepared = audio_prep.prepare_clip(samples, rate, kit.SAMPLE_RATE)
        secs = audio_prep.seconds(prepared, kit.SAMPLE_RATE)
        problem = kit.clip_problem(text, secs, rules)
        if problem:
            skipped[problem] += 1
            return
        path = out / "wavs" / role / kit.unique_wav_name(kit.safe_name(row.id), used_names[role])
        audio_prep.write_wav(str(path), prepared, kit.SAMPLE_RATE)
        clips[role].append(kit.Clip(row.id, role, row.speaker, secs, text, str(path)))
        if role == "train":
            train_seconds += secs

    def full(role: str) -> bool:
        if args.smoke and len(clips[role]) >= SMOKE_CLIPS[role]:
            return True
        return role == "train" and max_hours is not None and train_seconds >= max_hours * 3600

    revision = ""
    if args.source.startswith("local:"):
        for row in local_rows(Path(args.source[len("local:"):])):
            if not full(row.role):
                take(row, row.role)
    elif args.source == "hub":
        revision = pinned_revision(dirs, lang.code, args.smoke, args.latest_data) or dataset_revision(lang)
        for role in ("train", "validation", "test"):
            for row in hub_rows(lang, role, revision):
                if full(role):
                    break
                take(row, role)
    else:
        raise SystemExit("--source is 'hub' or 'local:PATH.csv'")
    extra_ids: set[str] = set()
    for extra_csv in args.extra or []:
        for row in local_rows(Path(extra_csv.removeprefix("local:"))):
            row = row._replace(id=f"extra_{row.id}", role="train")
            take(row, "train", extra=True)
            extra_ids.add(row.id)
    extra = sum(1 for c in clips["train"] if c.id in extra_ids)

    if named and not any(c.speaker == args.speaker for c in clips["train"]):
        raise SystemExit(f"Speaker {args.speaker!r} has no usable training clips; speakers: {sorted(speakers_seen)}")
    if not clips["train"]:
        raise SystemExit(f"No usable training clips (skipped: {dict(skipped)}).")
    try:
        choice = kit.choose_speaker([c for c in clips["train"] if c.id not in extra_ids] or clips["train"],
                                    args.speaker)
    except ValueError as error:
        raise SystemExit(str(error)) from error
    notes: list[str] = [choice.reason]
    if extra:
        notes.append(f"{extra} of our own recordings added to training: if they are another voice, "
                     "the model will blend the voices.")
    kept: dict[str, list[kit.Clip]] = {}
    kept["train"] = [c for c in clips["train"] if kit.keeps(choice, c) or c.id in extra_ids]
    train_texts = [c.text for c in kept["train"]]
    overlap: dict[str, int] = {}
    for role in ("validation", "test"):
        same_voice = [c for c in clips[role] if kit.keeps(choice, c)]
        if not same_voice:
            # Other voices would mislead both: validation loss rises on them as this voice is
            # learnt, and listeners would tell the model from a real recording by the voice.
            ours = [c for c in kept["train"] if c.id not in extra_ids]
            remaining, same_voice = kit.hold_out(ours, bucket=role)
            kept["train"] = remaining + [c for c in kept["train"] if c.id in extra_ids]
            train_texts = [c.text for c in kept["train"]]
            notes.append(f"No {role} clips of this voice: {len(same_voice)} of its training clips held out.")
        kept[role], overlap[role] = kit.drop_overlap(same_voice, train_texts)
    keep_paths = {c.path for role_clips in kept.values() for c in role_clips}  # Held-out clips moved role.
    for role_clips in clips.values():
        for clip in role_clips:
            if clip.path not in keep_paths:
                Path(clip.path).unlink(missing_ok=True)

    ref = kit.choose_reference([c for c in kept["train"] if c.id not in extra_ids] or kept["train"])
    ref_path = out / "ref.wav"
    shutil.copyfile(ref.path, ref_path)
    for role, role_clips in kept.items():
        # audio_sha: re-recording a clip under the same name and text still changes the file,
        # so its speech codes are re-encoded and an old run is not resumed on new audio.
        write_jsonl(out / f"{role}_raw.jsonl",
                    [{**kit.qwen_raw_line(c.path, c.text, str(ref_path)), "id": c.id,
                      "audio_sha": file_hash(Path(c.path))} for c in role_clips])
    sources = [kit.hub_source(lang)] if args.source == "hub" else \
        [kit.own_source(args.source[len("local:"):], args.own_licence, args.own_attribution)]
    sources += [kit.own_source(e.removeprefix("local:"), args.own_licence, args.own_attribution)
                for e in args.extra or []]
    report = {
        "language": lang.code,
        "source": args.source if args.source != "hub" else lang.source.repo,
        "sources": sources,
        "source_revision": revision if args.source == "hub" else None,
        "licence": "; ".join(dict.fromkeys(s["licence"] for s in sources)),
        "speaker": choice.speaker,
        "speakers": kit.speaker_count([c.speaker for c in kept["train"]], extra),
        "notes": notes,
        "reference_clip": ref.id,
        "clips": {role: len(v) for role, v in kept.items()},
        "hours": {role: round(sum(c.seconds for c in v) / 3600, 3) for role, v in kept.items()},
        "train_hours": round(sum(c.seconds for c in kept["train"]) / 3600, 3),
        "sentences_with_digits": {role: sum(1 for c in v if any(ch.isdigit() for ch in c.text))
                                  for role, v in kept.items()},
        "skipped": dict(skipped),
        "dropped_as_seen_in_training": overlap,
        "source_sample_rates": {str(k): v for k, v in sorted(rates.items())},
        "own_recordings": extra,
        "smoke": args.smoke,
        "created": now(),
    }
    low_rates = [r for r in rates if r < 22_050]
    if low_rates:
        report["notes"].append(f"Some source audio is sampled at {sorted(low_rates)} Hz: the voice cannot "
                               "sound brighter than its recordings.")
    write_json(out / "data_report.json", report)
    try:
        kept_report = Path(dirs.save) / "data" / out.name
        kept_report.mkdir(parents=True, exist_ok=True)
        write_json(kept_report / "data_report.json", report)
    except OSError as error:
        log(f"Could not keep the data report in {dirs.save} ({error}); the next session may read a newer dataset.")
    log(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


# ----------------------------------------------------------------------------------------------
# GPU, Qwen3-TTS checkout, model files and where runs are kept
# ----------------------------------------------------------------------------------------------

def detect_gpus() -> list[kit.Gpu]:
    import torch

    if not torch.cuda.is_available():
        return []
    gpus = []
    for index in range(torch.cuda.device_count()):
        props = torch.cuda.get_device_properties(index)
        gpus.append(kit.Gpu(props.name, (props.major, props.minor), props.total_memory / kit.GIB))
    return gpus


def ensure_qwen_checkout(dirs: kit.Dirs) -> Path:
    """The upstream fine-tuning data loader, at the pinned commit."""
    checkout = Path(dirs.work) / "Qwen3-TTS"

    def head() -> str:
        return subprocess.run(["git", "-C", str(checkout), "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=False).stdout.strip()
    if not checkout.exists():
        subprocess.run(["git", "clone", "--quiet", "--filter=blob:none", kit.QWEN_TTS_REPO, str(checkout)], check=True)
    if head() != kit.QWEN_TTS_COMMIT:
        subprocess.run(["git", "-C", str(checkout), "fetch", "--quiet", "origin", kit.QWEN_TTS_COMMIT], check=False)
        subprocess.run(["git", "-C", str(checkout), "checkout", "--quiet", kit.QWEN_TTS_COMMIT], check=True)
    return checkout


def kit_commit() -> str:
    result = subprocess.run(["git", "-C", str(Path(__file__).resolve().parent), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=False)
    return result.stdout.strip() or "unknown"


def base_snapshot(base: str) -> Path:
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(kit.BASE_MODELS[base].repo))


def checkpoint_epochs(run: Path) -> list[int]:
    found = []
    for child in (run / "checkpoints").glob("epoch-*"):
        number = child.name.split("-", 1)[1]
        if number.isdigit() and (child / "model.safetensors").exists():
            found.append(int(number))
    return sorted(found)


def checkpoint_stamp(checkpoint: Path) -> str:
    """Which save of a checkpoint this is: a later run's epoch-3 is not this run's epoch-3."""
    info = checkpoint / "checkpoint.json"
    return info.read_text(encoding="utf-8") if info.exists() else ""


def assemble(base_dir: Path, checkpoint: Path, out: Path) -> Path:
    """A loadable model folder: the base model's files (its speech tokenizer included) with the
    checkpoint's weights and config at the top level."""
    marker = out / ".assembled-from"
    stamp = f"{checkpoint.resolve()}\n{checkpoint_stamp(checkpoint)}"
    if marker.exists() and marker.read_text(encoding="utf-8") == stamp:
        return out
    if out.exists():
        shutil.rmtree(out)
    top = str(base_dir)

    def replaced(folder: str, names: list[str]) -> set[str]:
        if os.path.abspath(folder) == os.path.abspath(top):
            return {n for n in names if n in ("model.safetensors", "config.json", ".cache")}
        return set()

    shutil.copytree(base_dir, out, ignore=replaced)
    for name in ("model.safetensors", "config.json"):
        shutil.copyfile(checkpoint / name, out / name)
    marker.write_text(stamp, encoding="utf-8")
    return out


def run_dirs(dirs: kit.Dirs, code: str, base: str, smoke: bool) -> tuple[Path, Path]:
    """(local, saved): training writes every epoch to the fast local disk; the saved folder
    (Drive on Colab, /kaggle/working on Kaggle) gets a copy every few epochs and at the end."""
    name = kit.run_name(code, base, smoke)
    return Path(dirs.work) / "runs" / name, Path(dirs.save) / "runs" / name


def read_state(run: Path) -> Optional[kit.TrainingState]:
    path = run / "training_state.json"
    return kit.TrainingState.from_json(path.read_text(encoding="utf-8")) if path.exists() else None


def current_recipe_runs(runs: list[Path]) -> list[Path]:
    """Earlier Kaggle outputs trained by the current recipe: an older one cannot be continued, and
    picked for going furthest it would be restored, and refused, every session. (The saved run is
    never skipped: a fresh start must not overwrite the only copy of an old run unseen.)"""
    return [run for run in runs if (state := read_state(run)) is None or state.recipe == kit.TRAINING_RECIPE]


def earlier_runs(name: str) -> list[Path]:
    if kit.detect_platform(os.environ, os.path.exists) != "kaggle":
        return []
    return [Path(p) for p in kit.kaggle_previous_runs(name, glob.glob)]


# The data report training read, the log, then the state: the state goes last, it marks a copy complete.
RUN_FILES = ("data_report.json", "training_log.csv", "training_state.json")


def copy_file_atomic(source: Path, target: Path) -> None:
    """A file that is either the old version or the new one, never half written."""
    partial = target.with_name(target.name + ".partial")
    shutil.copyfile(source, partial)
    partial.replace(target)
RESUME = "resume"  # accelerate's save_state: float32 weights, optimizer, scaler; with resume/epochs.txt


def resume_epochs(run: Path) -> Optional[int]:
    marker = run / RESUME / "epochs.txt"
    return int(marker.read_text()) if marker.exists() else None


def resume_optimizer(run: Path) -> Optional[str]:
    marker = run / RESUME / "optimizer.txt"
    return marker.read_text().strip() if marker.exists() else None


def restore(local: Path, sources: list[Path]) -> None:
    """Bring the run that went furthest (saved folder, or an earlier Kaggle version's output)
    into the local folder, so training, evaluation and publishing continue from it."""
    if read_state(local) is not None:
        return  # The local folder is this session's working copy: never older than what it saved.
    chosen = kit.pick_resume_source([(str(s), read_state(s)) for s in sources])
    if chosen is None:
        return
    source = Path(chosen)
    log(f"Continuing from {source} (epoch {read_state(source).epochs_done}).")
    shutil.rmtree(local / "checkpoints", ignore_errors=True)
    shutil.rmtree(local / RESUME, ignore_errors=True)
    local.mkdir(parents=True, exist_ok=True)
    # Weights first and the state last: if a copy fails, there is no local state, so the next
    # run restores again instead of trusting a half-copied folder.
    if (source / "checkpoints").exists():
        shutil.copytree(source / "checkpoints", local / "checkpoints")
    if resume_epochs(source) is not None:
        shutil.copytree(source / RESUME, local / RESUME)
    for name in RUN_FILES:
        if (source / name).exists():
            copy_file_atomic(source / name, local / name)


def persist(local: Path, saved: Path, keep: set[int], with_resume: bool = False) -> bool:
    """Copy the kept checkpoints and the run's state to the saved folder. A failure (a full
    Google Drive, most often) is reported, not fatal: the local copies are still there."""
    try:
        (saved / "checkpoints").mkdir(parents=True, exist_ok=True)
        for epoch in sorted(keep):
            source = local / "checkpoints" / f"epoch-{epoch}"
            target = saved / "checkpoints" / f"epoch-{epoch}"
            if target.exists() and checkpoint_stamp(target) == checkpoint_stamp(source):
                continue
            partial = target.with_name(target.name + ".partial")
            shutil.rmtree(partial, ignore_errors=True)
            shutil.copytree(source, partial)
            shutil.rmtree(target, ignore_errors=True)
            partial.rename(target)
        if with_resume and resume_epochs(local) is not None and resume_epochs(local) != resume_epochs(saved):
            shutil.rmtree(saved / RESUME, ignore_errors=True)
            shutil.copytree(local / RESUME, saved / RESUME)
        # The state is written only once its checkpoints are there, and older checkpoints are
        # pruned only after it: a save cut off at any point leaves a state whose own checkpoint
        # exists (train continues from kit.resume_point, never from a newer stray copy).
        for name in RUN_FILES:
            if (local / name).exists():
                copy_file_atomic(local / name, saved / name)
        for epoch in checkpoint_epochs(saved):
            if epoch not in keep:
                shutil.rmtree(saved / "checkpoints" / f"epoch-{epoch}")
        if resume_epochs(saved) is not None and resume_epochs(saved) != resume_epochs(local):
            shutil.rmtree(saved / RESUME)  # Stale: it belongs to an earlier stop.
    except OSError as error:
        log(f"Could not save checkpoints to {saved} ({error}). Training goes on, and they are still in "
            f"{local}. On Google Drive the quota may be full: replaced checkpoints sit in Drive's trash "
            "until it is emptied.")
        return False
    log(f"Saved epochs {sorted(keep)} to {saved}.")
    return True


def final_copy_check(saved_ok: bool, stopping: bool, local: Path, saved: Path) -> None:
    """A failed copy while training goes on is retried at the next save; a failed copy as
    training stops fails the step, since a new session will not have this one's disk."""
    if stopping and not saved_ok:
        raise SystemExit(f"Training stopped, but its checkpoints could not be copied to {saved}; they are "
                         f"only in {local}, which a new session will not have. Free space there (on Google "
                         "Drive, empty its trash) and run train again in this session, before it ends: it "
                         "copies the run first, before any more training.")


def save_if_behind(local: Path, saved: Path, with_resume: bool) -> None:
    """A run whose last copy failed (a full Drive) is copied now, before any more training.
    `with_resume` is the platform's choice (kit.keep_resume_state), as for every other copy."""
    mine, kept = read_state(local), read_state(saved)
    if mine is None or (kept is not None and kept.to_json() == mine.to_json()):
        return
    if kept is not None and (kept.key != mine.key or kept.epochs_done > mine.epochs_done):
        raise SystemExit(f"{saved} holds a different or further run than {local} (epoch {kept.epochs_done} against "
                         f"{mine.epochs_done}); not overwriting it. If {local} is the run to keep, remove {saved} or "
                         f"pick another --save-dir; otherwise remove {local}.")
    if not persist(local, saved, set(checkpoint_epochs(local)), with_resume=with_resume):
        raise SystemExit(f"Copying the run to {saved} still fails; free space there and run train again.")


def forget_saved_run(saved: Path) -> None:
    """--fresh: the saved run is replaced, so it cannot be picked up again by mistake."""
    try:
        for name in RUN_FILES:
            (saved / name).unlink(missing_ok=True)
        shutil.rmtree(saved / "checkpoints", ignore_errors=True)
        shutil.rmtree(saved / RESUME, ignore_errors=True)
    except OSError as error:
        log(f"Could not clear the earlier run in {saved} ({error}); remove it by hand before resuming.")


# ----------------------------------------------------------------------------------------------
# setup
# ----------------------------------------------------------------------------------------------

def cmd_setup(args: argparse.Namespace) -> int:
    """Install Qwen3-TTS from the pinned checkout and the kit's packages into this Python."""
    dirs = resolve_dirs(args)
    Path(dirs.work).mkdir(parents=True, exist_ok=True)
    checkout = ensure_qwen_checkout(dirs)
    requirements = Path(__file__).with_name("requirements.txt")
    subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", str(checkout), "-r", str(requirements)],
                   check=True)
    log(json.dumps({"work_dir": dirs.work, "save_dir": dirs.save, "kept_after_session": dirs.persistent,
                    "note": dirs.note, "qwen_tts_commit": kit.QWEN_TTS_COMMIT}, indent=2))
    return 0


# ----------------------------------------------------------------------------------------------
# train
# ----------------------------------------------------------------------------------------------

def encode_codes(raw: Path, out: Path, ref_path: Path) -> None:
    """Turn each clip into the 12 Hz speech codes the model learns to produce."""
    import torch
    from qwen_tts import Qwen3TTSTokenizer

    stamp = out.with_suffix(".source")
    if out.exists() and stamp.exists() and stamp.read_text() == file_hash(raw):
        log(f"Reusing {out.name} (same clips as last time).")
        return
    rows = read_jsonl(raw)
    tokenizer = Qwen3TTSTokenizer.from_pretrained(kit.TOKENIZER_MODEL, device_map="cuda:0")
    encoded = []
    for start in range(0, len(rows), 16):
        batch = rows[start:start + 16]
        result = tokenizer.encode([row["audio"] for row in batch])
        for row, codes in zip(batch, result.audio_codes):
            encoded.append({**row, "ref_audio": str(ref_path), "audio_codes": codes.cpu().tolist()})
        log(f"Encoded {min(start + 16, len(rows))}/{len(rows)} clips of {raw.name}")
    write_jsonl(out, encoded)
    stamp.write_text(file_hash(raw))
    del tokenizer
    torch.cuda.empty_cache()


def cross_entropy(logits, targets):  # noqa: ANN001 - torch types are imported lazily
    """Mean cross-entropy where logits[..., i, :] scores targets[..., i]; -100 is ignored. The
    targets are already aligned: nothing is shifted here."""
    import torch

    return torch.nn.functional.cross_entropy(logits.float().reshape(-1, logits.shape[-1]),
                                             targets.reshape(-1).to(logits.device), ignore_index=-100)


def forward_loss(model, batch, holder: dict):  # noqa: ANN001 - torch types are imported lazily
    """Loss for one batch: talker loss + 0.3 x code-predictor loss, as in the upstream recipe
    (finetuning/sft_12hz.py at QWEN_TTS_COMMIT), with three corrections that make training match
    how the model speaks:

    - Text embeddings go through talker.text_projection, as at inference. Upstream adds them
      unprojected, which cannot work on the 0.6b model (2048-wide text, 1024-wide talker).
    - Each loss is computed here on aligned targets. Upstream passes pre-shifted labels to the
      model, whose loss (transformers' ForCausalLMLoss) shifts them again, so the talker learnt
      the frame two ahead and the code predictor the group two ahead.
    - The code predictor gets the hidden state of the position that predicts a frame (the one
      before it; the codec BOS for the first frame), as at inference. Upstream gives it the
      frame's own position, whose input already holds all 16 of the frame's codes."""
    speaker_embedding = model.speaker_encoder(batch["ref_mels"].to(model.device).to(model.dtype)).detach()
    if holder.get("speaker") is None:
        holder["speaker"] = speaker_embedding[:1].float().cpu()
    input_ids = batch["input_ids"]
    codec_ids = batch["codec_ids"]
    codec_mask = batch["codec_mask"]
    text_embedding = model.talker.text_projection(model.talker.model.text_embedding(input_ids[:, :, 0]))
    text_embedding = text_embedding * batch["text_embedding_mask"]
    codec_embedding = model.talker.model.codec_embedding(input_ids[:, :, 1]) * batch["codec_embedding_mask"]
    codec_embedding[:, 6, :] = speaker_embedding
    embeddings = text_embedding + codec_embedding
    for i in range(1, 16):
        group = model.talker.code_predictor.get_input_embeddings()[i - 1](codec_ids[:, :, i])
        embeddings = embeddings + group * codec_mask.unsqueeze(-1)
    outputs = model.talker(
        inputs_embeds=embeddings[:, :-1, :],
        attention_mask=batch["attention_mask"][:, :-1],
        output_hidden_states=True,
    )
    # Position p's logits predict the code at p + 1: the codec BOS predicts the first frame.
    talker_loss = cross_entropy(outputs.logits, batch["codec_0_labels"][:, 1:])
    hidden = outputs.hidden_states[0][-1]
    frames = codec_ids[codec_mask]  # (frames, 16), in order
    # The hidden state one position before each frame: codec_mask shifted left by one.
    sub_logits, _ = model.talker.forward_sub_talker_finetune(frames, hidden[codec_mask[:, 1:]])
    sub_loss = cross_entropy(sub_logits, frames[:, 1:])  # logits[:, j] score group j + 1
    return talker_loss + 0.3 * sub_loss


def save_checkpoint(model, base_dir: Path, out: Path, speaker: str, speaker_embedding, epoch: int,
                    val_loss: float) -> None:
    import torch
    from safetensors.torch import save_file

    out.mkdir(parents=True, exist_ok=True)
    base_config = json.loads((base_dir / "config.json").read_text(encoding="utf-8"))
    write_json(out / "config.json", kit.checkpoint_config(base_config, speaker))
    weights = {}
    for name, tensor in model.state_dict().items():
        if name.startswith("speaker_encoder"):
            continue  # The fine-tuned voice lives in the codec embedding; the base keeps its encoder.
        tensor = tensor.detach().to("cpu")
        weights[name] = (tensor.to(torch.bfloat16) if tensor.is_floating_point() else tensor).contiguous()
    table = weights["talker.model.codec_embedding.weight"]
    table[kit.SPEAKER_TOKEN_ID] = speaker_embedding[0].to(table.dtype)
    save_file(weights, str(out / "model.safetensors.tmp"))
    (out / "model.safetensors.tmp").replace(out / "model.safetensors")
    write_json(out / "checkpoint.json", {"epoch": epoch, "val_loss": val_loss, "saved": now()})


def make_optimizer(plan: kit.TrainPlan, params, lr: float):  # noqa: ANN001
    import torch

    if plan.optimizer == "adamw8bit":
        try:
            import bitsandbytes as bnb
        except ImportError as error:
            raise SystemExit("The 8-bit optimizer needs bitsandbytes: pip install bitsandbytes") from error
        return bnb.optim.AdamW8bit(params, lr=lr, weight_decay=0.01)
    # Fused: no parameter-sized temporaries at each step, which the memory check does not count.
    return torch.optim.AdamW(params, lr=lr, weight_decay=0.01, fused=torch.cuda.is_available())


def cmd_train(args: argparse.Namespace) -> int:
    lang = kit.LANGUAGES[args.language]
    gpus = [kit.parse_gpu(args.gpu)] if args.gpu else detect_gpus()
    plan = kit.plan_training(gpus, args.base, args.precision, args.optimizer, args.effective_batch)
    if plan.ok and args.batch_size:
        plan = dataclasses.replace(plan, batch_size=args.batch_size,
                                   grad_accum=max(1, math.ceil(args.effective_batch / args.batch_size)))
    log(json.dumps({"plan": plan.__dict__}, indent=2))
    if args.plan_only:
        return 0 if plan.ok else 2
    if not plan.ok:
        raise SystemExit(plan.reason)
    for warning in plan.warnings:
        log(f"Note: {warning}")

    dirs = resolve_dirs(args)
    data = data_dir(dirs, lang.code, args.smoke)
    if not (data / "train_raw.jsonl").exists():
        raise SystemExit(f"No prepared data in {data}: run the prepare step first.")
    if args.smoke:
        # Several optimizer steps per smoke epoch, so the smoke run exercises the optimizer even
        # when the float16 scaler skips its first steps while it finds a scale.
        train_clips = len(read_jsonl(data / "train_raw.jsonl"))
        plan = kit.smoke_plan(plan, train_clips)
        if kit.smoke_note(train_clips):
            log(kit.smoke_note(train_clips))
        args.max_steps = max(args.max_steps, plan.grad_accum * kit.SMOKE_OPTIMIZER_STEPS)
        log(f"Smoke run: {plan.batch_size} clip(s) per batch, {plan.grad_accum} batch(es) per optimizer step.")
    local, saved = run_dirs(dirs, lang.code, args.base, args.smoke)
    platform = kit.detect_platform(os.environ, os.path.exists)
    args.keep_resume = kit.keep_resume_state(platform, os.path.isdir("/content/drive/MyDrive"), args.resume_state)
    if not args.fresh:
        restore(local, [saved, *current_recipe_runs(earlier_runs(local.name))])
    key = kit.settings_key(language=lang.code, base=args.base, lr=args.lr, effective_batch=args.effective_batch,
                           precision=plan.precision, data=file_hash(data / "train_raw.jsonl"), smoke=args.smoke)
    existing = read_state(local)
    decision, why = kit.resume_decision(existing, key, args.fresh)
    log(why)
    if decision == "conflict":
        raise SystemExit(why)
    if decision == "finished":
        save_if_behind(local, saved, args.keep_resume)
        return 0
    if decision == "start":
        shutil.rmtree(local / "checkpoints", ignore_errors=True)
        shutil.rmtree(local / RESUME, ignore_errors=True)
        for name in RUN_FILES:
            (local / name).unlink(missing_ok=True)
        if args.fresh:
            forget_saved_run(saved)
        state = kit.TrainingState(language=lang.code, base=args.base, key=key,
                                  data_hash=file_hash(data / "train_raw.jsonl"))
        local.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(data / "data_report.json", local / "data_report.json")  # The run's provenance
    else:
        assert existing is not None
        state = existing
        save_if_behind(local, saved, args.keep_resume)  # A copy that failed when the last session stopped is made first.
    if state.epochs_done >= args.epochs:
        log(f"Already trained {state.epochs_done} epochs (asked for {args.epochs}); nothing to do.")
        save_if_behind(local, saved, args.keep_resume)
        return 0

    checkout = ensure_qwen_checkout(dirs)
    (local / "codes").mkdir(parents=True, exist_ok=True)
    ref_path = local / "ref.wav"
    shutil.copyfile(data / "ref.wav", ref_path)
    encode_codes(data / "train_raw.jsonl", local / "codes" / "train.jsonl", ref_path)
    has_validation = bool(read_jsonl(data / "validation_raw.jsonl"))
    if has_validation:
        encode_codes(data / "validation_raw.jsonl", local / "codes" / "validation.jsonl", ref_path)
    base_dir = base_snapshot(args.base)
    budget = args.time_budget_minutes
    if budget is None:
        budget = kit.default_time_budget(kit.detect_platform(os.environ, os.path.exists))
    train_model(args, lang, plan, state, local, saved, base_dir, checkout, has_validation,
                budget * 60 if budget else None)
    return 0


def train_model(args: argparse.Namespace, lang: kit.Language, plan: kit.TrainPlan, state: kit.TrainingState,
                local: Path, saved: Path, base_dir: Path, checkout: Path, has_validation: bool,
                budget_s: Optional[float]) -> None:
    import torch
    from accelerate import Accelerator
    from qwen_tts.inference.qwen3_tts_model import Qwen3TTSModel
    from safetensors.torch import load_file
    from torch.utils.data import DataLoader
    from transformers import AutoConfig

    sys.path.insert(0, str(checkout / "finetuning"))
    from dataset import TTSDataset  # Upstream data loader at the pinned commit.

    mixed = {"bf16": "bf16", "fp16": "fp16", "fp32": "no"}[plan.precision]
    accelerator = Accelerator(gradient_accumulation_steps=plan.grad_accum, mixed_precision=mixed)
    dtype = torch.bfloat16 if plan.load_dtype == "bfloat16" else torch.float32
    qwen = Qwen3TTSModel.from_pretrained(str(base_dir), dtype=dtype, attn_implementation=plan.attn)
    config = AutoConfig.from_pretrained(str(base_dir))
    start = kit.resume_point(checkpoint_epochs(local), state.epochs_done)
    if state.epochs_done and (start is None or start != state.epochs_done - 1):
        kit.roll_back(state, start)  # Redo epochs whose checkpoint is missing.
        log("The checkpoint for the last recorded epoch is missing; "
            + (f"continuing after epoch {start}." if start is not None else "starting again from epoch 0."))
    if start is not None:
        latest = local / "checkpoints" / f"epoch-{start}" / "model.safetensors"
        result = qwen.model.load_state_dict(load_file(str(latest)), strict=False)
        stray = [k for k in result.missing_keys if not k.startswith("speaker_encoder")] + list(result.unexpected_keys)
        if stray:
            raise SystemExit(f"Checkpoint {latest} does not match the base model: {stray[:5]}")
        log(f"Loaded weights from {latest.parent.name}.")
    for param in qwen.model.speaker_encoder.parameters():
        param.requires_grad_(False)

    def dataset(name: str):  # noqa: ANN202
        return TTSDataset(read_jsonl(local / "codes" / f"{name}.jsonl"), qwen.processor, config)

    train_set = dataset("train")
    train_loader = DataLoader(train_set, batch_size=plan.batch_size, shuffle=True,
                              collate_fn=train_set.collate_fn, num_workers=2)
    val_loader = None
    if has_validation:
        val_set = dataset("validation")
        val_loader = DataLoader(val_set, batch_size=plan.batch_size, shuffle=False,
                                collate_fn=val_set.collate_fn, num_workers=2)
    params = [p for p in qwen.model.parameters() if p.requires_grad]
    optimizer = make_optimizer(plan, params, args.lr)
    model, optimizer, train_loader = accelerator.prepare(qwen.model, optimizer, train_loader)
    if val_loader is not None:
        val_loader = accelerator.prepare(val_loader)
    holder: dict = {}
    memory_probe(model, train_set, plan, holder, accelerator)
    exact, why_not = kit.exact_resume(resume_epochs(local), resume_optimizer(local), state.epochs_done,
                                      plan.optimizer)
    if why_not:
        log(why_not)
    if exact:
        # Saved when the time budget stopped the last session: float32 weights and the
        # optimizer's moments continue exactly, instead of from the rounded checkpoint.
        accelerator.load_state(str(local / RESUME))
        log(f"Restored the optimizer and float32 weights saved after epoch {state.epochs_done - 1}.")
    else:
        state.skipped_in_a_row = 0  # A new float16 scaler starts its warm-up from 65536 again.

    started = time.time()
    log_path = local / "training_log.csv"
    new_log = not log_path.exists()
    with log_path.open("a", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        if new_log:
            writer.writerow(["time", "epoch", "step", "loss"])
        for epoch in range(state.epochs_done, args.epochs):
            epoch_start = time.time()
            model.train()
            bad_in_a_row = nonfinite = 0
            updates = attempts = 0
            batches = itertools.islice(train_loader, args.max_steps) if args.max_steps else train_loader
            for step, batch in enumerate(batches):  # --max-steps counts every batch read, skipped ones too
                with accelerator.accumulate(model):
                    with accelerator.autocast():  # The loss calls submodules, so model.forward's autocast never runs.
                        loss = forward_loss(model, batch, holder)
                    if not torch.isfinite(loss):
                        bad_in_a_row += 1
                        nonfinite += 1
                        optimizer.zero_grad()
                        if bad_in_a_row > 20:
                            raise SystemExit("The loss stayed NaN/inf for 20 batches. In fp16 this is usually "
                                             "overflow: run train again with --precision fp32 --fresh, or use a "
                                             "GPU with bfloat16 (L4, A100).")
                        continue
                    bad_in_a_row = 0
                    accelerator.backward(loss)
                    if accelerator.sync_gradients:
                        accelerator.clip_grad_norm_(model.parameters(), 1.0)
                    optimizer.step()
                    if accelerator.sync_gradients:
                        attempts += 1
                        updates += not accelerator.optimizer_step_was_skipped
                        kit.count_step(state, accelerator.optimizer_step_was_skipped)
                    optimizer.zero_grad()
                if step % 10 == 0:
                    log(f"epoch {epoch} step {step} loss {loss.item():.4f}")
                    writer.writerow([now(), epoch, step, f"{loss.item():.5f}"])
                    handle.flush()
            problem = kit.epoch_problem(state, attempts, nonfinite)
            if problem:
                raise SystemExit(problem)
            warning = kit.epoch_warning(state, updates, attempts)
            if warning:
                log(f"epoch {epoch}: {warning}")
            val_loss = validation_loss(model, val_loader, holder, accelerator) if val_loader is not None else math.nan
            log(f"epoch {epoch} validation loss {val_loss:.4f}")
            save_checkpoint(accelerator.unwrap_model(model), base_dir, local / "checkpoints" / f"epoch-{epoch}",
                            kit.speaker_name(lang.code), holder["speaker"], epoch, val_loss)
            stop, why = kit.record_epoch(state, epoch, val_loss, args.patience)
            out_of_time = not kit.time_for_another_epoch(time.time() - started, time.time() - epoch_start, budget_s)
            if args.smoke and epoch == 0:
                out_of_time = True  # A smoke run stops after its first epoch as a time budget would.
            last = epoch + 1 >= args.epochs
            if stop or last:
                problem = kit.run_problem(state)
                if problem:
                    raise SystemExit(problem)
            if stop:
                state.stopped = why
            elif out_of_time and not last:
                state.stopped = "The time budget would run out during the next epoch; run train again to continue."
            elif last:
                state.stopped = f"Trained {state.epochs_done} epochs."
            handle.flush()
            # The state is replaced whole or not at all; only then are the checkpoints it no longer
            # names removed, so a failed write leaves the previous state and its checkpoints.
            write_text_atomic(local / "training_state.json", state.to_json())
            for old in kit.checkpoints_to_delete(checkpoint_epochs(local), state.best_epoch, epoch):
                shutil.rmtree(local / "checkpoints" / f"epoch-{old}", ignore_errors=True)
            shutil.rmtree(local / RESUME, ignore_errors=True)
            if out_of_time and not (stop or last) and (args.keep_resume or args.smoke):
                try:
                    accelerator.save_state(str(local / RESUME))
                    (local / RESUME / "optimizer.txt").write_text(plan.optimizer)
                    (local / RESUME / "epochs.txt").write_text(str(state.epochs_done))  # Written last: marks it complete
                except OSError as error:
                    shutil.rmtree(local / RESUME, ignore_errors=True)
                    log(f"Could not save the exact resume state ({error}); the next run continues from the "
                        "latest checkpoint with a fresh optimizer.")
            stopping = stop or out_of_time or last
            if kit.should_persist(epoch, args.save_every, stopping=stopping):
                final_copy_check(persist(local, saved, set(checkpoint_epochs(local)), with_resume=args.keep_resume),
                                 stopping, local, saved)
            if stop or out_of_time:
                break
    log(f"{state.stopped} Best epoch: {state.best_epoch}. Checkpoints: {checkpoint_epochs(local)} in {local}")


def memory_probe(model, train_set, plan: kit.TrainPlan, holder: dict, accelerator) -> None:  # noqa: ANN001
    """Run the longest clips through a forward and backward pass before training and add the
    optimizer state the first step will create, so a GPU that is too small fails in the first
    minute instead of hours in."""
    import torch

    lengths = sorted(range(len(train_set)), key=lambda i: len(train_set.data_list[i]["audio_codes"]), reverse=True)
    batch = train_set.collate_fn([train_set[i] for i in lengths[:plan.batch_size]])
    batch = {k: v.to(accelerator.device) for k, v in batch.items()}
    torch.cuda.reset_peak_memory_stats()
    try:
        with accelerator.autocast():
            loss = forward_loss(model, batch, holder)
        accelerator.backward(loss)
    except torch.cuda.OutOfMemoryError as error:
        raise SystemExit(f"The longest training clips do not fit in GPU memory with batch {plan.batch_size}. "
                         "Run train again with --batch-size 1, or prepare with shorter clips.") from error
    finally:
        model.zero_grad(set_to_none=True)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    weight_bytes = 2 if plan.load_dtype == "bfloat16" else 4
    total = torch.cuda.get_device_properties(accelerator.device).total_memory / kit.GIB
    status, message = kit.memory_verdict(torch.cuda.max_memory_allocated() / kit.GIB,
                                         kit.optimizer_state_gb(trainable, weight_bytes, plan.optimizer), total)
    if status == "too_big":
        raise SystemExit(message)
    log(message)


def validation_loss(model, val_loader, holder: dict, accelerator) -> float:  # noqa: ANN001
    import torch

    model.eval()
    total, count = 0.0, 0
    with torch.no_grad():
        for batch in val_loader:
            with accelerator.autocast():
                loss = forward_loss(model, batch, holder)
            if torch.isfinite(loss):
                total += loss.item()
                count += 1
    model.train()
    return total / count if count else math.nan


# ----------------------------------------------------------------------------------------------
# evaluate
# ----------------------------------------------------------------------------------------------

def trained_run(dirs: kit.Dirs, lang: kit.Language, base: str, smoke: bool) -> tuple[Path, Path, kit.TrainingState]:
    local, saved = run_dirs(dirs, lang.code, base, smoke)
    restore(local, [saved, *current_recipe_runs(earlier_runs(local.name))])
    state = read_state(local)
    if state is None:
        raise SystemExit(f"No training in {local} or {saved}: run the train step first.")
    problem = kit.recipe_problem(state) or kit.untrained_problem(state)
    if problem:
        raise SystemExit(problem)
    return local, saved, state


def chosen_checkpoint(local: Path, state: kit.TrainingState, wanted: str) -> int:
    try:
        return kit.pick_checkpoint(checkpoint_epochs(local), state.best_epoch, wanted, state.base_epochs)
    except ValueError as error:
        raise SystemExit(str(error)) from None


def evaluation_inputs(args: argparse.Namespace) -> tuple[kit.Language, kit.Dirs, Path, Path, Path, kit.TrainingState]:
    """The run to evaluate and the prepared data it was trained on: test sentences from other
    data could include sentences it learnt, and the model card would credit the wrong corpus."""
    lang = kit.LANGUAGES[args.language]
    dirs = resolve_dirs(args)
    data = data_dir(dirs, lang.code, args.smoke)
    local, saved, state = trained_run(dirs, lang, args.base, args.smoke)
    prepared = data / "train_raw.jsonl"
    if state.data_hash and (not prepared.exists() or file_hash(prepared) != state.data_hash):
        raise SystemExit(f"The prepared data in {data} is not the data this run was trained on. Run prepare again "
                         "with the settings used for training (same --source, --extra and --speaker).")
    return lang, dirs, data, local, saved, state


def cmd_evaluate(args: argparse.Namespace) -> int:
    lang, dirs, data, local, saved, state = evaluation_inputs(args)
    import numpy as np
    import torch

    import audio_prep
    from qwen_tts.inference.qwen3_tts_model import Qwen3TTSModel

    if not torch.cuda.is_available():
        raise SystemExit(kit.NO_GPU)
    epoch = chosen_checkpoint(local, state, args.checkpoint)
    model_dir = assemble(base_snapshot(args.base), local / "checkpoints" / f"epoch-{epoch}",
                         Path(dirs.work) / "assembled" / f"{local.name}-epoch-{epoch}")
    tests = sorted(read_jsonl(data / "test_raw.jsonl"), key=lambda row: row["id"])
    tests = tests[: (4 if args.smoke else args.max_sentences)]
    if not tests:
        raise SystemExit(f"No test sentences in {data}: run the prepare step first.")
    keys = kit.eval_keys([row["id"] for row in tests])
    # Everything goes to eval.partial and replaces eval only once complete (see finish_evaluation).
    out = saved / "eval.partial"
    shutil.rmtree(out, ignore_errors=True)
    (out / "model").mkdir(parents=True)
    bf16 = torch.cuda.get_device_capability(0) >= (8, 0)
    tts = Qwen3TTSModel.from_pretrained(str(model_dir), device_map="cuda:0",
                                        dtype=torch.bfloat16 if bf16 else torch.float32, attn_implementation="sdpa")
    synth: dict[str, tuple[np.ndarray, int]] = {}  # by key: two sentences may share a source id
    for start in range(0, len(tests), 4):
        batch = list(zip(keys, tests))[start:start + 4]
        wavs, rate = tts.generate_custom_voice(text=[row["text"] for _, row in batch],
                                               speaker=kit.speaker_name(lang.code), language="Auto")
        for (key, _row), wav in zip(batch, wavs):
            synth[key] = (np.asarray(wav, dtype=np.float32), int(rate))
            audio_prep.write_wav(str(out / "model" / f"{key}.wav"), synth[key][0], int(rate))
        log(f"Synthesised {min(start + 4, len(tests))}/{len(tests)} test sentences")
    del tts
    torch.cuda.empty_cache()

    real = {key: audio_prep.read_audio(row["audio"]) for key, row in zip(keys, tests)}
    asr_model = None if args.no_asr else (args.asr_model or lang.asr_model)
    per_sentence, asr_error = [], ""
    if asr_model:
        try:
            heard_real, heard_synth = transcribe(asr_model, lang, [real[k] for k in keys], [synth[k] for k in keys])
            for key, row, a, b in zip(keys, tests, heard_real, heard_synth):
                per_sentence.append({"key": key, "id": row["id"], "text": row["text"], "real_heard": a,
                                     "model_heard": b,
                                     "real_cer": round(kit.char_error_rate(row["text"], a), 4),
                                     "model_cer": round(kit.char_error_rate(row["text"], b), 4)})
        except Exception as error:  # The check is optional; the synthesised speech is kept either way.
            asr_error = f"{asr_model}: {type(error).__name__}: {error}"
            per_sentence = []
            log(f"Speech recogniser could not run ({asr_error}); judge by listening.")
    verdict = kit.judge([p["real_cer"] for p in per_sentence], [p["model_cer"] for p in per_sentence],
                        asr_available=bool(per_sentence), asr_error=asr_error)
    write_listening_test(out, keys, tests, real, synth)
    write_json(out / "eval.json", {"checkpoint": f"epoch-{epoch}", "asr_model": asr_model, "asr_error": asr_error,
                                   "verdict": verdict.__dict__, "sentences": per_sentence, "created": now()})
    evaluated = json.loads((data / "data_report.json").read_text(encoding="utf-8"))
    trained = local / "data_report.json"  # What training read; runs from before it was kept have none.
    report = json.loads(trained.read_text(encoding="utf-8")) if trained.exists() else evaluated
    manifest = kit.build_manifest(lang, base=args.base, data_report=report, state=state, verdict=verdict,
                                  checkpoint=f"epoch-{epoch}", smoke=args.smoke, created=now())
    manifest["evaluation_data"] = {"report": evaluated, "test_sentences": len(tests)}
    manifest["kit_commit"] = kit_commit()
    manifest["checkpoint_stamp"] = checkpoint_stamp(local / "checkpoints" / f"epoch-{epoch}")
    write_json(out / "manifest.json", manifest)
    write_text_atomic(out / "MODEL_CARD.md", kit.model_card(manifest))
    result = finish_evaluation(saved)
    log(f"{verdict.status}: {verdict.summary}\nSamples and the listening test are in {result}")
    return 0


EVAL_FILES = ("eval.json", "manifest.json", "MODEL_CARD.md")


def finish_evaluation(saved: Path) -> Path:
    """Make the complete eval.partial the evaluation publish uses. Each folder named eval or
    eval.previous is complete, so publish never mixes files from two evaluations, and an
    evaluation that fails half-way leaves the last complete one in place."""
    partial, current, previous = saved / "eval.partial", saved / "eval", saved / "eval.previous"
    missing = [name for name in EVAL_FILES if not (partial / name).exists()]
    if missing:
        raise SystemExit(f"The evaluation in {partial} is incomplete (no {', '.join(missing)}); run evaluate again.")
    shutil.rmtree(previous, ignore_errors=True)
    if current.exists():
        current.rename(previous)
    partial.rename(current)
    shutil.rmtree(previous, ignore_errors=True)
    return current


def evaluation_result(saved: Path) -> Optional[Path]:
    """The complete evaluation to publish: eval, or eval.previous if a swap was cut off between
    its two renames."""
    for folder in (saved / "eval", saved / "eval.previous"):
        if all((folder / name).exists() for name in EVAL_FILES):
            return folder
    return None


def transcribe(model_id: str, lang: kit.Language, real: list, synth: list) -> tuple[list[str], list[str]]:
    import torch
    from transformers import pipeline

    import audio_prep

    asr = pipeline("automatic-speech-recognition", model=model_id, device=0 if torch.cuda.is_available() else -1,
                   torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32)
    generate = {"task": "transcribe", **({"language": lang.asr_language} if lang.asr_language else {})}

    def heard(items: list) -> list[str]:
        inputs = [{"raw": audio_prep.resample(audio_prep.to_mono(samples), rate, 16_000), "sampling_rate": 16_000}
                  for samples, rate in items]
        return [result["text"].strip() for result in asr(inputs, batch_size=8, generate_kwargs=generate)]

    try:
        return heard(real), heard(synth)
    finally:
        del asr
        torch.cuda.empty_cache()


def write_listening_test(out: Path, keys: list[str], tests: list[dict], real: dict, synth: dict) -> None:
    """Pairs for native speakers: real recording and model, in random order, both trimmed and
    levelled the same way so loudness and silence do not give the answer away. key.csv says
    which is which; keep it away from listeners. Sentences go by their key (kit.eval_keys),
    which stays unique when two sources share an id."""
    import audio_prep

    folder = out / "listening"
    folder.mkdir(parents=True, exist_ok=True)
    sheet, key = kit.blind_pairs(list(keys), seed=7)
    sounds = {"real": real, "model": synth}
    files = {row["id"]: row for row in sheet}
    for pair in key:
        for side in ("a", "b"):
            samples, rate = sounds[pair[side]][pair["id"]]
            audio_prep.write_wav(str(folder / files[pair["id"]][side]),
                                 audio_prep.prepare_clip(samples, rate, kit.SAMPLE_RATE), kit.SAMPLE_RATE)
    texts = {k: row["text"] for k, row in zip(keys, tests)}
    with (folder / "sheet.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["id", "text", "a", "b", "which sounds more natural (a/b)", "a: 1-5", "b: 1-5"])
        for row in sheet:
            writer.writerow([row["id"], texts[row["id"]], row["a"], row["b"], "", "", ""])
    with (out / "listening_key.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["id", "a", "b"])
        for row in key:
            writer.writerow([row["id"], row["a"], row["b"]])


# ----------------------------------------------------------------------------------------------
# publish
# ----------------------------------------------------------------------------------------------

def cmd_publish(args: argparse.Namespace) -> int:
    lang = kit.LANGUAGES[args.language]
    dirs = resolve_dirs(args)
    local, saved, state = trained_run(dirs, lang, args.base, args.smoke)
    epoch = chosen_checkpoint(local, state, args.checkpoint)
    result = evaluation_result(saved)
    if result is None:
        raise SystemExit("Run the evaluate step first: it writes the manifest and model card.")
    manifest = json.loads((result / "manifest.json").read_text(encoding="utf-8"))
    stamp = checkpoint_stamp(local / "checkpoints" / f"epoch-{epoch}")
    if manifest.get("checkpoint") != f"epoch-{epoch}":
        raise SystemExit(f"The evaluation and model card are for {manifest.get('checkpoint')}, not epoch-{epoch}. "
                         f"Run evaluate --checkpoint epoch-{epoch} first.")
    if manifest.get("checkpoint_stamp") != stamp:
        raise SystemExit(f"The evaluation and model card are for an earlier save of epoch-{epoch}. "
                         f"Run evaluate --checkpoint epoch-{epoch} first.")
    token = os.environ.get("HF_TOKEN")
    if args.repo_id and not token:
        raise SystemExit("Publishing needs HF_TOKEN (a write token). Add it as a secret named HF_TOKEN in "
                         "Colab (key icon) or Kaggle (Add-ons > Secrets); the notebook passes it on.")
    # Uploads are assembled on the scratch disk; without an upload the folder goes where it lasts.
    root = Path(dirs.work) if args.repo_id else Path(dirs.save)
    folder = assemble(base_snapshot(args.base), local / "checkpoints" / f"epoch-{epoch}",
                      root / "export" / f"{local.name}-epoch-{epoch}")
    # All three from the same evaluation.
    shutil.copyfile(result / "MODEL_CARD.md", folder / "README.md")
    shutil.copyfile(result / "manifest.json", folder / "manifest.json")
    shutil.copyfile(result / "eval.json", folder / "eval.json")
    log(f"Model folder ready: {folder}")
    if not args.repo_id:
        return 0
    upload_private(folder, args.repo_id, f"GPExts {lang.name} voice, {local.name} epoch {epoch}")
    return 0


def upload_private(folder: Path, repo_id: str, message: str) -> None:
    """Upload to a private repository only: the recordings' licence still needs review."""
    from huggingface_hub import HfApi
    from huggingface_hub.utils import RepositoryNotFoundError

    api = HfApi()
    try:
        if not api.repo_info(repo_id, repo_type="model").private:
            raise SystemExit(f"{repo_id} is public. This kit only uploads to private repositories; "
                             "pick another name or make it private first.")
    except RepositoryNotFoundError:
        api.create_repo(repo_id, repo_type="model", private=True)
        log(f"Created private repository {repo_id}.")
    api.upload_folder(folder_path=str(folder), repo_id=repo_id, repo_type="model",
                      ignore_patterns=[".assembled-from"], commit_message=message)
    log(f"Uploaded to https://huggingface.co/{repo_id} (private).")


# ----------------------------------------------------------------------------------------------

def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    steps = top.add_subparsers(dest="step", required=True)

    def folders(sub: argparse.ArgumentParser) -> None:
        sub.add_argument("--work-dir", help="Fast scratch disk (default depends on Colab/Kaggle)")
        sub.add_argument("--save-dir", help="Where checkpoints and results are kept")

    def common(sub: argparse.ArgumentParser) -> None:
        sub.add_argument("--language", required=True, choices=sorted(kit.LANGUAGES))
        folders(sub)
        sub.add_argument("--smoke", action="store_true", help="A few clips and steps, to check the pipeline")

    folders(steps.add_parser("setup", help="Install Qwen3-TTS (pinned commit) and the kit's packages"))

    prepare = steps.add_parser("prepare", help="Download, clean and split the recordings")
    common(prepare)
    prepare.add_argument("--source", default="hub", help="'hub' (the language's dataset) or local:PATH.csv")
    prepare.add_argument("--extra", action="append", help="local:PATH.csv of our own recordings to add to training")
    prepare.add_argument("--speaker", default="auto", help="auto (most audio), all, or a speaker id")
    prepare.add_argument("--max-hours", type=float, default=None, help="Stop reading training audio after this")
    prepare.add_argument("--own-licence", default="",
                         help="Licence of our own recordings (--source local: or --extra), e.g. what the speakers agreed")
    prepare.add_argument("--own-attribution", default="", help="Credit line for our own recordings")
    prepare.add_argument("--latest-data", action="store_true",
                         help="Read the dataset's newest version, not the one an earlier run used")

    train = steps.add_parser("train", help="Fine-tune the base model on the prepared clips")
    common(train)
    train.add_argument("--base", default="0.6b", choices=sorted(kit.BASE_MODELS))
    train.add_argument("--epochs", type=int, default=10)
    train.add_argument("--lr", type=positive_float, default=2e-5)
    train.add_argument("--effective-batch", type=int, default=8)
    train.add_argument("--precision", default="auto", choices=["auto", "bf16", "fp16", "fp32"])
    train.add_argument("--optimizer", default="auto", choices=["auto", "adamw", "adamw8bit"])
    train.add_argument("--patience", type=int, default=3, help="Stop after this many epochs without improvement")
    train.add_argument("--time-budget-minutes", type=float, default=None,
                       help="Stop between epochs before this runs out (default: 540 on Kaggle, none elsewhere; "
                            "0 means no limit)")
    train.add_argument("--save-every", type=int, default=2,
                       help="Copy checkpoints to the save folder every N epochs, and when training stops")
    train.add_argument("--batch-size", type=int, default=0, help="Override the planned batch size")
    train.add_argument("--resume-state", default="auto", choices=["auto", "on", "off"],
                       help="When the time budget stops training, also save the optimizer and float32 weights "
                            "(about 5.5 GB for 0.6b) for an exact resume; auto: not on Colab's Drive")
    train.add_argument("--max-steps", type=int, default=0, help="Stop each epoch after this many batches")
    train.add_argument("--fresh", action="store_true", help="Start again from the base model")
    train.add_argument("--plan-only", action="store_true", help="Print how the GPU would be used and stop")
    train.add_argument("--gpu", help="Plan for this GPU instead of the one present: NAME,MAJOR.MINOR,GIB")

    evaluate = steps.add_parser("evaluate", help="Synthesise unseen sentences and score them")
    common(evaluate)
    evaluate.add_argument("--base", default="0.6b", choices=sorted(kit.BASE_MODELS))
    evaluate.add_argument("--checkpoint", default="best", help="best, latest or epoch-N")
    evaluate.add_argument("--max-sentences", type=int, default=50)
    evaluate.add_argument("--asr-model", help="Speech recogniser to read speech back (overrides the language's)")
    evaluate.add_argument("--no-asr", action="store_true", help="Skip the automatic check; listen instead")

    publish = steps.add_parser("publish", help="Assemble the model folder; optionally upload it privately")
    common(publish)
    publish.add_argument("--base", default="0.6b", choices=sorted(kit.BASE_MODELS))
    publish.add_argument("--checkpoint", default="best", help="best, latest or epoch-N")
    publish.add_argument("--repo-id", help="Private Hugging Face model repository to upload to")
    return top


def apply_smoke(args: argparse.Namespace) -> argparse.Namespace:
    """A smoke run trains two short epochs (several optimizer steps each, see cmd_train)
    and stops after the first as a time budget would; running train again resumes it, so the
    notebook's smoke run exercises every part of training, resuming included."""
    if args.step == "train" and args.smoke and not args.max_steps:
        args.max_steps, args.epochs = 4, min(args.epochs, 2)
    return args


def main(argv: Optional[list[str]] = None) -> int:
    args = apply_smoke(parser().parse_args(argv))
    handlers = {"setup": cmd_setup, "prepare": cmd_prepare, "train": cmd_train, "evaluate": cmd_evaluate, "publish": cmd_publish}
    return handlers[args.step](args)


if __name__ == "__main__":
    sys.exit(main())
