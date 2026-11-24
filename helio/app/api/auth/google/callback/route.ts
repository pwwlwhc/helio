import { cookies } from "next/headers";
import { googleConfig } from "@/lib/google/config";
import { cookieOptions, json } from "@/lib/google/handlers";
import { exchangeCode, sessionCookie, sessionSeconds, stateCookie, verifyState } from "@/lib/google/oauth";
import { GoogleStore } from "@/lib/google/store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const config = googleConfig();
  if (!config) return json({ error: "A integração Google ainda não foi configurada." }, 503);
  const jar = await cookies();
  const params = new URL(request.url).searchParams;
  const target = new URL("/", config.origin);
  const state = jar.get(stateCookie)?.value;
  let store;
  try {
    store = new GoogleStore();
    const { verifier } = verifyState(store, config, params.get("state"), state);
    jar.set(stateCookie, "", cookieOptions(0, "/api/auth/google/callback"));
    const code = params.get("code");
    if (params.has("error") || !code || code.length > 4096) {
      target.searchParams.set("google", "denied");
    } else {
      const session = await exchangeCode(config, code, verifier);
      const expires = Date.now() + sessionSeconds * 1000;
      const token = store.createSession(session, expires, config.key);
      const previous = jar.get(sessionCookie)?.value;
      if (previous) store.deleteSession(previous);
      jar.set(sessionCookie, token, cookieOptions(sessionSeconds));
      target.searchParams.set("google", "connected");
    }
  } catch {
    target.searchParams.set("google", "error");
  } finally {
    store?.close();
  }
  return new Response(null, { status: 303, headers: { Location: target.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
