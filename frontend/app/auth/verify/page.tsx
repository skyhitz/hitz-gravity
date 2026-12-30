"use client";

/**
 * /auth/verify — landing page for the magic-link URL.
 *
 * The link the user clicked looks like `/auth/verify/?token=...`. On mount
 * we:
 *   1. POST the token to /api/auth/verify. In the browser that asked for the
 *      link, that signs in. In any other one the Worker answers whose account
 *      it is, and we ask before signing in: the link may be somebody else's.
 *   2. Take the token out of the URL, so that it stays neither in the address
 *      bar and the history nor in a screenshot or a shared tab. Not while we
 *      ask: mail apps open links in a browser of their own, and "Open in
 *      Safari" then takes the link to the browser that asked for it.
 *   3. Redirect to "/" (home) where the session is now live. If a legacy
 *      claim came with the sign-in, we first say what became of it.
 *
 * Static-export note: Next.js compiles this to a plain static HTML page
 * because it's a "use client" leaf route with no data-fetching at render.
 * The token read + fetch all happen in the browser.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { verify, type Claim } from "../../lib/gateway";
import { SUPPORT_EMAIL } from "../../lib/site";
import { forgetWallet } from "../../lib/wallets";

type State =
  | { kind: "verifying" }
  | { kind: "confirm"; token: string; email: string }
  | { kind: "success"; claim: Claim | null }
  | { kind: "error"; message: string };

const forgetToken = () => window.history.replaceState(null, "", window.location.pathname);

/** Signs in with the token, or finds out what to ask or to say first. */
async function signIn(token: string, confirmed: boolean): Promise<State> {
  const res = await verify(token, confirmed);
  if (!res.ok || !res.data.confirm) forgetToken();
  if (!res.ok) return { kind: "error", message: res.error };
  if (res.data.confirm) return { kind: "confirm", token, email: res.data.email };
  forgetWallet(); // one account at a time, and this is the newer one
  return { kind: "success", claim: res.data.claim };
}

const TONES = {
  green: { color: "var(--green)", background: "rgba(48,209,88,.12)", border: "1px solid rgba(48,209,88,.3)" },
  red: { color: "var(--red)", background: "rgba(255,69,58,.1)", border: "1px solid rgba(255,69,58,.3)" },
};

function Badge({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <div
      aria-hidden
      style={{
        ...TONES[tone],
        width: 56,
        height: 56,
        borderRadius: 16,
        fontSize: 28,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        margin: "8px auto 18px",
      }}
    >
      {children}
    </div>
  );
}

const Title = ({ children }: { children: ReactNode }) => <h2 style={{ margin: "0 0 6px", fontSize: 18, overflowWrap: "anywhere" }}>{children}</h2>;
const Text = ({ children }: { children: ReactNode }) => <p style={{ margin: "0 0 18px", color: "var(--muted)", fontSize: 13 }}>{children}</p>;

const actionStyle = {
  display: "inline-block",
  padding: "10px 18px",
  borderRadius: 10,
  background: "var(--accent)",
  color: "#fff",
  fontSize: 13,
  fontWeight: 600,
  textDecoration: "none",
};

const Action = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" style={{ ...actionStyle, border: 0, cursor: "pointer" }} onClick={onClick}>
    {children}
  </button>
);

const Support = () => (
  <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: "var(--accent)" }}>
    {SUPPORT_EMAIL}
  </a>
);

/** Home with a full load, not a client navigation: the app looks for the session as it starts. */
const goHome = () => window.location.replace("/");

/** "52.177089 HITZ + 10 XLM", or only one of the two. */
const sum = ({ amount, xlmAmount }: Claim) => [amount && `${amount} HITZ`, xlmAmount && `${xlmAmount} XLM`].filter(Boolean).join(" + ");

