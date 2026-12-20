# building-a-loom-app: an agent-owned app wants its brief in a file

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## An agent-owned app wants its brief IN A FILE, not in the call

`example-ttt` has an opponent: the agent that owns the app. `rules.ts` answers everything mechanical and asks one
question — which square to play — so the player can be a SUB-AGENT, and then the app id carries its name
(`example-ttt@player`) and the board lives exactly as long as that child's server.

Start it by reading the brief from disk:

    const dir = "<this library>/example-ttt";
    const brief = await read(dir + "/OPPONENT.md", { numbers: false });
    await startWorker.agent("player", Deno.cwd(), brief + "\n\nTHE APP DIRECTORY IS: " + dir);
    // ...and the app the child starts registers dir + "/assets", NOT dir: src/ is the hand-written half and
    // assets/ is what a build made (OPPONENT.md says so in the child's own words).

**`{numbers: false}` is the point.** `read()` numbers every line by default — which is what makes it right for
citing code and for a follow-up `edit` — and a brief with `1:` down its left margin is the corruption logged
three times in `loom-hq/docs/tracking/bugs/deferred/writing-a-payload-in-repl-code-is-a-trap.md`. Do NOT reach for
`Deno.readTextFile` instead: it has no binary guard and decodes lossily (10 bytes of PNG header come back as
three replacement characters and re-encode as 16), while `read` refuses a file that is not text. The unnumbered
read belongs on the verb that still refuses.

Two things this buys, and the second is the one worth designing around (Xiaohu, 2026-09-24):

- **The brief is maintainable.** It is reviewed, versioned and fixed in git rather than retyped from memory at
  every spawn. Every correction a player ever needed is already in `OPPONENT.md` — including the one below, which
  cost three wasted parent turns to discover.
- **It never enters the PARENT's context.** The text goes from the file into the child through a repl variable, so
  the parent spends no tokens holding a brief it wrote for someone else. A 60-line brief costs the parent one line
  of code. That is the general shape: a repl is where data can flow without passing through a transcript.

The cost, stated plainly: the parent's transcript no longer shows what the child was told, so reviewing a
misbehaving child means reading the file — and the file may have changed since. The child's own trace still holds
the exact words it was given.

### The rule that brief exists to carry: a player PARKS, it does not hand off

After sending its move, a player calls `wait()` instead of ending its turn. Ending a turn IS a handoff — it wakes
the parent to read "idle: will not continue until you message it" and decide nothing. Measured the first time this was played by a
human: three moves, three pointless parent turns. At Gomoku's forty moves it would be forty. `wait()` holds the
turn open and returns when the next question arrives, which is exactly what a player wants and costs the parent
nothing.
