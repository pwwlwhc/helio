export const googleScopes = [
  "openid", "email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

export class GoogleIntegrationError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function googleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const secret = process.env.GOOGLE_SESSION_SECRET?.trim();
  const app = process.env.APP_URL || "http://localhost:3000";
  const redirect = process.env.GOOGLE_REDIRECT_URI || `${app}/api/auth/google/callback`;
  if (!clientId || !clientSecret || !secret || !/^[a-f0-9]{64}$/i.test(secret) ||
      !URL.canParse(app) || !URL.canParse(redirect)) return null;
  const appURL = new URL(app);
  const redirectURL = new URL(redirect);
  if (appURL.href !== `${appURL.origin}/` || appURL.username || appURL.password ||
      redirectURL.href !== `${appURL.origin}/api/auth/google/callback` ||
      (appURL.protocol !== "https:" && !(appURL.protocol === "http:" && appURL.hostname === "localhost"))) return null;
  return { clientId, clientSecret, key: Buffer.from(secret, "hex"), origin: appURL.origin, redirect };
}

export type GoogleConfig = NonNullable<ReturnType<typeof googleConfig>>;

export function requireGoogleConfig() {
  const config = googleConfig();
  if (!config) throw new GoogleIntegrationError(503, "Configure o Google Calendar no arquivo .env.local.");
  return config;
}
