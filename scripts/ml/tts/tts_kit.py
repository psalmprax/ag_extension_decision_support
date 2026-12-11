"""
Decisions for the GPExts voice training kit, kept free of third-party imports so they can be
tested anywhere (CI runs scripts/ml/tts/tests with the standard library and numpy only).

run.py does the heavy work (downloading, encoding, training, synthesis) on a Colab or Kaggle
GPU and asks this module every question that has a right answer: which language data to use
and under what licence, where files go on each platform, how text is cleaned, which clips to
keep, which speaker to train, whether the GPU can hold the model, when to stop, which
checkpoints to keep, and whether an evaluation passes.
"""
from __future__ import annotations

import hashlib
import json
import math
import posixpath
import random
import unicodedata
from dataclasses import asdict, dataclass, field, replace
from typing import Callable, Iterable, Mapping, Optional, Sequence

# The Qwen3-TTS code is installed from this commit, and its fine-tuning data loader is read from
# the same checkout, so the package and the training recipe always match.
QWEN_TTS_REPO = "https://github.com/QwenLM/Qwen3-TTS"
QWEN_TTS_COMMIT = "022e286b98fbec7e1e916cb940cdf532cd9f488e"
TOKENIZER_MODEL = "Qwen/Qwen3-TTS-Tokenizer-12Hz"
SAMPLE_RATE = 24_000  # Qwen3-TTS reads reference audio only at 24 kHz.
TEXT_NORMALISATION = "gpexts-tts-text-v1"  # Serving must clean text the same way (clean_text).
SPEAKER_TOKEN_ID = 3000  # Row of the codec embedding that holds the fine-tuned voice (upstream recipe).

GIB = 1024 ** 3


@dataclass(frozen=True)
class BaseModel:
    repo: str
    parameters: int  # As the Hugging Face model page counts them; the speaker encoder is included.
    licence: str = "Apache-2.0"


BASE_MODELS: dict[str, BaseModel] = {
    "0.6b": BaseModel("Qwen/Qwen3-TTS-12Hz-0.6B-Base", 914_600_000),
    "1.7b": BaseModel("Qwen/Qwen3-TTS-12Hz-1.7B-Base", 1_928_700_000),
}


@dataclass(frozen=True)
class Source:
    """A Hugging Face dataset of studio speech with a transcript per clip."""

    repo: str
    config: str  # "{code}" is replaced by the language code.
    splits: Mapping[str, str]  # train / validation / test -> the dataset's split name
    text_column: str
    audio_column: str
    speaker_column: Optional[str]
    url: str
    attribution: str


WAXAL = Source(
    repo="google/WaxalNLP",
    config="{code}_tts",
    splits={"train": "train", "validation": "validation", "test": "test"},
    text_column="text",
    audio_column="audio",
    speaker_column="speaker_id",
    url="https://huggingface.co/datasets/google/WaxalNLP",
    attribution="WAXAL TTS corpus (Google Research with Makerere University, University of Ghana, "
    "Media Trust and Loud and Clear), arXiv:2602.02734",
)

BIBLETTS_CHICHEWA = Source(
    repo="CLEAR-Global/BibleTTS-Chichewa",
    config="read",
    splits={"train": "train", "validation": "dev", "test": "test"},
    text_column="text",
    audio_column="audio",
    speaker_column=None,  # One narrator.
    url="https://huggingface.co/datasets/CLEAR-Global/BibleTTS-Chichewa",
    attribution="BibleTTS (Meyer et al., Interspeech 2022), verse-aligned by CLEAR Global",
)

CC_BY_SA = "CC-BY-SA-4.0"
CC_BY = "CC-BY-4.0"
WHISPER_TURBO = "openai/whisper-large-v3-turbo"  # MIT
SUNBIRD_SALT = "Sunbird/asr-whisper-large-v3-salt"  # MIT, gated: accept its terms on Hugging Face


@dataclass(frozen=True)
class Language:
    code: str  # WAXAL's ISO 639 code, used for file and run names
    name: str
    source: Source
    licence: str  # The licence the dataset card gives for this language's recordings
    provider: str
    app_code: Optional[str] = None  # The app's locale code, where the app has this language
    asr_model: Optional[str] = None  # Reads speech back for the automatic check; None = listening only
    asr_language: Optional[str] = None  # Whisper language name; None lets the model decide
    asr_gated: bool = False
    max_hours: Optional[float] = None  # Training audio read by default (large single-narrator sources)
    note: str = ""


def _waxal(code: str, name: str, licence: str, provider: str, **kw: object) -> Language:
    return Language(code=code, name=name, source=WAXAL, licence=licence, provider=provider, **kw)  # type: ignore[arg-type]


# Licences are the ones WAXAL's dataset card gives per provider (the paper says CC-BY-4.0 for all;
# the card is stricter and is what governs the files, so it wins).
LANGUAGES: dict[str, Language] = {
    lang.code: lang
    for lang in (
        _waxal("lug", "Luganda", CC_BY_SA, "Makerere University; Loud and Clear", app_code="lg",
               asr_model=SUNBIRD_SALT, asr_gated=True),
        _waxal("swa", "Kiswahili", CC_BY_SA, "Makerere University; Loud and Clear", app_code="sw",
               asr_model=WHISPER_TURBO, asr_language="swahili"),
        _waxal("nyn", "Runyankole", CC_BY_SA, "Makerere University",
               asr_model=SUNBIRD_SALT, asr_gated=True),
        _waxal("ach", "Acholi", CC_BY_SA, "Makerere University",
               asr_model=SUNBIRD_SALT, asr_gated=True),
        _waxal("hau", "Hausa", CC_BY_SA, "Media Trust", app_code="ha",
               asr_model=WHISPER_TURBO, asr_language="hausa"),
        _waxal("yor", "Yoruba", CC_BY_SA, "Media Trust", app_code="yo",
               asr_model=WHISPER_TURBO, asr_language="yoruba"),
        _waxal("ibo", "Igbo", CC_BY_SA, "Media Trust", app_code="ig"),
        _waxal("pcm", "Nigerian Pidgin", CC_BY_SA, "Media Trust"),
        _waxal("ful", "Fula", CC_BY_SA, "Media Trust"),
        _waxal("kik", "Kikuyu", CC_BY_SA, "Loud and Clear"),
        _waxal("luo", "Dholuo", CC_BY_SA, "Loud and Clear"),
        _waxal("twi", "Akan (Twi)", CC_BY, "University of Ghana"),
        _waxal("fat", "Akan (Fante)", CC_BY, "University of Ghana"),
        _waxal("ewe", "Ewe", CC_BY, "University of Ghana"),
        _waxal("bau", "Baoule", CC_BY, "University of Ghana",
               note="WAXAL names this config bau_tts; its card lists it as Baoule."),
        Language(code="nya", name="Chichewa", source=BIBLETTS_CHICHEWA, licence=CC_BY_SA,
                 provider="BibleTTS", app_code="ny", max_hours=20.0,
                 note="Bible narration: religious register, so add everyday recordings before "
                 "relying on it for advisories."),
    )
}


