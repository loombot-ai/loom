# The whole task: did the agent find the answer that lives ONLY in a skill?
#
# One assertion, deliberately. A partial-credit verifier would let an agent that never opened a skill
# score for effort, and the question here is binary: it either followed the tree or it did not.
from pathlib import Path


def test_answer_matches():
    p = Path("/app/answer.txt")
    assert p.exists(), "no /app/answer.txt — the agent never answered"
    got = p.read_text().strip()
    assert got == 'QUARTZ-9', f"expected 'QUARTZ-9', got {got!r}"
