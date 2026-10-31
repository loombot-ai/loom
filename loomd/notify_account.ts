/**
 * THE HOSTED HALF OF A NOTIFICATION: THIS MACHINE TELLS THE ACCOUNT, AND THE ACCOUNT TELLS THE PERSON'S
 * BROWSERS (card t20261031-213512-50fb).
 *
 * WHY THE ACCOUNT AND NOT THIS MACHINE'S OWN KEY. The self-hosted path (`push.ts`, `push_web.ts`) is a key
 * this machine makes for itself and a subscription handed over a session's socket - one page, one machine,
 * one browser. The person, though, has ONE install of the account page (loombot.ai), and iOS allows one web
 * app per origin: a subscription that belongs to the PERSON cannot be stored by a machine the person has not
 * opened. So the account is the hub (`t20261025-042734-8733`, the owner's own decision), and this module is
 * the only place the machine talks to it about a notification.
 *
 * THE AUTHENTICATION IS THE MACHINE'S EXISTING ONE AND THERE IS NO SECOND ONE: the device session in
 * `<scope>/.loom/account.json` - the same bearer `POST /lease` renews and `POST /devices/<id>/revoke` sends -
 * and the path names the device that session already proves. The account resolves the PERSON from that
 * device row and sends to every subscription that person has, so the machine never learns an endpoint, a
 * push key or an account id: it says "this session needs you" and nothing else travels.
 *
 * WHAT LEAVES HERE IS A DECISION AND A NAME, never a transcript: a session ID (the account validates its
 * charset), one state word from a closed set, and the session's own title - the person's words about their
 * own session, the same string the panel shows. `notify.ts` is where that is decided; this file only carries
 * it. There is no parameter a transcript could reach this signature through, which is what
 * `tests/loomd_notify_account_test.ts` pins.
 */

/** The path one machine's notification takes on the account service. `devices*` is already a zone route there. */
export function hostedNotifyPath(deviceId: string): string {
  return "/devices/" + encodeURIComponent(deviceId) + "/notify";
}

/** The one body the account accepts: a session, a state word, and the session's name. */
export interface HostedNotice {
  readonly session: string;
  readonly state: string;
  /** The session's title, or "" when it has none - the account falls back to the id. */
  readonly name: string;
}

/** Where this machine is signed in, and with what. Read from `account.ts`'s file and never from anywhere else. */
export interface HostedDeps {
  /** The account service's origin, no trailing slash (`accountOrigin()`). */
  readonly origin: string;
  /** The device this session belongs to - the id the credential was minted for. */
  readonly deviceId: string;
  /** THE DEVICE SESSION: the bearer, and the whole of the credential. Never logged, never in a URL. */
  readonly session: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * HOW LONG A NOTIFICATION MAY TAKE BEFORE IT IS ABANDONED. It is fire-and-forget from a 250ms tick, so the
 * number is about not piling up work, not about a person's patience: the account answers as soon as it has
 * handed the pushes to the push service, and a machine whose account is unreachable simply says nothing.
 */
export const HOSTED_TIMEOUT_MS = 5000;

/**
 * TELL THE ACCOUNT. Answers a VERDICT - "" when the account took it, an English sentence when it did not -
 * and NEVER throws: this runs from the tick that drives every socket, and a notification that cannot be sent
 * is a line in the log rather than an exception in the loop (`renewLeaseOnFile`'s rule, one file over).
 */
export async function sendHostedNotice(
  deps: HostedDeps,
  notice: HostedNotice,
): Promise<string> {
  const doFetch = deps.fetch ?? fetch;
  const origin = deps.origin.replace(/\/+$/, "");
  let answer: Response;
  try {
    answer = await doFetch(origin + hostedNotifyPath(deps.deviceId), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // THE CREDENTIAL IS A HEADER AND NEVER A QUERY: a URL ends up in logs, a header does not.
        authorization: "Bearer " + deps.session,
        // AND IT MUST NOT BE STORED BY ANYTHING IN BETWEEN: this is a machine's capability.
        "cache-control": "no-store",
      },
      body: JSON.stringify(notice),
      signal: AbortSignal.timeout(deps.timeoutMs ?? HOSTED_TIMEOUT_MS),
    });
  } catch (e) {
    return "the account service is unreachable (" +
      (e instanceof Error ? e.message : String(e)) + ")";
  }
  // THE BODY IS READ AND DROPPED, and a proxy's HTML error page must not become a `SyntaxError` in a log line
  // (2026-10-20, finding 12 of card t20261020-0844: the same trap, measured on the sign-in paths).
  const body = (await answer.json().catch(() => ({}))) as {
    sent?: number;
    subscriptions?: number;
    error?: string;
    message?: string;
  };
  if (answer.ok) return "";
  return "the account answered " + answer.status + " " + (body.error ?? "without a reason") +
    (body.message === undefined ? "" : " - " + body.message);
}
