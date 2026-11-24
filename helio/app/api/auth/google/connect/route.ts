import { cookies } from "next/headers";
import { requireGoogleConfig } from "@/lib/google/config";
import { cookieOptions, googleError, requireSameOrigin } from "@/lib/google/handlers";
import { login, stateCookie, stateSeconds } from "@/lib/google/oauth";
import { GoogleStore } from "@/lib/google/store";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let store;
  try {
    const config = requireGoogleConfig();
    requireSameOrigin(request, config.origin);
    store = new GoogleStore();
    const { state, url } = login(store, config);
    (await cookies()).set(stateCookie, state, cookieOptions(stateSeconds, "/api/auth/google/callback"));
    return new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store" } });
  } catch (error) {
    return googleError(error);
  } finally {
    store?.close();
  }
}
