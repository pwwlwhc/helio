import { cookies } from "next/headers";
import { googleConfig } from "@/lib/google/config";
import { json, withGoogle } from "@/lib/google/handlers";
import { sessionCookie } from "@/lib/google/oauth";
import { linkStatus } from "@/lib/google/sync";

export const runtime = "nodejs";

export async function GET() {
  if (!googleConfig()) return json({ configured: false, connected: false });
  if (!(await cookies()).has(sessionCookie)) return json({ configured: true, connected: false });
  return withGoogle(async ({ api, email, store, subject }) =>
    json({ configured: true, connected: true, email, calendars: await api.calendars(),
      links: store.links(subject).map(linkStatus) }),
  );
}