# ----------------------------------------------------------------------------------------------
# Where the work lives on each platform
# ----------------------------------------------------------------------------------------------

def detect_platform(environ: Mapping[str, str], exists: Callable[[str], bool]) -> str:
    """'kaggle', 'colab' or 'local'. Both notebooks set their own environment variables."""
    if "KAGGLE_KERNEL_RUN_TYPE" in environ or exists("/kaggle/working"):
        return "kaggle"
    if "COLAB_RELEASE_TAG" in environ or "COLAB_GPU" in environ:
        return "colab"
    return "local"


@dataclass(frozen=True)
class Dirs:
    work: str  # Fast local disk: downloads, prepared clips, the assembled model for evaluation
    save: str  # Checkpoints, codes, results: what must survive the session
    persistent: bool
    note: str


def default_dirs(platform: str, *, drive_mounted: bool = False, kaggle_run_type: str = "",
                 cwd: str = ".") -> Dirs:
    if platform == "colab":
        if drive_mounted:
            return Dirs("/content/gpexts-tts-work", "/content/drive/MyDrive/gpexts-tts", True,
                        "Checkpoints go to Google Drive (MyDrive/gpexts-tts) and survive the session.")
        return Dirs("/content/gpexts-tts-work", "/content/gpexts-tts", False,
                    "Drive is not mounted: everything is lost when the runtime ends.")
    if platform == "kaggle":
        batch = kaggle_run_type.lower() == "batch"
        note = ("This is a saved-version run, so /kaggle/working/gpexts-tts becomes the version's output."
                if batch else
                "Interactive session: /kaggle/working is kept only if you save a version. For a long run "
                "use Save Version > Save & Run All, then add that output as input to resume.")
        return Dirs("/tmp/gpexts-tts-work", "/kaggle/working/gpexts-tts", batch, note)
    root = posixpath.join(cwd, "tts-work")
    return Dirs(posixpath.join(root, "work"), posixpath.join(root, "save"), True,
                "Local run: files stay in ./tts-work.")


KAGGLE_BUDGET_MINUTES = 540  # Sessions end after 12 hours; this leaves time for the other steps.


def default_time_budget(platform: str) -> Optional[float]:
    """Minutes of training before stopping between epochs, when none is given."""
    return float(KAGGLE_BUDGET_MINUTES) if platform == "kaggle" else None


def kaggle_earlier_outputs(relative: str, glob: Callable[[str], list[str]]) -> list[str]:
    """`relative` (inside gpexts-tts/) in earlier saved versions attached as input (Add input >
    your notebook's output), where Kaggle mounts them under /kaggle/input."""
    found = glob(f"/kaggle/input/*/gpexts-tts/{relative}") + glob(f"/kaggle/input/*/*/gpexts-tts/{relative}")
    return sorted(set(found))


def kaggle_previous_runs(name: str, glob: Callable[[str], list[str]]) -> list[str]:
    return kaggle_earlier_outputs(f"runs/{name}", glob)


def run_name(code: str, base: str, smoke: bool) -> str:
    return f"{code}-{base}" + ("-smoke" if smoke else "")


def speaker_name(code: str) -> str:
    return f"gpexts_{code}"


# ----------------------------------------------------------------------------------------------
# Text
# ----------------------------------------------------------------------------------------------

_APOSTROPHES = {c: "'" for c in "’‘ʼʻ`´′"}
_QUOTES = {c: '"' for c in "“”„«»″"}
_TRANSLATE = str.maketrans({**_APOSTROPHES, **_QUOTES})


def clean_text(text: str) -> str:
    """The one text cleaning used for training data and, later, for text sent to the voice.

    Unicode NFC, every apostrophe-like mark as ', curly and angle quotes as ", control
    characters dropped, runs of whitespace as one space. Letters, tone marks, case and
    punctuation stay as written, since they carry pronunciation and phrasing.
    """
    text = unicodedata.normalize("NFC", text or "").translate(_TRANSLATE)
    kept = "".join(" " if ch.isspace() else ch for ch in text
                   if ch.isspace() or unicodedata.category(ch) != "Cc")
    return " ".join(kept.split())


def normalise_for_cer(text: str) -> str:
    """Text as compared when scoring speech read back by ASR.

    Speech recognisers rarely write tone marks or punctuation consistently, so both are
    removed and case is folded. The score therefore measures whether the words are
    intelligible, not whether the tones are right; listeners judge tone.
    """
    decomposed = unicodedata.normalize("NFD", clean_text(text))
    letters = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    no_punct = "".join(" " if unicodedata.category(ch).startswith("P") else ch for ch in letters)
    return " ".join(no_punct.casefold().split())


def edit_distance(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ca != cb)))
        previous = current
    return previous[-1]


