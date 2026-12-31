"use client";
/**
 * The HITZ Terminal's account side: sign in, pick a plan and pay in USDC or XLM (one vault swap that
 * buys HITZ for the treasury), manage API keys and alert webhooks. Every rule lives on the server
 * (functions/_lib/terminal/); this only asks and shows the answer.
 *
 * House style: no em-dashes.
 */
import { useState } from "react";
import { useWallet } from "../../contexts/WalletContext";
import { errorMessage } from "../../lib/errors";
import * as gateway from "../../lib/gateway";
import { loadSdk } from "../../lib/sdk";
import { NETWORK_PASSPHRASE, readSigned } from "../../lib/stellar";
import * as api from "../../lib/terminal";
import type { Me, PlanId, PublicPlan } from "../../lib/terminal";
import { useTransaction, type CardTransaction } from "../../lib/useTransaction";
import TxNote from "../TxNote";
import { stamp } from "./format";

// ─── Sign in ──────────────────────────────────────────────────────────────────

/** Wallet users sign a challenge once (for 30 days, or until they disconnect); email users are signed in already. */
export function useTerminalSignIn(onDone: () => void) {
  const { publicKey, connectionType, sign } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signIn = async () => {
    if (!publicKey || connectionType !== "wallet") return;
    setBusy(true);
    setError(null);
    try {
      const ch = await api.challenge(publicKey);
      const signed = await sign(ch.xdr, ch.network_passphrase);
      await api.verify(publicKey, signed);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { signIn, busy, error };
}

// ─── Pricing and checkout ─────────────────────────────────────────────────────

interface PlanNote {
  plan: PlanId;
  name: string;
  /** What it costs in the asset chosen, once the server has said. */
  pay?: api.Checkout["pay"];
}

/** An email account's payment is signed on the server, around the same swap. */
async function signForEmail({ contractId, method, argsXdr }: api.Checkout["gateway_call"]): Promise<string> {
  const sdk = await loadSdk();
  const signed = await gateway.sign(contractId, method, argsXdr.map((a) => sdk.xdr.ScVal.fromXDR(a, "base64")));
  if (!signed.ok) throw new Error(signed.error);
  return signed.data.xdr;
}

function PlanCard({ plan, me, yearly, payment }: { plan: PublicPlan; me: Me | null; yearly: boolean; payment: CardTransaction<PlanNote> }) {
  const { publicKey, connectionType, sign } = useWallet();
  const [asset, setAsset] = useState<"USDC" | "XLM">("USDC");
  const current = me?.plan === plan.id;
  const price = yearly ? plan.usd_per_year : plan.usd_per_30_days;
  const signedIn = !!publicKey && me?.account === publicKey && me.via !== "key";
  // One payment at a time, whichever plan it is for.
  const { tx, busy } = payment;
  const mine = tx?.note.plan === plan.id;
  const unsure = tx?.stage.at === "done" && !!tx.stage.result.unsure;

  const pay = () => {
    const note: PlanNote = { plan: plan.id, name: plan.name };
    void payment.run(note, async (report) => {
      let c: api.Checkout;
      try {
        c = await api.startCheckout(plan.id, yearly ? 12 : 1, asset);
      } catch (e) {
        // Their last payment, which the page had lost sight of.
        if (e instanceof api.TerminalError && e.code === "already_paid") return { success: true };
        throw e;
      }
      report({ at: "signing" }, { ...note, pay: c.pay });
      const xdr = connectionType === "email" ? await signForEmail(c.gateway_call) : await sign(c.xdr, NETWORK_PASSPHRASE);
      const sent = { ...readSigned(await loadSdk(), xdr), checkout: c.checkout_id };
      report({ at: "sent", ...sent });
      return api.payCheckout(sent);
    });
  };

  return (
    <div className={`bg-card border rounded-lg p-4 flex flex-col gap-3 ${current ? "border-accent" : "border-border"}`}>
      <div>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{plan.name}</h3>
          {current ? <span className="text-[10px] font-mono text-accent">CURRENT</span> : null}
        </div>
        <p className="text-xs text-muted">{plan.tagline}</p>
      </div>
      <p className="font-mono text-2xl">
        {`$${price.toLocaleString("en-US")}`}
        {plan.usd_per_30_days === 0 ? null : <span className="text-xs text-muted"> / {yearly ? "year" : "30 days"}</span>}
      </p>
      <ul className="text-[13px] text-muted space-y-1 flex-1">
        {plan.features.map((f) => (
          <li key={f}>· {f}</li>
        ))}
      </ul>
      {plan.id === "free" ? (
        <p className="text-xs text-muted">No sign-in needed.</p>
      ) : !signedIn ? (
        <p className="text-xs text-muted">{publicKey ? "Sign in at the top of this page to subscribe." : "Connect a wallet or sign in with email to subscribe."}</p>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-1 text-xs">
            {(["USDC", "XLM"] as const).map((a) => (
              <button
                key={a}
                onClick={() => setAsset(a)}
                disabled={!!busy}
                aria-pressed={asset === a}
                className={`flex-1 rounded border px-2 py-1 ${asset === a ? "border-accent text-foreground" : "border-border text-muted"}`}
              >
                {a}
              </button>
            ))}
          </div>
          <button disabled={!!busy || unsure} onClick={pay} className="w-full rounded bg-accent hover:bg-accent-hover disabled:opacity-50 text-white text-sm py-2">
            {busy && mine ? busy : `Pay $${price.toLocaleString("en-US")} in ${asset}`}
          </button>
          {mine && tx.stage.at === "signing" && tx.note.pay ? (
            <p className="text-xs text-muted">
              You pay {tx.note.pay.amount} {tx.note.pay.asset}.
            </p>
          ) : null}
          <TxNote
            of={mine ? payment : { ...payment, tx: undefined }}
            doing={({ name, pay: p }) => `Your payment of ${p?.amount} ${p?.asset} for ${name} is on its way`}
            done={({ pay: p }) => (
              <>
                {p ? `You paid ${p.amount} ${p.asset}.` : "Your last payment went through already."}
                {me && me.plan !== "free" ? ` You have ${me.plan_name}${me.until ? ` until ${stamp(me.until)}` : ""}.` : ""}
              </>
            )}
          />
        </div>
      )}
    </div>
  );
}

/** `plans` is null while loading and empty when the API couldn't be reached. */
export function Pricing({ plans, me, onPaid }: { plans: PublicPlan[] | null; me: Me | null; onPaid: () => void }) {
  const [yearly, setYearly] = useState(false);
  const payment = useTransaction<PlanNote>("plan", onPaid);
  return (
    <section id="pricing" className="space-y-4 scroll-mt-16">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-muted text-xs uppercase tracking-[0.18em]">Plans</p>
          <h2 className="text-2xl font-semibold tracking-tight">Pay in USDC or XLM</h2>
          {/* Written a second time in lib/page-markdown.ts, the Terminal's markdown version: change both. */}
          <p className="text-sm text-muted max-w-2xl mt-1">
            One transaction swaps your payment for HITZ in the Sovereign Vault and sends it to the treasury. You never hold HITZ. Upgrading
            turns the days left into extra days on the new plan.
          </p>
        </div>
        <div className="flex gap-1 text-xs">
          <button onClick={() => setYearly(false)} className={`rounded border px-3 py-1 ${!yearly ? "border-accent" : "border-border text-muted"}`}>
            Monthly
          </button>
          <button onClick={() => setYearly(true)} className={`rounded border px-3 py-1 ${yearly ? "border-accent" : "border-border text-muted"}`}>
            Yearly, 2 months free
          </button>
        </div>
      </div>
      {plans && plans.length === 0 ? (
        <p className="bg-card border border-border rounded-lg px-4 py-6 text-sm text-muted text-center">
          Plans can&apos;t be loaded right now. Refresh in a minute to see them.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(plans ?? []).map((p) => (
            <PlanCard key={p.id} plan={p} me={me} yearly={yearly} payment={payment} />
          ))}
        </div>
      )}
    </section>
  );
}

// ─── Keys and webhooks ────────────────────────────────────────────────────────

export function KeysAndHooks({ me, onChange }: { me: Me; onChange: () => void }) {
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState("discord");
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (f: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try {
      await f();
      if (ok) setMsg(ok);
      onChange();
    } catch (e) {
      setMsg(errorMessage(e));
    }
  };
  const keys = (me.keys ?? []).filter((k) => !k.revoked);
  const hooks = me.webhooks ?? [];
  return (
    <section id="account" className="grid gap-3 lg:grid-cols-2 scroll-mt-16">
      <div className="bg-card border border-border rounded-lg p-4 space-y-3">
        <h3 className="text-[11px] font-semibold tracking-[0.14em] uppercase">API keys</h3>
        {me.limits?.api_keys ? (
          <>
            <p className="text-xs text-muted">
              {keys.length} of {me.limits.api_keys} keys. Send one as <span className="font-mono">Authorization: Bearer htz_…</span>. A key reads data; it cannot pay or make keys.
            </p>
            {fresh ? (
              <div className="rounded border border-orange/40 bg-orange/10 p-2 space-y-1">
                <p className="text-xs text-orange">Copy it now: it is shown once.</p>
                <code className="block font-mono text-[11px] break-all">{fresh}</code>
              </div>
            ) : null}
            <ul className="text-[12px] font-mono divide-y divide-border-soft">
              {keys.map((k) => (
                <li key={k.prefix} className="flex justify-between gap-2 py-1">
                  <span>
                    {k.prefix}… <span className="text-muted">{k.label ?? ""}</span>
                  </span>
                  <span className="text-muted">{k.last_used_at ? `used ${stamp(k.last_used_at)}` : "unused"}</span>
                  <button onClick={() => act(() => api.revokeKey(k.prefix), "Revoked.")} className="text-red hover:underline">
                    revoke
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <input className="inp flex-1 min-w-0 text-sm" placeholder="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
              <button
                onClick={() =>
                  act(async () => {
                    const k = await api.createKey(label);
                    setFresh(k.key);
                    setLabel("");
                  })
                }
                className="rounded bg-accent hover:bg-accent-hover text-white text-sm px-3"
              >
                New key
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted">API keys come with the Pro and Institutional plans.</p>
        )}
      </div>

      <div className="bg-card border border-border rounded-lg p-4 space-y-3">
        <h3 className="text-[11px] font-semibold tracking-[0.14em] uppercase">Alert webhooks</h3>
        {me.limits?.webhooks ? (
          <>
            <p className="text-xs text-muted">
              {hooks.length} of {me.limits.webhooks}. Paste a Discord or Slack webhook URL, or your own https endpoint (signed with the secret shown).
            </p>
            <ul className="text-[12px] divide-y divide-border-soft">
              {hooks.map((h) => (
                <li key={h.id} className="py-1.5 space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="font-mono truncate">{h.url}</span>
                    <span className={h.disabled ? "text-red" : "text-muted"}>{h.disabled ? "off" : h.format}</span>
                  </div>
                  <div className="flex gap-3 text-xs">
                    <button onClick={() => act(() => api.testWebhook(h.id), "Test sent.")} className="text-accent hover:underline">
                      send test
                    </button>
                    <button onClick={() => navigator.clipboard.writeText(h.secret)} className="text-muted hover:underline">
                      copy secret
                    </button>
                    <button onClick={() => act(() => api.deleteWebhook(h.id), "Deleted.")} className="text-red hover:underline">
                      delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <input className="inp flex-1 min-w-0 text-sm" placeholder="https://discord.com/api/webhooks/…" value={url} onChange={(e) => setUrl(e.target.value)} />
              <select className="inp !w-auto shrink-0 text-sm" value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="discord">Discord</option>
                <option value="slack">Slack</option>
                <option value="json">JSON</option>
              </select>
              <button onClick={() => act(async () => (await api.createWebhook(url, format), setUrl("")), "Added.")} className="rounded bg-accent hover:bg-accent-hover text-white text-sm px-3">
                Add
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted">Alert webhooks come with every paid plan.</p>
        )}
      </div>
      {msg ? <p className="text-xs text-muted lg:col-span-2">{msg}</p> : null}
      {me.checkouts?.length ? (
        <div className="bg-card border border-border rounded-lg p-4 lg:col-span-2">
          <h3 className="text-[11px] font-semibold tracking-[0.14em] uppercase mb-2">Payments</h3>
          <ul className="text-[12px] font-mono divide-y divide-border-soft">
            {me.checkouts.map((c) => (
              <li key={c.id} className="flex flex-wrap justify-between gap-2 py-1">
                <span>{stamp(c.created_at)}</span>
                <span>
                  {api.PLAN_LABEL[c.plan as PlanId]} × {c.periods}
                </span>
                <span>
                  {c.amount} {c.asset}
                </span>
                <span className={c.status === "paid" ? "text-green" : c.status === "expired" ? "text-muted" : "text-orange"}>{c.status}</span>
                {c.tx_hash ? (
                  <a className="text-accent hover:underline" href={`https://stellar.expert/explorer/public/tx/${c.tx_hash}`} target="_blank" rel="noreferrer">
                    tx
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
