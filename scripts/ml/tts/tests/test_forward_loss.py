"""forward_loss against a stand-in model with the real 0.6b sizes, in numpy (no torch, no GPU).

The upstream recipe adds text embeddings to codec embeddings without the model's text
projection. On the 0.6b model those are 2048 and 1024 wide, so that cannot work; at inference
the model projects text embeddings first. This checks the kit projects them, with the sizes
from Qwen/Qwen3-TTS-12Hz-0.6B-Base's config.json (talker hidden_size 1024, text_hidden_size 2048).

It also checks which target each output position is trained on. Upstream's recipe passes
pre-shifted labels to a loss that shifts them again, and gives the code predictor the hidden
state of a frame's own position; at inference the codec BOS predicts the first frame and the
code predictor gets the hidden state that predicted the frame.
"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import run  # noqa: E402

TEXT_WIDTH, HIDDEN = 2048, 1024  # Qwen3-TTS-12Hz-0.6B-Base
GROUPS, VOCAB = 16, 8


class T:
    """The few tensor operations forward_loss uses, on a numpy array."""

    def __init__(self, array):
        self.a = np.asarray(array)

    shape = property(lambda self: self.a.shape)

    def to(self, *args, **kwargs):
        return self

    def detach(self):
        return self

    float = cpu = detach

    def unsqueeze(self, dim):
        return T(np.expand_dims(self.a, dim))

    @staticmethod
    def _raw(value):
        return value.a if isinstance(value, T) else value

    def __getitem__(self, key):
        key = tuple(self._raw(k) for k in key) if isinstance(key, tuple) else self._raw(key)
        return T(self.a[key])

    def __setitem__(self, key, value):
        self.a[key] = self._raw(value)

    def __mul__(self, other):
        return T(self.a * self._raw(other))

    def __add__(self, other):
        return T(self.a + self._raw(other))

    __rmul__, __radd__ = __mul__, __add__


class Namespace:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


def width(expected):
    def check(x):
        assert x.shape[-1] == expected, f"expected width {expected}, got {x.shape}"
    return check


class FakeTalker:
    def __init__(self, calls):
        self.calls = calls
        self.model = Namespace(text_embedding=lambda ids: T(np.ones(ids.shape + (TEXT_WIDTH,), np.float32)),
                               codec_embedding=lambda ids: T(np.ones(ids.shape + (HIDDEN,), np.float32)))
        embed = lambda ids: T(np.ones(ids.shape + (HIDDEN,), np.float32))  # noqa: E731
        self.code_predictor = Namespace(get_input_embeddings=lambda: [embed] * (GROUPS - 1))

    def text_projection(self, x):
        width(TEXT_WIDTH)(x)
        self.calls.append("text_projection")
        return T(x.a[..., :HIDDEN] * 0.5)

    def __call__(self, inputs_embeds, attention_mask, output_hidden_states):
        width(HIDDEN)(inputs_embeds)
        self.calls.append(("talker", inputs_embeds.shape))
        batch_size, length, _ = inputs_embeds.shape
        # Row p of the hidden states and of the logits is marked with its position p.
        marked = np.broadcast_to(np.arange(length, dtype=np.float32)[None, :, None], (batch_size, length, HIDDEN))
        logits = np.broadcast_to(np.arange(length, dtype=np.float32)[None, :, None], (batch_size, length, VOCAB))
        return Namespace(logits=T(logits.copy()), hidden_states=((T(marked.copy()),),))

    def forward_sub_talker_finetune(self, codec_ids, hidden):
        width(HIDDEN)(hidden)
        assert codec_ids.shape == (hidden.shape[0], GROUPS)
        self.calls.append(("sub_talker", hidden.shape, hidden.a[:, 0].tolist()))
        # Logit row j scores group j + 1, marked j + 1 (as code_predictor.forward_finetune).
        rows = np.arange(1, GROUPS, dtype=np.float32)[None, :, None]
        return T(np.broadcast_to(rows, (hidden.shape[0], GROUPS - 1, VOCAB)).copy()), "upstream's own loss, unused"


EOS = 99


def batch(frames=6, text=7):
    """A batch laid out as upstream's finetuning/dataset.py collate_fn builds it: one clip.

    The codec BOS sits at 8 + text - 2, frame k at 8 + text - 1 + k (in input_ids, codec_ids and
    codec_0_labels alike) and the codec EOS after the last frame. Frame k's group g code is
    100 * k + g, so every target says where it came from."""
    length = 8 + text + frames
    first = 8 + text - 1
    codec_mask = np.zeros((1, length), bool)
    codec_mask[0, first: first + frames] = True
    codec_ids = np.zeros((1, length, GROUPS), np.int64)
    labels = np.full((1, length), -100, np.int64)
    for k in range(frames):
        codec_ids[0, first + k] = 100 * k + np.arange(GROUPS)
        labels[0, first + k] = 100 * k
    labels[0, first + frames] = EOS
    return {
        "input_ids": T(np.zeros((1, length, 2), np.int64)),
        "codec_ids": T(codec_ids),
        "codec_mask": T(codec_mask),
        "ref_mels": T(np.zeros((1, 40, 128), np.float32)),
        "text_embedding_mask": T(np.ones((1, length, 1), np.float32)),
        "codec_embedding_mask": T(np.ones((1, length, 1), np.float32)),
        "attention_mask": T(np.ones((1, length), np.int64)),
        "codec_0_labels": T(labels),
    }


class Losses:
    """Stands in for run.cross_entropy: records which target each logit row is scored against
    (logit rows are marked with their position) and returns 1.0, then 2.0."""

    def __init__(self):
        self.pairs = []

    def __call__(self, logits, targets):
        marks = logits.a[..., 0].reshape(-1).astype(int).tolist()
        self.pairs.append([(m, t) for m, t in zip(marks, targets.a.reshape(-1).tolist()) if t != -100])
        return float(len(self.pairs))


class ForwardLossTest(unittest.TestCase):
    def setUp(self):
        self.losses = Losses()
        self.original = run.cross_entropy
        run.cross_entropy = self.losses
        self.calls = []
        self.model = Namespace(device="cpu", dtype="float32", talker=FakeTalker(self.calls),
                               speaker_encoder=lambda mels: T(np.ones((mels.shape[0], HIDDEN), np.float32)))

    def tearDown(self):
        run.cross_entropy = self.original

    def test_text_embeddings_are_projected_to_the_talker_width(self):
        holder = {}
        loss = run.forward_loss(self.model, batch(frames=6), holder)
        self.assertAlmostEqual(loss, 1.0 + 0.3 * 2.0)
        self.assertEqual(self.calls[0], "text_projection")
        self.assertEqual(self.calls[1], ("talker", (1, 8 + 7 + 6 - 1, HIDDEN)))
        self.assertEqual(self.calls[2][:2], ("sub_talker", (6, HIDDEN)))  # one row per speech frame
        self.assertEqual(holder["speaker"].shape, (1, HIDDEN))

    def test_the_codec_bos_predicts_the_first_frame_and_each_frame_the_next(self):
        frames, text = 6, 7
        run.forward_loss(self.model, batch(frames=frames, text=text), {})
        bos = 8 + text - 2
        expected = [(bos + k, 100 * k) for k in range(frames)] + [(bos + frames, EOS)]
        self.assertEqual(self.losses.pairs[0], expected)

    def test_the_code_predictor_gets_the_hidden_state_that_predicted_each_frame(self):
        frames, text = 6, 7
        run.forward_loss(self.model, batch(frames=frames, text=text), {})
        bos = 8 + text - 2
        self.assertEqual(self.calls[2][2], [float(bos + k) for k in range(frames)])  # BOS for frame 0
        # Logit row j scores group j + 1 of the same frame: nothing shifted.
        expected = [(j + 1, 100 * k + j + 1) for k in range(frames) for j in range(GROUPS - 1)]
        self.assertEqual(self.losses.pairs[1], expected)


if __name__ == "__main__":
    unittest.main()