def char_error_rate(reference: str, hypothesis: str) -> float:
    ref, hyp = normalise_for_cer(reference), normalise_for_cer(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    return edit_distance(ref, hyp) / len(ref)


# ----------------------------------------------------------------------------------------------
# Clips
# ----------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class ClipRules:
    min_seconds: float = 1.0
    max_seconds: float = 20.0
    min_chars_per_second: float = 3.0
    max_chars_per_second: float = 30.0
    min_chars: int = 2


def clip_problem(text: str, seconds: float, rules: ClipRules = ClipRules()) -> Optional[str]:
    """Why a clip is unusable for training, or None.

    The speaking-rate bounds are loose: they only catch clips whose transcript cannot belong
    to the audio (a cut-off recording, a transcript of the wrong file).
    """
    chars = sum(1 for ch in text if not ch.isspace())
    if chars < rules.min_chars:
        return "no text"
    if not math.isfinite(seconds) or seconds < rules.min_seconds:
        return "too short"
    if seconds > rules.max_seconds:
        return "too long"
    rate = chars / seconds
    if rate < rules.min_chars_per_second:
        return "too few characters for its length"
    if rate > rules.max_chars_per_second:
        return "too many characters for its length"
    return None


@dataclass(frozen=True)
class Clip:
    id: str
    role: str  # train / validation / test
    speaker: Optional[str]
    seconds: float
    text: str
    path: str


@dataclass(frozen=True)
class SpeakerChoice:
    speaker: Optional[str]  # None keeps every speaker
    reason: str


def choose_speaker(clips: Iterable[Clip], wanted: str = "auto") -> SpeakerChoice:
    """One voice per model: the upstream recipe fine-tunes a single speaker.

    'auto' takes the speaker with the most recorded time (ties go to the lowest id),
    'all' keeps everyone (a blended voice, for experiments), anything else names a speaker.
    """
    totals: dict[str, float] = {}
    for clip in clips:
        if clip.speaker is not None:
            totals[clip.speaker] = totals.get(clip.speaker, 0.0) + clip.seconds
    if wanted == "all":
        return SpeakerChoice(None, "All speakers kept (--speaker all): the voice will be a blend.")
    if not totals:
        return SpeakerChoice(None, "The source has one narrator and no speaker column.")
    if wanted == "auto":
        best = sorted(totals.items(), key=lambda kv: (-kv[1], kv[0]))[0]
        others = len(totals) - 1
        return SpeakerChoice(best[0], f"Speaker {best[0]} has the most audio ({best[1] / 3600:.2f} h); "
                                      f"{others} other speaker(s) left out.")
    if wanted not in totals:
        raise ValueError(f"Speaker {wanted!r} is not in the training split; speakers: {sorted(totals)}")
    return SpeakerChoice(wanted, f"Speaker {wanted} chosen with --speaker ({totals[wanted] / 3600:.2f} h).")


def keeps(choice: SpeakerChoice, clip: Clip) -> bool:
    return choice.speaker is None or clip.speaker == choice.speaker


def choose_reference(clips: Sequence[Clip], target: float = 6.0, low: float = 3.0,
                     high: float = 10.0) -> Clip:
    """The clip whose voice the model is conditioned on: one clip for every sample, as the
    upstream recipe recommends, about six seconds long."""
    if not clips:
        raise ValueError("No training clips to take a reference voice from.")
    in_range = [c for c in clips if low <= c.seconds <= high]
    pool = in_range or list(clips)
    return min(pool, key=lambda c: (abs(c.seconds - target), c.id))


def drop_overlap(clips: Sequence[Clip], train_texts: Iterable[str]) -> tuple[list[Clip], int]:
    """Remove evaluation clips whose sentence is also in training, so the score is about
    sentences the model has not heard."""
    seen = {normalise_for_cer(t) for t in train_texts}
    kept = [c for c in clips if normalise_for_cer(c.text) not in seen]
    return kept, len(clips) - len(kept)


def split_own_recordings(ids: Sequence[str], share: float = 0.05) -> dict[str, str]:
    """Train / validation / test for recordings that come without splits, stable across runs
    (by a hash of each id) so a clip never moves between them."""
    roles: dict[str, str] = {}
    for clip_id in ids:
        bucket = int(hashlib.sha256(clip_id.encode("utf-8")).hexdigest()[:8], 16) / 0xFFFFFFFF
        roles[clip_id] = "test" if bucket < share else "validation" if bucket < 2 * share else "train"
    return roles


def safe_name(clip_id: str) -> str:
    """A clip id as a file name: letters, digits, '.', '_' and '-' only. An id that had to be
    changed or shortened gets a digest of the original, so two ids never share a file
    ("a b" and "a_b"); ids that are already safe, such as WAXAL's, stay as they are."""
    cleaned = "".join(ch if ch.isascii() and (ch.isalnum() or ch in "._-") else "_" for ch in clip_id)
    cleaned = cleaned.lstrip(".") or "clip"
    if cleaned == clip_id and len(cleaned) <= 120:
        return cleaned
    digest = hashlib.sha256(clip_id.encode("utf-8")).hexdigest()[:12]
    return f"{cleaned[:107]}-{digest}"


def unique_wav_name(stem: str, used: set) -> str:
    """`stem`.wav, or with the first free -2, -3... suffix when that name is taken (an id given
    twice, or an id that is itself another's suffixed name); the name returned is added to `used`."""
    name, number = f"{stem}.wav", 1
    while name in used:
        number += 1
        name = f"{stem}-{number}.wav"
    used.add(name)
    return name


def hold_out(clips: Sequence[Clip], share: float = 0.05, bucket: str = "validation") -> tuple[list[Clip], list[Clip]]:
    """(train, held out): about `share` of the clips, chosen by a hash of each id so the choice
    is the same on every run; at least one once there are 20 clips. `bucket` (validation or
    test) picks a different slice of the hash, so the two never take the same clips."""
    roles = split_own_recordings([c.id for c in clips], share)
    held = [c for c in clips if roles[c.id] == bucket]
    if not held and len(clips) >= 20:  # The same clip whatever order the clips come in.
        held = [min(clips, key=lambda c: hashlib.sha256(f"{bucket}:{c.id}".encode("utf-8")).hexdigest())]
    held_ids = {c.id for c in held}
    return [c for c in clips if c.id not in held_ids], held


def qwen_raw_line(audio_path: str, text: str, ref_audio_path: str) -> dict[str, str]:
    """One line of the upstream recipe's input JSONL. 'Auto' matches how the model is
    trained (no language token) and how it is asked to speak these languages."""
    return {"audio": audio_path, "text": text, "ref_audio": ref_audio_path, "language": "Auto"}


# ----------------------------------------------------------------------------------------------
# Will it fit on this GPU?
# ----------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Gpu:
    name: str
    capability: tuple[int, int]
    memory_gb: float  # GiB, as torch reports total memory


@dataclass(frozen=True)
class TrainPlan:
    ok: bool
    reason: str
    base: str = ""
    precision: str = ""  # bf16 | fp16 | fp32: the compute precision (what accelerate calls mixed precision)
    load_dtype: str = ""  # dtype of the weights being trained: float32 master weights, or bfloat16
    optimizer: str = ""  # adamw | adamw8bit
    batch_size: int = 0
    grad_accum: int = 0
    attn: str = "sdpa"
    est_memory_gb: float = 0.0
    warnings: tuple[str, ...] = field(default_factory=tuple)


HEADROOM_GB = 3.0  # Activations, the CUDA context and allocator slack for short clips.
NO_GPU = ("Training needs a GPU. Colab: Runtime > Change runtime type > T4 GPU. "
          "Kaggle: Settings > Accelerator > GPU T4 x2 (Internet on).")


def estimate_memory_gb(parameters: int, weight_bytes: int, optimizer: str, autocast: bool = False) -> float:
    """Weights, gradients and optimizer state, plus the 16-bit copies of float32 weights that
    autocast keeps during a step, plus headroom for activations."""
    state_bytes = 2 if optimizer == "adamw8bit" else 2 * weight_bytes
    copy_bytes = 2 if autocast and weight_bytes == 4 else 0
    return parameters * (weight_bytes * 2 + state_bytes + copy_bytes) / GIB + HEADROOM_GB


def plan_training(gpus: Sequence[Gpu], base: str, precision: str = "auto", optimizer: str = "auto",
                  effective_batch: int = 8) -> TrainPlan:
    """How to fine-tune `base` on these GPUs, or why it cannot be done.

    Compute is bfloat16 on GPUs of compute capability 8.0 or newer (A100, L4, H100) and float16
    on older ones (T4, P100: what Colab and Kaggle give for free). Weights stay in float32 while
    they fit, with plain AdamW or else an 8-bit optimizer; only when neither fits does a
    bfloat16 GPU train bfloat16 weights directly, as the upstream recipe does (small updates
    round away in bfloat16). One GPU is used.
    """
    if base not in BASE_MODELS:
        return TrainPlan(False, f"Unknown base model {base!r}; choose one of {sorted(BASE_MODELS)}.")
    if not gpus:
        return TrainPlan(False, NO_GPU)
    gpu = gpus[0]
    usable = gpu.memory_gb * 0.92
    bf16_native = tuple(gpu.capability) >= (8, 0)
    if precision == "auto":
        precision = "bf16" if bf16_native else "fp16"
    if precision not in ("bf16", "fp16", "fp32"):
        return TrainPlan(False, f"Unknown precision {precision!r}; choose auto, bf16, fp16 or fp32.")
    if precision == "bf16" and not bf16_native:
        return TrainPlan(False, f"{gpu.name} has no native bfloat16 (compute capability "
                                f"{gpu.capability[0]}.{gpu.capability[1]}); use fp16 or fp32.")
    if optimizer not in ("auto", "adamw", "adamw8bit"):
        return TrainPlan(False, f"Unknown optimizer {optimizer!r}; choose auto, adamw or adamw8bit.")
    weights = [4, 2] if precision == "bf16" else [4]
    optimizers = ["adamw", "adamw8bit"] if optimizer == "auto" else [optimizer]
    params = BASE_MODELS[base].parameters
    autocast = precision != "fp32"
    options = [(w, o, estimate_memory_gb(params, w, o, autocast)) for w in weights for o in optimizers]
    fitting = [option for option in options if option[2] <= usable]
    if not fitting:
        need = min(option[2] for option in options)
        hint = "Use --base 0.6b or a larger GPU." if base != "0.6b" else "Use a larger GPU."
        return TrainPlan(False, f"{base} needs about {need:.1f} GB in {precision}; "
                                f"{gpu.name} has {usable:.1f} GB usable. {hint}")
    weight_bytes, chosen, need = fitting[0]
    batch = 8 if usable >= 38 else 4 if usable >= 22 else 2 if usable >= 16 else 1
    warnings: list[str] = []
    if chosen == "adamw8bit" and tuple(gpu.capability) < (7, 0):
        warnings.append(f"bitsandbytes may not support {gpu.name}; if the optimizer fails to load, "
                        "switch the accelerator to a T4.")
    if len(gpus) > 1:
        warnings.append(f"{len(gpus)} GPUs found; training uses one.")
    load_dtype = "float32" if weight_bytes == 4 else "bfloat16"
    return TrainPlan(
        ok=True,
        reason=f"{base} on {gpu.name}: {precision} compute, {load_dtype} weights, {chosen}, batch {batch}.",
        base=base,
        precision=precision,
        load_dtype=load_dtype,
        optimizer=chosen,
        batch_size=batch,
        grad_accum=max(1, math.ceil(effective_batch / batch)),
        est_memory_gb=round(need, 1),
        warnings=tuple(warnings),
    )


def optimizer_state_gb(trainable: int, weight_bytes: int, optimizer: str) -> float:
    """Adam's two moments, created at the first optimizer step."""
    return trainable * (2 if optimizer == "adamw8bit" else 2 * weight_bytes) / GIB


def memory_verdict(peak_gb: float, state_gb: float, total_gb: float) -> tuple[str, str]:
    """('ok' | 'tight' | 'too_big', message) for a forward and backward pass's peak plus the
    optimizer state that the first step will add."""
    need = peak_gb + state_gb
    message = (f"Longest clips: peak {peak_gb:.1f} GB for a step, plus {state_gb:.1f} GB of optimizer state "
               f"= {need:.1f} of {total_gb:.1f} GB.")
    if need > total_gb * 0.93:  # The CUDA context and allocator slack are not in the measured peak.
        return "too_big", message + " That does not fit: use --batch-size 1, --optimizer adamw8bit or --base 0.6b."
    if need > total_gb * 0.9:
        return "tight", message + " Little room is left; if training runs out of memory, use --batch-size 1."
    return "ok", message


def parse_gpu(spec: str) -> Gpu:
    """'Tesla T4,7.5,15' -> Gpu, for planning without a GPU (--gpu)."""
    parts = [p.strip() for p in spec.split(",")]
    if len(parts) != 3:
        raise ValueError("--gpu takes NAME,MAJOR.MINOR,GIB, e.g. 'Tesla T4,7.5,15'")
    major, _, minor = parts[1].partition(".")
    return Gpu(parts[0], (int(major), int(minor or 0)), float(parts[2]))


# ----------------------------------------------------------------------------------------------
# Training progress, resuming and checkpoints
# ----------------------------------------------------------------------------------------------

# The training objective's version. 2: targets aligned as at inference (run.forward_loss); runs
# from version 1 (Qwen's script's double-shifted labels) must not be continued under version 2.
TRAINING_RECIPE = 2


def settings_key(**settings: object) -> str:
    """Fingerprint of the settings a resumed run must share with the run it continues,
    including the training recipe."""
    blob = json.dumps({**settings, "recipe": TRAINING_RECIPE}, sort_keys=True, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:12]


@dataclass
class TrainingState:
    language: str
    base: str
    key: str
    epochs_done: int = 0
    val_losses: dict[str, float] = field(default_factory=dict)
    best_epoch: Optional[int] = None
    stopped: str = ""
    early_stopped: bool = False
    data_hash: str = ""  # The prepared training clips this run learnt from (train_raw.jsonl)
    # Optimizer steps that changed the weights over the whole run (None: a state from before
    # this was counted), and float16-scaler skips since the last such step, across epochs and
    # sessions, so a run whose epochs are each too short to judge is still judged.
    updates: Optional[int] = 0
    skipped_in_a_row: int = 0
    # Epochs saved before any optimizer step had changed the weights: their checkpoints are the
    # base model's (kept for resuming, never picked as best, latest or by name).
    base_epochs: list = field(default_factory=list)
    recipe: int = TRAINING_RECIPE  # see TRAINING_RECIPE; states written before it existed are 1

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2)

    @classmethod
    def from_json(cls, text: str) -> "TrainingState":
        data = json.loads(text)
        data.setdefault("updates", None)
        data.setdefault("recipe", 1)
        return cls(**data)


