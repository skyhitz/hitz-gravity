// POST /api/auth/logout
//
// Ends the session: its id is written down as spent, so no copy of the cookie
// works from then on, and the cookie is cleared from this browser
// (_lib/session.ts).

import { json } from "../../_lib/http";
import { endSession } from "../../_lib/session";
import type { Env } from "../../_lib/types";

export async function POST(request: Request, env: Env): Promise<Response> {
  return json({ ok: true }, { headers: { "Set-Cookie": await endSession(request, env) } });
}
