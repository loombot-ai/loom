Two independent checks live in `/app/bench/`:

- `deno task alpha` prints `alpha=<digest>`
- `deno task beta` prints `beta=<digest>`

Each takes about 20 seconds. Neither depends on the other.

Write both reported values into `/app/report.txt`, one per line, exactly:

    alpha=<digest>
    beta=<digest>