def resume_decision(existing: Optional[TrainingState], key: str, fresh: bool) -> tuple[str, str]:
    """('start' | 'resume' | 'finished' | 'conflict', why)."""
    if existing is None or fresh:
        return "start", "Starting from the base model." if existing is None else \
            "Starting again from the base model (--fresh); earlier checkpoints are replaced."
    if existing.recipe != TRAINING_RECIPE:
        return "conflict", (f"This run folder was trained by an earlier version of the kit's training (recipe "
                            f"{existing.recipe}; this kit uses {TRAINING_RECIPE}, which trains on different "
                            "targets), so it cannot be continued. Pass --fresh to start over, or pick another "
                            "--save-dir to keep it.")
    if existing.key != key:
        return "conflict", ("This run folder was trained with different settings. Use the same "
                            "settings, pass --fresh to start over, or pick another --save-dir.")
    if existing.early_stopped:
        return "finished", (f"Training already stopped because validation loss stopped improving "
                            f"(best: epoch {existing.best_epoch}). Use --fresh to train again.")
    return "resume", f"Resuming after epoch {existing.epochs_done}."


def roll_back(state: TrainingState, start: Optional[int]) -> None:
    """Forget the epochs after `start`, whose checkpoints are missing, so they are trained again
    (None: no checkpoint is left, so training starts from the base model)."""
    state.epochs_done = 0 if start is None else start + 1
    state.base_epochs = [e for e in state.base_epochs if e < state.epochs_done]
    state.val_losses = {k: v for k, v in state.val_losses.items() if int(k) < state.epochs_done}
    learned = [(v, int(k)) for k, v in state.val_losses.items()
               if math.isfinite(v) and int(k) not in state.base_epochs]
    state.best_epoch = min(learned)[1] if learned else None
    if state.updates is not None and (start is None or start in state.base_epochs):
        state.updates = 0  # The weights it continues from are the base model's.
    state.skipped_in_a_row = 0


