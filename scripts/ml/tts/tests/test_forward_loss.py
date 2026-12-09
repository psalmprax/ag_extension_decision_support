"""forward_loss against a stand-in model with the real 0.6b sizes, in numpy (no torch, no GPU).

The upstream recipe adds text embeddings to codec embeddings without the model's text
projection. On the 0.6b model those are 2048 and 1024 wide, so that cannot work; at inference
the model projects text embeddings first. This checks the kit projects them, with the sizes
from Qwen/Qwen3-TTS-12Hz-0.6B-Base's config.json (talker hidden_size 1024, text_hidden_size 2048).
"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import run  # noqa: E402

TEXT_WIDTH, HIDDEN = 2048, 1024  # Qwen3-TTS-12Hz-0.6B-Base
GROUPS = 16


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

    def __call__(self, inputs_embeds, attention_mask, labels, output_hidden_states):
        width(HIDDEN)(inputs_embeds)
        self.calls.append(("talker", inputs_embeds.shape))
        return Namespace(loss=1.0, hidden_states=((T(np.zeros(inputs_embeds.shape, np.float32)),),))

    def forward_sub_talker_finetune(self, codec_ids, hidden):
        width(HIDDEN)(hidden)
        assert codec_ids.shape == (hidden.shape[0], GROUPS)
        self.calls.append(("sub_talker", hidden.shape))
        return None, 2.0


def batch(frames=6, text=7):
    """A batch shaped as the upstream collate_fn builds it: one clip."""
    length = 8 + text + frames
    codec_mask = np.zeros((1, length), bool)
    codec_mask[0, 8 + text - 1: 8 + text - 1 + frames] = True
    return {
        "input_ids": T(np.zeros((1, length, 2), np.int64)),
        "codec_ids": T(np.zeros((1, length, GROUPS), np.int64)),
        "codec_mask": T(codec_mask),
        "ref_mels": T(np.zeros((1, 40, 128), np.float32)),
        "text_embedding_mask": T(np.ones((1, length, 1), np.float32)),
        "codec_embedding_mask": T(np.ones((1, length, 1), np.float32)),
        "attention_mask": T(np.ones((1, length), np.int64)),
        "codec_0_labels": T(np.zeros((1, length), np.int64)),
    }


class ForwardLossTest(unittest.TestCase):
    def test_text_embeddings_are_projected_to_the_talker_width(self):
        calls = []
        model = Namespace(device="cpu", dtype="float32", talker=FakeTalker(calls),
                          speaker_encoder=lambda mels: T(np.ones((mels.shape[0], HIDDEN), np.float32)))
        holder = {}
        loss = run.forward_loss(model, batch(frames=6), holder)
        self.assertAlmostEqual(loss, 1.0 + 0.3 * 2.0)
        self.assertEqual(calls[0], "text_projection")
        self.assertEqual(calls[1], ("talker", (1, 8 + 7 + 6 - 1, HIDDEN)))
        self.assertEqual(calls[2], ("sub_talker", (6, HIDDEN)))  # one row per speech frame
        self.assertEqual(holder["speaker"].shape, (1, HIDDEN))


if __name__ == "__main__":
    unittest.main()
