# Voice training kit

Trains a GPExts voice for one language by fine-tuning [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS)
(Apache-2.0) on studio recordings, then checks it on sentences it has not heard. It runs on a free
Google Colab or Kaggle GPU through one notebook, or from a shell on any machine with a GPU.

The kit does not change the app. A voice reaches farmers only after native speakers have
compared it with the current voice and the licence question below has been answered.

## Run it

**Colab:** open
[train_tts.ipynb in Colab](https://colab.research.google.com/github/psalmprax/ag_extension_decision_support/blob/stage/scripts/ml/tts/train_tts.ipynb),
choose *Runtime > Change runtime type > T4 GPU*, set `LANGUAGE`, and run all cells. Checkpoints go to
Google Drive (`MyDrive/gpexts-tts`), so a new session continues where the last one stopped.

**Kaggle:** create a notebook, choose *File > Import Notebook* and paste the GitHub link of
[`scripts/ml/tts/train_tts.ipynb`](https://github.com/psalmprax/ag_extension_decision_support/blob/stage/scripts/ml/tts/train_tts.ipynb)
under *Link*. Set *Accelerator* to *GPU T4 x2* and turn *Internet* on. For a full run use *Save Version > Save & Run All*: the session runs to the end
without the browser open and `/kaggle/working/gpexts-tts` becomes the version's output.

Run it once with `SMOKE = True` (a few clips and training steps) to check the pipeline, then with
`SMOKE = False` for a real voice.

**Shell:**

```bash
python scripts/ml/tts/run.py setup
python scripts/ml/tts/run.py prepare  --language lug
python scripts/ml/tts/run.py train    --language lug --base 0.6b
python scripts/ml/tts/run.py evaluate --language lug --base 0.6b
python scripts/ml/tts/run.py publish  --language lug --base 0.6b    # model folder in save/export
```

To upload the model folder to a private Hugging Face repository instead, set `HF_TOKEN` to a token
with write access and add `--repo-id your-name/gpexts-lug-voice` to `publish`.

`python scripts/ml/tts/run.py train --language lug --plan-only --gpu "Tesla T4,7.5,15"` shows how a
GPU would be used without one.

## What each step does

| Step | What it does | Where its files go |
| --- | --- | --- |
| `setup` | Installs Qwen3-TTS from a pinned commit, plus `datasets`, `soundfile` and `bitsandbytes` | |
| `prepare` | Reads the recordings, cleans the text, trims silence, resamples to 24 kHz, levels loudness, drops clips whose length and text cannot match, keeps one speaker (the one with the most audio unless `--speaker` names another), and removes test sentences that also occur in training | `work/data/<language>` |
| `train` | Turns clips into speech codes, checks that the longest clips fit in GPU memory, fine-tunes, and saves a checkpoint per epoch (best and latest kept). Copies them to the save folder every `--save-every` epochs (2) and when it stops. Stops when validation loss has not improved for 3 epochs (final until `--fresh`) or at `--epochs`. `--time-budget-minutes` (540 on Kaggle) is an estimate checked between epochs: after an epoch and its checkpoint, another starts only if the time so far plus 1.1 times the last epoch fits. Encoding the clips, loading the model and the memory check happen before the clock starts; an epoch in progress is never stopped, and no time is kept for `evaluate` or `publish`. Run it again to continue | `work/runs/...`, copied to `save/runs/<language>-<base>` |
| `evaluate` | Speaks up to 50 unseen test sentences, reads them and the real recordings back with a speech recogniser, and writes a listening test | `save/runs/.../eval` |
| `publish` | Builds a complete model folder (about 2.5 GB for 0.6b); with `--repo-id`, uploads it to a private Hugging Face repository instead of keeping it | `save/export` |

On a free T4 or P100 the kit trains the 0.6b model in float16 on float32 weights with an 8-bit
optimizer, one clip at a time with gradient accumulation (about 13 GB planned). On GPUs with
bfloat16 (L4, A100) it computes in bfloat16 and keeps float32 weights where they fit; the 1.7b model
needs one of those. `train --plan-only` prints the plan; only one GPU is used.

Each 0.6b checkpoint is about 1.8 GB. On Colab, replaced checkpoints go to Google Drive's trash,
which counts against the 15 GB free quota until it is emptied; if Drive fills up, training carries
on and says so, with the checkpoints still on the runtime's disk. On Kaggle, continue a run in a new
version by adding the latest earlier version's output as input (only that one: with several,
training continues from the one that went furthest).

Training follows Qwen's own script (`finetuning/sft_12hz.py` at the pinned commit) with three
corrections, so the model learns what it does when it speaks: text embeddings pass through the
talker's text projection (without it the 0.6b model cannot train at all); each position is
scored on the next code, where Qwen's script shifts its labels twice and trains on the code two
ahead; and the code predictor gets the hidden state that predicted the frame, not the frame's own
position, whose input already holds the answer. `tests/test_forward_loss.py` checks each against
a stand-in model.

Runs trained before the last two corrections (their state has no `recipe`, or `recipe: 1`) cannot be
continued, evaluated or published: train them again with `--fresh`. An evaluation made by an
earlier version of the kit (no `manifest.json` in its `eval` folder) has to be run again before
`publish`.

A new session's `prepare` reads the same dataset version as the earlier run (kept in
`save/data/<language>/data_report.json`), so training can continue after the dataset changes;
`--latest-data` takes the newest version, and training then has to start again with `--fresh`.

