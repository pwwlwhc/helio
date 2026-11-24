import { cookies } from "next/headers";
import { requireGoogleConfig } from "@/lib/google/config";
import { cookieOptions, googleError, json, requireSameOrigin } from "@/lib/google/handlers";
import { revokeGoogle, sessionCookie } from "@/lib/google/oauth";
import { GoogleStore } from "@/lib/google/store";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let store;
  try {
    const config = requireGoogleConfig();
    requireSameOrigin(request, config.origin);
    const jar = await cookies();
    const token = jar.get(sessionCookie)?.value;
    if (!token) return json({ disconnected: true });
    store = new GoogleStore();
    const session = store.readSession(token, config.key);
    store.deleteSession(token);
    jar.set(sessionCookie, "", cookieOptions(0));
    try {
      if (session) await revokeGoogle(config, session.refreshToken);
      return json({ disconnected: true });
    } catch {
      return json({ disconnected: true, warning: "A sessão local foi encerrada. Para revogar o acesso, use as configurações da sua conta Google." });
    }
  } catch (error) {
    return googleError(error);
  } finally {
    store?.close();
  }
}