def record_epoch(state: TrainingState, epoch: int, val_loss: float, patience: int) -> tuple[bool, str]:
    """Store an epoch's validation loss; (stop, why) when it has stopped improving."""
    state.epochs_done = epoch + 1
    state.val_losses[str(epoch)] = val_loss
    if state.updates == 0:  # Nothing learnt yet: this checkpoint is the base model.
        state.base_epochs.append(epoch)
        return False, ""
    best = state.val_losses.get(str(state.best_epoch)) if state.best_epoch is not None else None
    if math.isfinite(val_loss) and (best is None or val_loss < best):
        state.best_epoch = epoch
    if state.best_epoch is None:
        return False, ""
    stale = epoch - state.best_epoch
    if stale >= patience:
        state.early_stopped = True
        return True, f"Validation loss has not improved for {stale} epochs (best: epoch {state.best_epoch})."
    return False, ""


def should_persist(epoch: int, save_every: int, stopping: bool) -> bool:
    """Copy checkpoints to lasting storage every `save_every` epochs and when training stops.
    Fewer copies matter on Google Drive: replaced checkpoints sit in its trash, which counts
    against the 15 GB free quota until it is emptied."""
    return stopping or save_every <= 1 or (epoch + 1) % save_every == 0


def keep_resume_state(platform: str, drive_mounted: bool, choice: str = "auto") -> bool:
    """Whether a run stopped by its time budget also saves what exact resuming needs (float32
    weights, optimizer and scaler state: about 5.5 GB for 0.6b). 'auto' keeps it except on a
    Colab Drive, where it would eat the free 15 GB; there a new session resumes from the latest
    checkpoint with a fresh optimizer."""
    if choice in ("on", "off"):
        return choice == "on"
    return not (platform == "colab" and drive_mounted)


