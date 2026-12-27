// A claim that is cut short is still paid in full, and once.
//
// A Worker can stop at any moment, and the answer of the database, of KV or of
// the network can get lost. So the sign-in that pays a claim is cut short at
// each of its steps in turn, in three ways. The same person then signs in at
// once and ten minutes later, which is when the page tells them to try again.

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
import { deploy, wait } from "./helpers/worker.mjs";

const ALICE = "alice@gmail.com";

/** What becomes of the step at which the request is cut short; `run` takes it, after `stop` the request does nothing more. */
const CUTS = {
  "fails": async () => {
    throw new Error("the step failed");
  },
  "is taken but reported as failed": async (run) => {
    await run();
    throw new Error("the answer was lost");
  },
  "is the last one the Worker takes": async (run, stop) => {
    await run();
    return stop();
  },
};

/** The request that is cut short, in everything it calls: { cut, at, stop, steps, stopped }. */
const current = new AsyncLocalStorage();
const forever = new Promise(() => {});

async function step(run) {
  const request = current.getStore();
  if (!request) return run();
  if (request.stopped) return forever;
  return request.steps++ === request.at ? request.cut(run, request.stop) : run();
}

/** The database or KV with each question to it a step. */
const inSteps = (store) =>
  new Proxy(store, {
    get(target, name) {
      if (["prepare", "bind"].includes(name)) return (...args) => inSteps(target[name](...args));
      if (["first", "all", "run", "get", "put", "delete"].includes(name)) return (...args) => step(() => target[name](...args));
      return target[name];
    },
  });

/** Sign in with a claim open, cut short at step `at`, and what came of it before and after signing in twice more. */
async function claimCutShort(cut, at) {
  const w = await deploy();
  const to = await w.addressOf(ALICE);
  await w.env.MAGIC_LINKS.put(`reparation:${ALICE}`, JSON.stringify({ amount: "52.177089", xlmAmount: "10.5", status: "pending", createdAt: 1 }));
  Object.assign(w.env, { DB: inSteps(w.env.DB), MAGIC_LINKS: inSteps(w.env.MAGIC_LINKS) });
  const { fetch } = globalThis;
  globalThis.fetch = (...args) => step(() => fetch(...args));

  const received = () => [w.net.received(to, "HITZ"), w.net.received(to, "XLM")];
  const signIn = async (send = (verify) => verify()) => {
    const browser = w.browser();
    await browser.post("/api/auth/login", { email: ALICE });
    return send(() => browser.post("/api/auth/verify", { token: w.linkFor(ALICE) }));
  };
  const request = { cut, at, steps: 0, stopped: false };
  const stopped = new Promise((resolve) => {
    request.stop = () => {
      request.stopped = true;
      resolve();
      return forever;
    };
  });
  await signIn((verify) => Promise.race([current.run(request, verify), stopped]));
  const alone = received();
  wait(5);
  await signIn();
  wait(600);
  await signIn();
  const told = w.mails.some((m) => m.to === "operator@example.com" && m.text.includes("52.177089"));
  return { steps: request.steps, alone, received: received(), record: JSON.parse(await w.env.MAGIC_LINKS.get(`reparation:${ALICE}`)).status, told };
}

for (const [fate, cut] of Object.entries(CUTS)) {
  test(`a claim is paid once whichever step ${fate}`, async () => {
    mock.method(console, "error", () => {});
    const paid = [52.177089, 10.5];
    const { steps, alone } = await claimCutShort(null, null);
    assert.deepEqual(alone, paid, "the first sign-in pays when nothing cuts it short");
    const untold = [];
    for (let at = 0; at < steps; at++) {
      const { received, record, told } = await claimCutShort(cut, at);
      assert.deepEqual({ at, received, record }, { at, received: paid, record: "redeemed" });
      if (!told) untold.push(at);
    }
    // The operator hears of it as well, unless the Worker stops between the claim's record and that email.
    assert.ok(untold.length <= (fate === "is the last one the Worker takes" ? 1 : 0), `no email after step ${untold}`);
  });
}
