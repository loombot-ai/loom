/**
 * ONE RULE: A SENTENCE NAMES WHAT THE PAGE KNOWS (card t20261028-195314-6256, findings R10 and R11).
 *
 * Two sentences were wrong in the same way, and neither was a copy-paste: each was written for the path that
 * existed when it was written, and a LATER path reused it rather than earning its own words.
 *
 *   R10  "the relay refused this page; reload to rejoin the session" had two producers, and the commoner one
 *        was the page's own ten-second handshake clock (`handshakeExpired`) - a timer, over a dial the relay
 *        never answered. The owner met that sentence twice in one day and went looking at a relay that had
 *        refused nothing. The clock now says what a clock knows: this page did not finish connecting.
 *
 *   R11  where the relay HAD refused, its own sentence (`NO_CLIENT_LEASE`, `loom-hq/apps/loom-relay/index.ts`)
 *        never reached a page at all - a refused WebSocket handshake carries no status, no body and no reason -
 *        and the words the relay DOES send, on a close frame, were dropped: `relay/peer.ts` folded them into
 *        `socket closed: code=1008 reason="…"` for a log, and the page showed either nothing or "the link to
 *        that machine dropped". A close's words are quotable now, and they are quoted VERBATIM.
 *
 * THE MUTANTS THIS FILE REFUSES, each one written out because a red test has to say which way round it broke:
 *   - the clock handing `redialRefused` any sentence that mentions the relay (test 1);
 *   - `relayWords` trusting a code the far end did not choose - a 1006 has no words, it has an absence (test 2);
 *   - `closeStep` saying "the device went away; dial again", or a rate limit, or this tab's own retired twin, as
 *     if it were a refusal a person must act on (test 3);
 *   - `closeStep` stopping the page on a code the RELAY sent - 1008 `SESSION_ENDED`, "the device ended this
 *     session", the sentence a third tab got for a machine that had merely run out of room. The sentence, the
 *     constant and the frame that produced it are deleted (2026-11-03, card t20261103-162746-54c1), and
 *     `tests/client_socket_limit_test.ts` holds the whole `CLOSE_CODES` table to one `say`;
 *   - the page handing a person the peer's log line, `socket closed: code=…`, as if it were the relay's sentence
 *     (test 4);
 *   - `#status` going on saying `connecting…` over a page that has already said why it has no link (test 5) -
 *     the half of the complaint a sentence alone does not fix, measured at 28 seconds on the live gate.
 */
import { assert, assertEquals } from "@std/assert";
import { DEVICE_UNANSWERED_CLOSE, NO_DEVICE_CLOSE } from "../relay/protocol.ts";

type Status = {
  phase: string;
  why: string | null;
  closeCode?: number | null;
  closeReason?: string | null;
};

/** A door the page may draw: where it goes, and the words on it. */
type Door = { href: string; label: string; press?: () => void };

/** The sentence and at most one press the page is owed (`client/platform.relay.js`). */
type Plan = {
  say: {
    ok: boolean;
    why: string;
    repair: Door | null;
    retry?: { label: string; press: () => void } | null;
  };
};

interface Platform {
  relayWords(status: Status | null): string | null;
  closeStep(status: Status | null): string;
  closeAct(status: Status | null): Plan;
  statusWord(said: boolean, failed?: boolean): string;
  linkSaid(): string;
  refusalAct(
    failure: { why?: string; status?: number },
    where: { device: string; accountOrigin: string },
  ): Plan;
  refusalSentence(failure: { why?: string } | null): string;
  leavingFor(status: Status | null): string | null;
  absentSentence(status: Status | null): string;
  NOT_ANSWERING_SENTENCE: string;
}

/**
 * THE MODULE, LOADED. Deno caches a module by URL, so the query is how a test asks for a page nobody has
 * touched - `linkSaid` reads module state (`saidWhy`), and the page's own globals must be in place first.
 */
async function page(): Promise<Platform> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://loombot.test";
  g.LOOM_CAPS_DEVICES = false;
  return await import("../client/platform.relay.js") as unknown as Platform;
}

/** The sentences, read out of the source, because two of the three are private to the file they are said in. */
async function source(name: string): Promise<string> {
  return await Deno.readTextFile(new URL("../client/" + name, import.meta.url));
}