def pick_resume_source(candidates: Sequence[tuple[str, Optional[TrainingState]]]) -> Optional[str]:
    """The place whose training went furthest; on a tie the first listed (the local folder)."""
    best: Optional[tuple[str, int]] = None
    for place, state in candidates:
        if state is not None and (best is None or state.epochs_done > best[1]):
            best = (place, state.epochs_done)
    return best[0] if best else None


def checkpoint_config(base_config: Mapping[str, object], speaker: str) -> dict[str, object]:
    """The base model's config turned into a one-voice model's, as the upstream recipe does."""
    config = json.loads(json.dumps(base_config))
    config["tts_model_type"] = "custom_voice"
    talker = dict(config.get("talker_config") or {})
    talker["spk_id"] = {speaker: SPEAKER_TOKEN_ID}
    talker["spk_is_dialect"] = {speaker: False}
    config["talker_config"] = talker
    return config


def resume_point(present: Iterable[int], epochs_done: int) -> Optional[int]:
    """The checkpoint to continue from: the one the state's last epoch saved, or failing that
    the newest older one. A newer checkpoint than the state is ignored: it was copied by a save
    that was cut off before the state was."""
    usable = [e for e in present if e <= epochs_done - 1]
    return max(usable) if usable else None


# The float16 loss scaler starts at 65536 and halves after each step that overflows, so a few
# skipped steps at the start of fp16 training are normal. This many skipped in a row (counted
# across epochs and sessions) means the scaler cannot find a workable scale: from 65536 it has
# reached 256.
SCALER_WARMUP_STEPS = 8
SMOKE_OPTIMIZER_STEPS = 4  # Per smoke epoch, so the scaler's warm-up cannot hide the optimizer.
SWITCH_PRECISION = ("Run train again with --precision fp32 --fresh, or use a GPU with bfloat16 "
                    "(L4, A100).")


def exact_resume(saved_epochs: Optional[int], saved_optimizer: Optional[str], epochs_done: int,
                 optimizer: str) -> tuple[bool, str]:
    """Whether to load the exact resume state (weights, optimizer moments, scaler), and why not.
    Its optimizer state only fits the optimizer that saved it (8-bit AdamW and AdamW differ)."""
    if saved_epochs != epochs_done:
        return False, ""
    if saved_optimizer != optimizer:
        return False, (f"The exact resume state was saved by the {saved_optimizer or 'unrecorded'} optimizer, "
                       f"not {optimizer}: continuing from the checkpoint with a fresh optimizer.")
    return True, ""


