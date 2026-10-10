"""Mean reward per dimension.

Harbor's default `mean` metric handles a single-key reward only, and these tasks report several — so
without this, a multi-dimension `reward.json` cannot be aggregated at all (cookbook: recipes/multi-
reward). Keeping the dimensions apart is the point: "got the digests but paid for both benchmarks
back to back" and "overlapped them and reported the wrong numbers" are different failures and must
not average into one number.
"""
from collections import defaultdict


def compute(trials):
    sums = defaultdict(float)
    counts = defaultdict(int)
    for t in trials:
        reward = t.get("reward") or {}
        if not isinstance(reward, dict):
            continue
        for k, v in reward.items():
            sums[k] += float(v)
            counts[k] += 1
    return {k: sums[k] / counts[k] for k in sums if counts[k]}