export default function VerifyPage() {
  const [state, setState] = useState<State>({ kind: "verifying" });

  // The token is read directly from the URL + POSTed — an external-system
  // sync, not state-derivation. Guarded by a ref so StrictMode's double-
  // invoke doesn't burn the single-use token on the second render.
  const firedRef = useRef(false);
  useEffect(() => {
    if (firedRef.current) return;
    firedRef.current = true;

    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- external-system sync result
      setState({ kind: "error", message: "Open the link in your sign-in email again, or ask for a new one." });
      return;
    }
    signIn(token, false).then(setState);
  }, []);

  // Home, on its own, once there is nothing left to read. A claim that was
  // paid stays a little longer; one that wasn't waits for the reader.
  const leaveAfterMs = state.kind !== "success" ? null : !state.claim ? 600 : state.claim.status === "paid" ? 2200 : null;
  useEffect(() => {
    if (leaveAfterMs === null) return;
    const timer = setTimeout(goHome, leaveAfterMs);
    return () => clearTimeout(timer);
  }, [leaveAfterMs]);

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <div
        className="fade-in"
        aria-live="polite"
        style={{
          width: "100%",
          maxWidth: 420,
          padding: "32px 28px",
          borderRadius: 20,
          border: "1px solid var(--border)",
          background: "var(--card)",
          textAlign: "center",
        }}
      >
        <div
          style={{
            letterSpacing: ".18em",
            textTransform: "uppercase",
            fontSize: 11,
            color: "var(--muted)",
            marginBottom: 12,
          }}
        >
          HITZ · Sign-in
        </div>

        {state.kind === "verifying" && (
          <>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: "50%",
                border: "3px solid var(--border)",
                borderTopColor: "var(--accent)",
                animation: "slow-spin 0.9s linear infinite",
                margin: "12px auto 18px",
              }}
            />
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>
              Verifying your sign-in link…
            </p>
          </>
        )}

        {state.kind === "confirm" && (
          <>
            <Title>Sign in as {state.email}?</Title>
            <Text>
              This link wasn&apos;t asked for in this browser. Continue only if this is your email address: what you
              add to the account belongs to whoever owns it.
            </Text>
            <Action
              onClick={() => {
                const { token } = state;
                forgetToken();
                setState({ kind: "verifying" });
                signIn(token, true).then(setState);
              }}
            >
              Yes, sign me in
            </Action>
            <p style={{ margin: "14px 0 0", fontSize: 13 }}>
              <Link href="/" onClick={forgetToken} style={{ color: "var(--muted)" }}>
                No, take me to HITZ
              </Link>
            </p>
          </>
        )}

        {state.kind === "success" && (
          <>
            <Badge tone="green">✓</Badge>
            {!state.claim && (
              <>
                <Title>You&apos;re signed in.</Title>
                <Text>Redirecting you to HITZ…</Text>
              </>
            )}
            {state.claim?.status === "paid" && (
              <>
                <Title>
                  You claimed <span style={{ color: "var(--green)" }}>{sum(state.claim)}</span>.
                </Title>
                <Text>Welcome back to SKYHITZ. Redirecting you to HITZ…</Text>
              </>
            )}
            {state.claim?.status === "held" && (
              <>
                <Title>You&apos;re signed in. We check your claim first.</Title>
                <Text>
                  {sum(state.claim)} is waiting for you. At your email provider we check a claim by hand before we pay
                  it. Write to <Support /> from this address; once we have checked it, it is paid the next time you
                  sign in.
                </Text>
                <Action onClick={goHome}>Continue to HITZ →</Action>
              </>
            )}
            {state.claim?.status === "later" && (
              <>
                <Title>You&apos;re signed in. Your claim isn&apos;t paid yet.</Title>
                <Text>
                  {sum(state.claim)} is still yours, but it couldn&apos;t be paid just now. Try again in ten minutes:
                  choose Disconnect in the menu under your email address, then sign in once more. If that doesn&apos;t
                  help, write to <Support />.
                </Text>
                <Action onClick={goHome}>Continue to HITZ →</Action>
              </>
            )}
          </>
        )}

        {state.kind === "error" && (
          <>
            <Badge tone="red">!</Badge>
            <Title>Sign-in failed</Title>
            <Text>{state.message}</Text>
            <Link href="/" style={actionStyle}>
              Back to HITZ →
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