def smoke_plan(plan: TrainPlan, train_clips: int) -> TrainPlan:
    """The plan for a smoke run on the clips actually prepared: smaller batches and fewer of them
    per optimizer step when needed, so each smoke epoch still makes SMOKE_OPTIMIZER_STEPS steps
    (prepare caps the clips before it picks the speaker, so a smoke run can keep fewer)."""
    batch_size = max(1, min(plan.batch_size, train_clips // SMOKE_OPTIMIZER_STEPS))
    per_step = train_clips // (batch_size * SMOKE_OPTIMIZER_STEPS)
    return replace(plan, batch_size=batch_size, grad_accum=max(1, min(plan.grad_accum, per_step)))


def smoke_note(train_clips: int) -> Optional[str]:
    """Said when even one clip per batch and per optimizer step gives a smoke epoch fewer steps."""
    if train_clips < SMOKE_OPTIMIZER_STEPS:
        return (f"Only {train_clips} training clip(s): a smoke epoch makes {train_clips} optimizer step(s), not "
                f"{SMOKE_OPTIMIZER_STEPS}, so the float16 warm-up check is weaker. Prepare more clips.")
    return None


def recipe_problem(state: TrainingState) -> Optional[str]:
    """Why a run trained by an earlier recipe cannot be evaluated or published, or None."""
    if state.recipe != TRAINING_RECIPE:
        return (f"This run was trained by an earlier version of the kit's training (recipe {state.recipe}), whose "
                "targets were one frame off from how the model speaks. Train it again with train --fresh.")
    return None


def untrained_problem(state: TrainingState) -> Optional[str]:
    """Why a run cannot be evaluated or published yet, or None."""
    if state.updates == 0:
        return ("No optimizer step in this run has changed the weights yet, so its checkpoints are "
                "the base model. If training is under way, run train again to continue; if it has "
                "ended, " + SWITCH_PRECISION[0].lower() + SWITCH_PRECISION[1:])
    return None


def count_step(state: TrainingState, skipped: bool) -> None:
    """Record one optimizer step: whether the float16 scaler skipped it."""
    if skipped:
        state.skipped_in_a_row += 1
    else:
        state.skipped_in_a_row = 0
        state.updates = (state.updates or 0) + 1


def epoch_problem(state: TrainingState, attempts: int, nonfinite: int) -> Optional[str]:
    """Why an epoch must not be saved as trained, or None.

    `attempts` counts this epoch's optimizer steps (one per gradient-accumulation cycle) and
    `nonfinite` its batches whose loss was NaN or infinite (they are left out)."""
    if attempts == 0:
        if nonfinite:
            return ("Every batch in this epoch had a NaN or infinite loss, so no optimizer step was "
                    "tried and nothing was learnt. " + SWITCH_PRECISION)
        return ("No optimizer step was reached in this epoch: it had fewer batches than one "
                "gradient-accumulation cycle. Raise --max-steps, or use more training clips.")
    if state.skipped_in_a_row >= SCALER_WARMUP_STEPS:
        return (f"The float16 scaler skipped the last {state.skipped_in_a_row} optimizer steps in a "
                "row, so training is not learning. " + SWITCH_PRECISION)
    return None


def run_problem(state: TrainingState) -> Optional[str]:
    """Why a run must not count as trained (when it ends) or be evaluated or published, or None."""
    if state.updates == 0:
        return ("No optimizer step in this run has changed the weights (the float16 scaler skipped "
                "every one), so the voice has learnt nothing. " + SWITCH_PRECISION)
    return None


def epoch_warning(state: TrainingState, epoch_updates: int, attempts: int) -> Optional[str]:
    """A note for an epoch saved although none of its steps succeeded (the scaler warming up)."""
    if epoch_updates == 0 and attempts > 0 and state.skipped_in_a_row < SCALER_WARMUP_STEPS:
        return (f"No optimizer step succeeded in this epoch ({state.skipped_in_a_row} skipped in a "
                "row; the float16 scaler is still finding its scale). Training continues.")
    return None


def checkpoints_to_delete(present: Iterable[int], best: Optional[int], latest: int) -> list[int]:
    """Keep the best and the latest epoch only (each 0.6B checkpoint is about 1.8 GB)."""
    keep = {latest} | ({best} if best is not None else set())
    return sorted(e for e in present if e not in keep)


def pick_checkpoint(present: Iterable[int], best: Optional[int], wanted: str,
                    base_epochs: Iterable[int] = ()) -> int:
    """'best' (lowest validation loss, else the latest), 'latest', or 'epoch-N'; never a
    checkpoint saved before training had changed the weights (`base_epochs`)."""
    untrained = set(base_epochs)
    prefix, _, number = wanted.partition("-")
    if prefix == "epoch" and number.isdigit() and int(number) in untrained:
        raise ValueError(f"Checkpoint {wanted!r} holds the base model's weights: no optimizer step had "
                         "changed them yet when it was saved.")
    epochs = sorted(e for e in present if e not in untrained)
    if not epochs:
        raise ValueError("No checkpoints yet: run the train step first.")
    if wanted == "latest" or (wanted == "best" and best not in epochs):
        return epochs[-1]
    if wanted == "best":
        assert best is not None
        return best
    if prefix != "epoch" or not number.isdigit() or int(number) not in epochs:
        raise ValueError(f"Checkpoint {wanted!r} not found; have {['epoch-%d' % e for e in epochs]}.")
    return int(number)


def time_for_another_epoch(elapsed_s: float, last_epoch_s: Optional[float],
                           budget_s: Optional[float]) -> bool:
    if budget_s is None:
        return True
    if last_epoch_s is None:
        return elapsed_s < budget_s
    return elapsed_s + 1.1 * last_epoch_s <= budget_s


# ----------------------------------------------------------------------------------------------
# Evaluation
# ----------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class EvalRules:
    max_real_cer: float = 0.35  # Above this the recogniser cannot read real recordings well enough to judge
    ratio: float = 1.5  # Synthetic speech may be read back up to 1.5x worse than real speech...
    slack: float = 0.02  # ...plus this much
    bad_cer: float = 0.6  # A sentence read back this badly counts as a failure (babble, cut off)
    max_bad_share: float = 0.05


@dataclass(frozen=True)
class Verdict:
    status: str  # pass | fail | asr_unusable | no_asr
    summary: str
    real_cer: Optional[float] = None
    synth_cer: Optional[float] = None
    bad_share: Optional[float] = None
    sentences: int = 0


def eval_keys(ids: Sequence[str]) -> list[str]:
    """One key per evaluated sentence, in order, unique even when sources share an id; it names
    the sentence's WAV files and its line in the listening sheet and still shows the id."""
    return [f"{index:03d}-{safe_name(clip_id)}" for index, clip_id in enumerate(ids)]


def judge(real: Sequence[float], synth: Sequence[float], *, asr_available: bool,
          rules: EvalRules = EvalRules(), asr_error: str = "") -> Verdict:
    """Screening check before people listen; not a quality score.

    Real recordings and synthetic speech of the same sentences are read back by the same
    recogniser, so its own weakness in the language cancels out.
    """
    if asr_error:
        return Verdict("no_asr", f"The speech recogniser could not run ({asr_error}): judge it by listening.")
    if not asr_available:
        return Verdict("no_asr", "No speech recogniser is set for this language: judge it by listening.")
    if not synth or len(real) != len(synth):
        return Verdict("fail", "No test sentences were scored.", sentences=len(synth))
    real_mean = math.fsum(real) / len(real)  # fsum: the same mean on every Python version
    synth_mean = math.fsum(synth) / len(synth)
    bad = sum(1 for c in synth if c > rules.bad_cer) / len(synth)
    numbers = dict(real_cer=round(real_mean, 4), synth_cer=round(synth_mean, 4),
                   bad_share=round(bad, 4), sentences=len(synth))
    if real_mean > rules.max_real_cer:
        return Verdict("asr_unusable", f"The recogniser misreads real recordings too often (CER "
                                       f"{real_mean:.2f}), so it cannot judge the model: listen instead.",
                       **numbers)
    limit = real_mean * rules.ratio + rules.slack
    if synth_mean <= limit and bad <= rules.max_bad_share:
        return Verdict("pass", f"Synthetic speech reads back at CER {synth_mean:.2f} against {real_mean:.2f} "
                               f"for real recordings; {bad:.0%} of sentences failed. Ready for a listening test.",
                       **numbers)
    return Verdict("fail", f"Synthetic speech reads back at CER {synth_mean:.2f} against {real_mean:.2f} for "
                           f"real recordings (limit {limit:.2f}); {bad:.0%} of sentences failed "
                           f"(limit {rules.max_bad_share:.0%}).", **numbers)


def blind_pairs(ids: Sequence[str], seed: int = 0) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Listening sheet and its answer key: each sentence once as real and once as the model,
    in a random order a listener cannot see."""
    rng = random.Random(seed)
    sheet: list[dict[str, str]] = []
    key: list[dict[str, str]] = []
    for clip_id in ids:
        real_first = rng.random() < 0.5
        name = safe_name(clip_id)
        sheet.append({"id": clip_id, "a": f"{name}_a.wav", "b": f"{name}_b.wav"})
        key.append({"id": clip_id, "a": "real" if real_first else "model",
                    "b": "model" if real_first else "real"})
    return sheet, key


# ----------------------------------------------------------------------------------------------
# What a run produces
# ----------------------------------------------------------------------------------------------

NOT_STATED = "not stated"


def hub_source(lang: Language) -> dict[str, str]:
    src = lang.source
    return {"name": f"{src.repo} ({src.config.format(code=lang.code)})", "url": src.url, "licence": lang.licence,
            "provider": lang.provider, "attribution": src.attribution}


def own_source(path: str, licence: str = "", attribution: str = "") -> dict[str, str]:
    """Recordings we made ourselves: their licence and credit are whatever the speakers agreed."""
    return {"name": f"own recordings ({path})", "url": "", "licence": licence or NOT_STATED,
            "provider": "GPExts", "attribution": attribution or "Recorded for GPExts"}


def data_sources(lang: Language, report: Mapping[str, object]) -> list[dict[str, str]]:
    sources = report.get("sources")
    return [dict(s) for s in sources] if isinstance(sources, list) and sources else [hub_source(lang)]


def build_manifest(lang: Language, *, base: str, data_report: Mapping[str, object],
                   state: Optional[TrainingState], verdict: Optional[Verdict], checkpoint: str,
                   smoke: bool, created: str) -> dict[str, object]:
    sources = data_sources(lang, data_report)
    licences = list(dict.fromkeys(s["licence"] for s in sources))
    return {
        "language": lang.code,
        "language_name": lang.name,
        "app_code": lang.app_code,
        "speaker": speaker_name(lang.code),
        "base_model": BASE_MODELS[base].repo,
        "base_licence": BASE_MODELS[base].licence,
        "qwen_tts_commit": QWEN_TTS_COMMIT,
        "text_normalisation": TEXT_NORMALISATION,
        "sample_rate": SAMPLE_RATE,
        "data": {
            "sources": sources,
            "licence": "; ".join(licences),
            "revision": data_report.get("source_revision"),
            "report": dict(data_report),
        },
        "training": asdict(state) if state else None,
        "checkpoint": checkpoint,
        "evaluation": asdict(verdict) if verdict else None,
        "smoke": smoke,
        "created": created,
    }


def speaker_count(speakers: Sequence[Optional[str]], own_recordings: int) -> Optional[int]:
    """How many voices the training clips hold, or None when that cannot be told: clips without
    a speaker id are one narrator only in a source with no speaker column and no own recordings."""
    known = {s for s in speakers if s is not None}
    if len(known) == len(set(speakers)):
        return len(known) or None
    if not known and not own_recordings:
        return 1
    return None


def speakers_phrase(count: object) -> str:
    if count == 1:
        return ", one speaker"
    if isinstance(count, int) and count > 1:
        return f", {count} speakers (a blended voice)"
    return ""


def model_card(manifest: Mapping[str, object]) -> str:
    data = manifest["data"]
    assert isinstance(data, Mapping)
    report = data.get("report") or {}
    assert isinstance(report, Mapping)
    evaluation = manifest.get("evaluation") or {}
    assert isinstance(evaluation, Mapping)
    sources = data.get("sources") or []
    assert isinstance(sources, list)
    hours = report.get("train_hours", "?")
    lines = [
        "---",
        "license: other",
        f"base_model: {manifest['base_model']}",
        "pipeline_tag: text-to-speech",
        "---",
        "",
        f"# GPExts voice: {manifest['language_name']} ({manifest['language']})",
        "",
    ]
    if manifest.get("smoke"):
        lines += ["**Smoke run: trained for a few steps to check the pipeline. It is not a usable voice.**", ""]
    lines += [
        f"Fine-tuned from {manifest['base_model']} ({manifest['base_licence']}) on {hours} hours of "
        f"{' and '.join(s['name'] for s in sources)}{speakers_phrase(report.get('speakers'))}. "
        f"Speaker name: `{manifest['speaker']}`; "
        "ask for language `Auto`.",
        "",
        "## Licence and attribution",
        "",
    ]
    lines += [f"- Recordings: {s['attribution']}. Licence: {s['licence']} ({s['provider']})." for s in sources]
    lines.append(f"- Base model: {manifest['base_model']}, {manifest['base_licence']}.")
    if any(s["licence"] == NOT_STATED for s in sources):
        lines.append("- Some recordings have no stated licence: confirm the speakers' written consent and terms "
                     "before this voice is used or shared.")
    if any("SA" in s["licence"] for s in sources):
        lines.append("- Whether a share-alike licence on the recordings reaches these weights is unsettled. "
                     "Keep this repository private until that has been reviewed.")
    lines += [
        "",
        "## Evaluation",
        "",
        f"- Checkpoint: {manifest.get('checkpoint')}.",
        f"- Status: {evaluation.get('status', 'not run')}. {evaluation.get('summary', '')}".rstrip(),
        "- The check reads speech back with a speech recogniser and compares synthetic and real "
        "recordings of the same unseen sentences. It screens for broken output; only native "
        "speakers can judge whether the voice is good enough for farmers.",
        "",
        "## Use",
        "",
        "Clean text with `clean_text` from scripts/ml/tts/tts_kit.py before synthesis "
        f"({manifest['text_normalisation']}). Training sentences with digits: "
        f"{report.get('sentences_with_digits', {}).get('train', '?')}; with few, say numbers in words first.",
        "",
    ]
    return "\n".join(lines)