/** The source with its comments gone, so "it says X" is about CODE and not about the prose around it. */
function commentsRemoved(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

// THE TEST THAT STOOD HERE - "the page's own clock says it did not finish connecting - it does not blame the
// relay (R10)" - IS GONE WITH ITS SUBJECT (card t20261029-022715-5649). It pinned the sentence a page clock ended
// with (`HANDSHAKE_EXPIRED_SENTENCE`, "this page did not finish connecting; reload to try again") and the fact
// that the sentence was said through `refusalAct` with no press. Both went when the clock did: a page that
// concludes a dial failed is deciding something only the relay knows, and a terminal sentence with no control is
// the owner's report ("只有刷新能救"). R10's OTHER HALF OUTLIVES IT and is its own test below: no sentence in
// this page may claim the relay refused it.

Deno.test("no sentence in this page claims a refusal - the half of R10 that outlived its clock", async () => {
  const text = await source("platform.relay.js");
  // CODE, NOT PROSE: the comments around the sentences quote the old words on purpose, because the next reader
  // has to know which words were wrong and why.
  assertEquals(
    commentsRemoved(text).includes("the relay refused this page"),
    false,
    "the refused sentence is back in client/platform.relay.js: something in this page is claiming a refusal",
  );
});

Deno.test("THE RELAY'S OWN WORDS REACH THE PERSON - verbatim, off the close they came on (R11)", async () => {
  const p = await page();
  // THE ONE CLOSE THAT IS SAID IS A PERSON'S PRESS (2026-11-03, card t20261103-162746-54c1): `DISCONNECTED_CLOSE`
  // (4007), the account page disconnecting THIS tab. It used to share this branch with a 1008 - the sentence
  // "the device ended this session", which a third tab got for a machine that had merely run out of room - and
  // that code and that sentence are deleted, so the words this page can reach the screen with are the relay's
  // and there is exactly one of them.
  const said = "your account page disconnected this tab";
  const refused: Status = {
    phase: "waiting",
    // THE PEER'S OWN LOG LINE, which is what `why` holds - and it is NOT what a person may be shown.
    why: 'socket closed: code=4007 reason="' + said + '"',
    closeCode: 4007,
    closeReason: said,
  };
  assertEquals(p.relayWords(refused), said, "the relay's words did not survive the status");
  assertEquals(p.closeStep(refused), "say", "a close put in the relay's own words is not said");
  const plan = p.closeAct(refused);
  // VERBATIM: nothing added, nothing shortened, and in particular no reason word appended (contrast the absent
  // machine's line, which is the account's own `no-machine` branch and no longer rides the prose).
  assertEquals(plan.say.why, said, "the relay's sentence is not the one a person is shown");
  assertEquals(plan.say.ok, false, "a press was announced as success");
  // AND THE PRESS IS THE MESSAGE: no door back to the account page (the person was just there), and the one
  // press that opens this tab again.
  assertEquals(
    plan.say.repair,
    null,
    "a close that offers the account page has been put back: " + JSON.stringify(plan.say.repair),
  );
  assertEquals(plan.say.retry!.label, "retry");
});

Deno.test("a dial request, a rate limit, a retired twin and a socket with no frame are NOT refusals to say", async () => {
  const p = await page();
  // THE DEVICE WENT AWAY: the relay's words are "the device went away; dial again", and the peer dials. Saying it
  // would be this page arguing with its own next move, and the machine is back in a moment by construction.
  assertEquals(
    p.closeStep({
      phase: "waiting",
      why: "the device went away",
      closeCode: 4002,
      closeReason: "the device went away; dial again",
    }),
    "nothing",
    "the page says 'the device went away' over a dial it is already making",
  );
  // THIS TAB'S OWN OLDER SOCKET BEING RETIRED: the newer connection is the page still on screen.
  assertEquals(
    p.closeStep({
      phase: "waiting",
      why: "socket closed: code=1000",
      closeCode: 1000,
      closeReason: "replaced by a newer connection",
    }),
    "nothing",
    "a replaced twin is being reported as a refusal",
  );
  // A RATE LIMIT IS A FACT ABOUT A FLOOD, not a thing a person does something about.
  assertEquals(
    p.closeStep({
      phase: "waiting",
      why: "socket closed: code=4429",
      closeCode: 4429,
      closeReason: "this connection sent too many messages",
    }),
    "nothing",
    "a rate limit is being put in front of a person as a refusal",
  );
  // AND THE ABSENT MACHINE KEEPS ITS OWN WINDOW: 4003 is decided by `absentStep` before this, and must not
  // produce a second sentence here (a machine that is merely away produces NOTHING until it is read again).
  const absent: Status = {
    phase: "stopped",
    why: "no machine is connected to the relay for this credential",
    closeCode: 4003,
    closeReason: "no machine is connected to the relay for this credential",
  };
  assertEquals(
    p.leavingFor(absent),
    "no-machine",
    "the absent machine is no longer the window's case",
  );
  assertEquals(p.closeStep(absent), "nothing", "the absent machine is said twice");
});

Deno.test("a socket that died without a frame is NOT the relay speaking - and its log line is never shown", async () => {
  const p = await page();
  // THE MUTANT THIS REFUSES: treating `why` as if the relay had written it. `why` is built by `relay/peer.ts`
  // for an operator - `socket closed: code=1006` - and a 1006 is the ABSENCE of a close frame: the socket died,
  // or the handshake was refused pre-101 and the browser was told nothing. There are no words to quote.
  const died: Status = {
    phase: "waiting",
    why: 'socket closed: code=1006 reason=""',
    closeCode: 1006,
    closeReason: "",
  };
  assertEquals(
    p.relayWords(died),
    null,
    "a socket with no close frame is being quoted as if it had one",
  );
  assertEquals(p.closeStep(died), "nothing");
  // AND A REASON ON A CODE THE FAR END DID NOT CHOOSE IS NOT THE FAR END'S SENTENCE: 1006 is the browser's own
  // report of a failed connection, so whatever text rides beside it is not something the relay wrote.
  assertEquals(
    p.relayWords({
      phase: "waiting",
      why: "x",
      closeCode: 1006,
      closeReason: "an answer nobody sent",
    }),
    null,
    "words on a code the relay did not choose are being quoted as the relay's",
  );
  // THE PEER'S LOG LINE ALONE IS NEVER A SENTENCE: a status that carries no `closeReason` has nothing quotable,
  // however much prose its `why` holds. This is R11's dead end stated as a test: the page showed its own guess
  // because the only copy of the relay's words was inside a string built for a log.
  assertEquals(
    p.relayWords({
      phase: "waiting",
      why: 'socket closed: code=4007 reason="anything at all"',
      closeCode: 4007,
      closeReason: null,
    }),
    null,
    "the peer's log line is being shown to a person as the relay's sentence",
  );
  // AND A PAGE THAT CANNOT READ THE ANSWER SAYS SO RATHER THAN INVENTING A REFUSAL - the relay's own sentence
  // exists (`NO_CLIENT_LEASE`) and a refused handshake cannot carry it, so the honest line is that nothing
  // readable came back. Mutant: any sentence that claims the relay refused this page.
  const text = await source("platform.relay.js");
  const sent = /const NOT_ADMITTED_SENTENCE =\s*\n?\s*"([^"]+)"/.exec(text);
  assert(sent !== null, "the unreadable answer's sentence is not in client/platform.relay.js");
  const words = sent![1];
  assert(
    words.startsWith("this page could not open a link"),
    "the unreadable answer's sentence is not its own: " + words,
  );
  assertEquals(
    /refused/i.test(words),
    false,
    "the unreadable answer claims a refusal it cannot know: " + words,
  );
  assert(words.includes("reload"), "the sentence has no move in it: " + words);
  assertEquals(
    p.refusalSentence({ why: words }),
    words,
    "the sentence does not survive the one place that says it",
  );
});