## Languages

| Code | Language | App locale | Recordings | Licence | Automatic check |
| --- | --- | --- | --- | --- | --- |
| lug | Luganda | lg | WAXAL `lug_tts` | CC-BY-SA-4.0 | Sunbird SALT Whisper (gated) |
| swa | Kiswahili | sw | WAXAL `swa_tts` | CC-BY-SA-4.0 | Whisper large-v3 turbo |
| nyn | Runyankole | | WAXAL `nyn_tts` | CC-BY-SA-4.0 | Sunbird SALT Whisper (gated) |
| ach | Acholi | | WAXAL `ach_tts` | CC-BY-SA-4.0 | Sunbird SALT Whisper (gated) |
| hau | Hausa | ha | WAXAL `hau_tts` | CC-BY-SA-4.0 | Whisper large-v3 turbo |
| yor | Yoruba | yo | WAXAL `yor_tts` | CC-BY-SA-4.0 | Whisper large-v3 turbo |
| ibo | Igbo | ig | WAXAL `ibo_tts` | CC-BY-SA-4.0 | listening only |
| pcm | Nigerian Pidgin | | WAXAL `pcm_tts` | CC-BY-SA-4.0 | listening only |
| ful | Fula | | WAXAL `ful_tts` | CC-BY-SA-4.0 | listening only |
| kik | Kikuyu | | WAXAL `kik_tts` | CC-BY-SA-4.0 | listening only |
| luo | Dholuo | | WAXAL `luo_tts` | CC-BY-SA-4.0 | listening only |
| twi | Akan (Twi) | | WAXAL `twi_tts` | CC-BY-4.0 | listening only |
| fat | Akan (Fante) | | WAXAL `fat_tts` | CC-BY-4.0 | listening only |
| ewe | Ewe | | WAXAL `ewe_tts` | CC-BY-4.0 | listening only |
| bau | Baoule | | WAXAL `bau_tts` | CC-BY-4.0 | listening only |
| nya | Chichewa | ny | BibleTTS (CLEAR Global), first 20 h | CC-BY-SA-4.0 | listening only |

The licences are the ones [WAXAL's dataset card](https://huggingface.co/datasets/google/WaxalNLP)
gives per provider. The WAXAL paper says CC-BY-4.0 for everything; the card is stricter and governs
the files, so the kit follows the card. Chichewa comes from Bible narration: its register is
religious, so add everyday recordings before relying on it for advisories.

## Licence

The base model is Apache-2.0. Most recordings are CC-BY-SA-4.0, which requires credit and asks that
adaptations carry the same licence. Whether that reaches trained weights is unsettled, so the kit
writes the licence and attribution into every model card and only uploads to private repositories.
Get legal advice before a voice trained on CC-BY-SA recordings is used in the app.

## Reading the check

`evaluate` compares real recordings and the model's speech of the same unseen sentences, read back
by the same speech recogniser, so the recogniser's own weakness in the language cancels out. It
passes when the model's speech reads back no more than 1.5 times worse than the real recordings
(plus 0.02), with at most 5% of sentences badly misread. If the recogniser misreads real recordings
too (character error rate above 0.35), or there is none for the language, the result says so and
the listening test decides. The score ignores tone marks and punctuation, because recognisers rarely
write them consistently: listeners judge tone.

The listening test (`eval/listening/`) pairs each sentence's real recording and the model's speech
in random order, with a sheet for native speakers. `eval/listening_key.csv` says which is which;
keep it from the listeners.

## Our own recordings

A recorded extension officer can be added: a CSV with columns `audio,text` (and optionally `id`,
`speaker`), audio paths relative to the CSV. `--source local:path.csv` trains only on those
recordings; `--extra local:path.csv` adds them to the dataset's speaker (the voices then blend). Get
the speaker's written consent for their voice to be used in the app before recording, and pass its
terms with `--own-licence` and `--own-attribution`: the model card credits our recordings with them,
and says "not stated" when they are missing. Re-recording a clip under the same name is picked up:
prepared clips carry a fingerprint of their audio.

## Resuming

A run stopped by its time budget (Kaggle) also saves its float32 weights and optimizer state, about
5.5 GB for 0.6b, so the next session continues exactly. On Colab's Drive that is off by default to
spare the 15 GB quota (`--resume-state on` turns it on): a new session then continues from the latest
checkpoint with a fresh optimizer, which costs little when fine-tuning at a low learning rate.

## Text at serving time

Serve the voice with the same text cleaning it was trained with: `tts_kit.clean_text` (recorded in
each manifest as `text_normalisation`). The app's `speechText` step already says units in words but
keeps numbers as digits. The data report counts the training sentences that contain digits
(`sentences_with_digits`); if there are few, the voice will not know how to read "2.5", so either say
numbers in words before synthesis or add recordings that contain them.

## Tests

`python -m unittest discover -s scripts/ml/tts/tests` (standard library, numpy and scipy) checks the
decisions in `tts_kit.py`, the audio handling, data preparation from local recordings end to end,
the GPU plans and the notebook. CI runs them. Training and synthesis need a GPU and are checked by
the smoke run in the notebook.
