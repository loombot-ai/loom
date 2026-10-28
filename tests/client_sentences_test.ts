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
 *   - the page handing a person the peer's log line, `socket closed: code=…`, as if it were the relay's sentence
 *     (test 4);
 *   - `#status` going on saying `connecting…` over a page that has already said why it has no link (test 5) -
 *     the half of the complaint a sentence alone does not fix, measured at 28 seconds on the live gate.
 */
import { assert, assertEquals } from "@std/assert";

type Status = {
  phase: string;
  why: string | null;
  closeCode?: number | null;
  closeReason?: string | null;
};

/** A door the page may draw: where it goes, and the words on it. */
type Door = { href: string; label: string; press?: () => void };

/** The sentence and at most one press the page is owed (`client/platform.relay.js`). */
type Plan = { say: { ok: boolean; why: string; repair: Door | null } };

const WHERE = { device: "0ff668d0c0946256c4282fc6ca7af3cd", accountOrigin: "https://loombot.test" };

interface Platform {
  relayWords(status: Status | null): string | null;
  closeStep(status: Status | null): string;
  closeAct(status: Status | null, where: { device: string; accountOrigin: string }): Plan;
  statusWord(said: boolean): string;
  linkSaid(): string;
  refusalAct(
    failure: { why?: string; status?: number },
    where: { device: string; accountOrigin: string },
  ): Plan;
  refusalSentence(failure: { why?: string } | null): string;
  leavingFor(status: Status | null): string | null;
  HANDSHAKE_DEADLINE_MS: number;
}

/**
 * THE MODULE, LOADED. Deno caches a module by URL, so the query is how a test asks for a page nobody has
 * touched - `linkSaid` reads module state (`saidWhy`), and the page's own globals must be in place first.
 */
async function page(): Promise<Platform> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://loombot.test";
  g.LOOM_CAPS_ACCOUNT = true;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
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

/** The body of one function, comments removed, so "it says X" is about CODE and not about the prose around it. */
function bodyOf(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  assert(at > 0, from + " is not in the file any more");
  const end = text.indexOf(to, at);
  assert(end > at, "the body of " + from + " could not be read");
  return text.slice(at, end).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

Deno.test("the page's own clock says it did not finish connecting - it does not blame the relay (R10)", async () => {
  const text = await source("platform.relay.js");
  // NO SENTENCE IN THIS FILE CLAIMS A REFUSAL ANY MORE - CODE, NOT PROSE: the comments around the three
  // sentences quote the old one on purpose, because the next reader has to know which words were wrong and why.
  // This is R10's whole finding in one assertion: the literal existed once, was true-ish for a refused dial, and
  // became false when the handshake deadline - a timer with no relay in it - was given the same words.
  assertEquals(
    commentsRemoved(text).includes("the relay refused this page"),
    false,
    "the refused sentence is back in client/platform.relay.js: something in this page is claiming a refusal again",
  );
  // THE CLOCK'S OWN WORDS, and they name the one fact it has: this page started a connection and the
  // connection did not finish. Mutant: any sentence mentioning the relay, or blaming the account.
  const sent = /const HANDSHAKE_EXPIRED_SENTENCE =\s*\n?\s*"([^"]+)"/.exec(text);
  assert(sent !== null, "the clock's sentence is not in client/platform.relay.js");
  const words = sent![1];
  assert(
    words.startsWith("this page did not finish connecting"),
    "the clock's sentence is not its own: " + words,
  );
  assertEquals(
    /relay|refused|account/i.test(words),
    false,
    "the clock's sentence names something it cannot know: " + words,
  );
  // AND IT IS THE SENTENCE THE CLOCK ACTUALLY HANDS OVER - not a string that exists and is unused.
  const expired = bodyOf(text, "function handshakeExpired(", "\nfunction stayActs(");
  assert(
    expired.includes("HANDSHAKE_EXPIRED_SENTENCE"),
    "handshakeExpired no longer ends at the clock's own sentence",
  );
  assertEquals(
    expired.includes("NOT_ADMITTED_SENTENCE"),
    false,
    "handshakeExpired still says a dial's words",
  );
  // AND IT IS SAID THROUGH THE ONE PATH EVERY REFUSAL USES, so it lands in the composer's line unchanged - and
  // with no press: a clock running out is not evidence about the machine, and the account page repairs machines.
  const p = await page();
  const plan = p.refusalAct({ why: words }, WHERE);
  assertEquals(plan.say.why, words, "the clock's sentence is not the one a person is shown");
  assertEquals(
    plan.say.repair,
    null,
    "the clock's sentence offers a press, and it has nothing to say about the account",
  );
});

Deno.test("THE RELAY'S OWN WORDS REACH THE PERSON - verbatim, off the close they came on (R11)", async () => {
  const p = await page();
  // A 1008 IS THE RELAY REFUSING THIS PAGE IN WORDS OF ITS OWN: "this device already serves as many browsers as
  // it can" is the ninth browser on a device (`object.ts` MAX_PEERS), and "the device ended this session" is the
  // machine hanging up. Both used to reach a screen as nothing at all - the page redialled into the same refusal.
  const said = "this device already serves as many browsers as it can";
  const refused: Status = {
    phase: "waiting",
    // THE PEER'S OWN LOG LINE, which is what `why` holds - and it is NOT what a person may be shown.
    why: 'socket closed: code=1008 reason="' + said + '"',
    closeCode: 1008,
    closeReason: said,
  };
  assertEquals(p.relayWords(refused), said, "the relay's words did not survive the status");
  assertEquals(p.closeStep(refused), "say", "a refusal the relay put in words is not said");
  const plan = p.closeAct(refused, WHERE);
  // VERBATIM: nothing added, nothing shortened, and in particular no reason word appended (contrast the absent
  // machine's line, which carries `why=no-machine` because that token is the account's own branch).
  assertEquals(plan.say.why, said, "the relay's sentence is not the one a person is shown");
  assertEquals(plan.say.ok, false, "a refusal was announced as success");
  assert(plan.say.repair !== null, "a relay refusal owes the account page as a press");
  assert(
    plan.say.repair!.href === "https://loombot.test/account?why=refused&device=" + WHERE.device,
    "the press does not name the machine and the branch: " + plan.say.repair!.href,
  );
  assertEquals(plan.say.repair!.label, "open the account page");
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
      why: 'socket closed: code=1008 reason="anything at all"',
      closeCode: 1008,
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
  assertEquals(
    conversation.split('platform.linkSaid() || "connecting…"').length - 1,
    3,
    "the status line does not ask what the page has concluded at all three places it starts over",
  );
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