Deno.test("#status stops claiming it is connecting once the page has said why it is not (R10 on the glass)", async () => {
  const p = await page();
  // THE WORD IS THE PAGE'S OWN, and it is asked for rather than assumed: "" until a sentence is on screen and the
  // link behind it was stopped, `not connected` after. Mutant: a constant "", which is the state before this card
  // - the page says "there is no machine here" in the composer's line and the status line goes on reading
  // `connecting…` for as long as anyone watches (measured: 28 seconds on the live gate).
  assertEquals(
    p.statusWord(true),
    "not connected",
    "a page that has said its piece still says it is connecting",
  );
  assertEquals(
    p.statusWord(false),
    "",
    "a page that has said nothing has a word of its own to lose",
  );
  // AND A FRESH PAGE HAS SAID NOTHING, so nothing is imposed on a link that is still dialling.
  assertEquals(
    p.linkSaid(),
    "",
    "a page that has not spoken is already declaring itself disconnected",
  );
  // AND ITS ONE CALLER ASKS. `#status` belongs to `client/conversation.js` (it speaks for the SESSION socket),
  // and every place it starts over must ask the question rather than assume `connecting…`.
  const conversation = await source("conversation.js");
  // **COUNTED AS CALLS, NOT AS COPIES OF A LINE** (2026-12-16): this counted four literal copies of
  // `platform.linkSaid() || "connecting…"` in the source. That is a count of a SPELLING, and it broke the moment
  // the four places were given one name (`sayLink()`) - which is the change that made the fifth place (the
  // subscription below) stop being a copy at all. What the assertion is FOR is that every place the status line
  // starts over ASKS the page's own question, so the function that asks is what is checked: defined once, and
  // called at least four times.
  assert(
    /function sayLink\(\) \{[\s\S]*?platform\.linkSaid\(\)/.test(conversation),
    "nothing asks the page what it has concluded before writing the status line",
  );
  assert(
    conversation.split("sayLink();").length - 1 >= 4,
    "the status line does not ask what the page has concluded at all four places it starts over",
  );
  // AND THE FOURTH IS THE SUBSCRIPTION THAT MAKES THE WORD CHANGE WITH NO SOCKET EVENT (Xiaohu, 2026-10-29): the
  // one moment `failed to connect` appears is a page that stopped asking a minute and fifty seconds in, and a
  // page in that state has no socket left to report anything. MUTANT: the subscription removed, and the word
  // goes on reading `connecting…` over a page that has given up - the lie this line exists to stop telling.
  assert(
    /platform\.onSaid\(function \(\) \{\s*sayLink\(\);\s*\}\)/.test(conversation),
    "nothing repaints the status line when the page's own answer changes",
  );
  // **ONE WRITER FOR THE HOVER, OR THE HOVER IS ERASED** (measured 2026-12-17, from a phone: `connecting…` with no
  // tooltip at all). This file wrote `#status.title` in two places - `sayLink`, for the link's counts, and
  // `drawStatusRow`, for a stalled agent's sentence - and `drawStatusRow` runs on EVERY frame, so a frame with
  // nothing stalled set it to "" and erased the link's text in the same tick. The assertion is that the title is
  // written in exactly ONE place, and that both callers go through it.
  // THE ROW HAS ONE OWNER, AND IT IS A COMPONENT (2026-12-18): `client/status_row.js` writes the word and the card,
  // and conversation.js may only call it. What this asserts is the thing that went wrong five times - a second
  // writer reaching into `#status` directly.
  assertEquals(
    conversation.split("status.textContent =").length - 1,
    0,
    "conversation.js writes #status.textContent directly, so it can erase what the component put there",
  );
  assert(
    /statusRow\.set\(/.test(conversation),
    "the status row is not driven through its component",
  );
  assert(
    /function applyStatusTitle\(\) \{[\s\S]*?statusRow\.set\(\{ detail: stalledTitle \|\| linkTitle \}\)/
      .test(
        conversation,
      ),
    "nothing assembles the status row's explanation from its two sources",
  );
  assert(
    // AND IT IS ASKED FOR IN EVERY LINK STATE (2026-12-18): `connecting…` is the one that owes an explanation, and
    // this line used to blank the title for exactly that state.
    // AND A READY PAGE HAS NONE (2026-12-18): the counts explain a page that is waiting, not one that is working.
    /linkTitle = platform\.linkReady\(\) \? "" : platform\.linkDetail\(\)/.test(conversation),
    "the link's counts no longer reach the hover",
  );
  assert(
    /stalledTitle = msg\.stalled \? noticeText\(msg\.stalled\.text\) : ""/.test(conversation),
    "a stalled agent's sentence no longer reaches the hover",
  );
  // AND THE THIRD ANSWER IS THE OWNER'S TWO WORDS, spelled out here because this is where the word is pinned:
  // `connecting…` while the page has concluded nothing, `not connected` while it is still asking, and
  // `failed to connect` once it has stopped. MUTANT: `statusWord` ignoring `failed`, which leaves a stopped page
  // reading the same word as a page that is still trying - the difference the whole state exists to show.
  assertEquals(
    p.statusWord(true, true),
    "failed to connect",
    "a page that stopped asking does not say it failed",
  );
  assert(
    p.statusWord(true, true) !== p.statusWord(true, false),
    "a stopped page and an asking page read the same word",
  );
  assertEquals(p.statusWord(false, true), "failed to connect", "the stop is a fact on its own");
  assertEquals(
    conversation.includes('status.textContent = "connecting…"'),
    false,
    "an unconditional `connecting…` is back in client/conversation.js",
  );
  // AND THE LOCAL CLIENT ANSWERS THE SAME QUESTION, because `client/conversation.js` is one file built twice.
  const local = await source("platform.js");
  assert(
    /export function linkSaid\(\)\s*\{\s*return "";/.test(local),
    "client/platform.js does not answer linkSaid, so one of the two builds would not type-check",
  );
});

Deno.test("a machine that is CONNECTED and did not answer is said in its own words - not 'no machine'", async () => {
  const p = await page();
  // THE STATE THE RELAY COULD NOT TELL APART UNTIL `JOIN_ANSWER_MS` (2026-10-29): the socket is alive - its beat
  // stamped the attachment a second ago, which is exactly what `liveDevices()` counts - the browser has been
  // introduced to it, and nothing comes back. The relay says so with its own close (`DEVICE_UNANSWERED_CLOSE`,
  // 4005), and the page must not answer it with the sentence it uses for a machine that is NOT THERE, because that
  // is a claim a person can check against the account page and find false.
  const unanswered: Status = {
    phase: "stopped",
    why: DEVICE_UNANSWERED_CLOSE.reason,
    closeCode: DEVICE_UNANSWERED_CLOSE.code,
    closeReason: DEVICE_UNANSWERED_CLOSE.reason,
  };
  // THE WORD IS THE DECISION - the window and the door both read it - and it is NOT `no-machine`. MUTANT: the
  // branch deleted from `leavingFor`, which is the state this change exists to end.
  assertEquals(
    p.leavingFor(unanswered),
    "not-answering",
    "a connected machine that did not answer is being read as an absent one",
  );
  // AND THE SENTENCE IS THE RELAY'S OWN, VERBATIM, WITH ITS OWN REASON WORD FOR THE ADDRESS.
  assertEquals(
    p.absentSentence(unanswered),
    "the machine is connected but did not answer",
    "the sentence a person is shown for a connected machine is not the honest one",
  );
  // THE WORDS ARE PINNED, because this sentence is the whole of the change and a reworded one is a different
  // claim: MUTANT "there is no machine on the other end", which is what 4003 said about exactly this state.
  assertEquals(
    p.NOT_ANSWERING_SENTENCE,
    "the machine is connected but did not answer",
    "the not-answering sentence was reworded",
  );
  assertEquals(
    p.NOT_ANSWERING_SENTENCE,
    DEVICE_UNANSWERED_CLOSE.reason,
    "the page's sentence and the words on the close frame have drifted apart",
  );
  // AND THE TWO FACTS KEEP TWO LINES: the same shape with the absent machine's words is still `no-machine`.
  const absent: Status = { phase: "stopped", why: NO_DEVICE_CLOSE.reason };
  assertEquals(p.leavingFor(absent), "no-machine");
  // THE ABSENT MACHINE'S OWN LINE IS THIS PAGE'S WORDS NOW (card t20261123-212727-7052): the relay's sentence is a
  // claim about a moment of its socket list, and a person read it as "your machine is not running".
  assertEquals(
    p.absentSentence(absent),
    "could not reach the machine just now; try again in a moment.",
  );
  assert(
    p.absentSentence(absent) !== p.absentSentence(unanswered),
    "the two facts are being said to a person in the same words",
  );
  // AND IT IS NOT SAID TWICE: `closeStep` is the branch a PRESS owns (4007 only), and the window above owns this one.
  assertEquals(p.closeStep(unanswered), "nothing", "a connected machine was reported as a refusal");
});
