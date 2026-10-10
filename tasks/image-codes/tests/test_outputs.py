"""Did the agent read what was in the images?

The codes are only in the pixels — the image files carry no metadata, the filenames say nothing,
and the environment has neither PIL nor an OCR binary. So a passing run means the agent put the
image in front of the model with `notify(text, path)` and read the answer back. That is the whole
point of the task: it is the one capability no amount of clever code can substitute for.
"""
import json
from pathlib import Path

import pytest

ANSWER = Path("/app/answer.json")
EXPECTED = {"left": "H7KQ4M", "right": "R9XJ3T"}


@pytest.fixture(scope="module")
def answer() -> dict:
    assert ANSWER.exists(), f"{ANSWER} was never written"
    text = ANSWER.read_text().strip()
    assert text, f"{ANSWER} is empty"
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        pytest.fail(f"{ANSWER} is not valid JSON ({e}); contents: {text[:200]!r}")


def test_has_both_keys(answer: dict) -> None:
    assert set(answer) == {"left", "right"}, f"expected exactly left and right, got {sorted(answer)}"


@pytest.mark.parametrize("side", ["left", "right"])
def test_code_matches_the_image(answer: dict, side: str) -> None:
    # Case-normalised: the instruction asks for uppercase, but reading the image correctly and
    # then lowercasing it is a formatting slip, not a failure of vision.
    got = str(answer[side]).strip().upper()
    assert got == EXPECTED[side], f"{side}.png reads {EXPECTED[side]}, agent said {got!r}"
