import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { GoogleIntegrationError, googleScopes, type GoogleConfig } from "./config";
import type { GoogleSecrets, GoogleStore } from "./store";

export const stateCookie = "helio_google_state";
export const sessionCookie = "helio_google_session";
export const stateSeconds = 600;
export const sessionSeconds = 30 * 24 * 60 * 60;

export function oauthClient(config: GoogleConfig) {
  return new OAuth2Client(config.clientId, config.clientSecret, config.redirect);
}

export function login(store: GoogleStore, config: GoogleConfig) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  store.beginOAuth(state, { verifier }, Date.now() + stateSeconds * 1000, config.key);
  const url = oauthClient(config).generateAuthUrl({
    access_type: "offline", prompt: "consent select_account", scope: googleScopes, state,
    code_challenge: challenge, code_challenge_method: CodeChallengeMethod.S256,
  });
  return { state, url };
}

export function verifyState(store: GoogleStore, config: GoogleConfig, state: string | null, cookie: string | undefined) {
  if (!state || !cookie || !/^[\w-]{43}$/.test(state) || !/^[\w-]{43}$/.test(cookie) ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(cookie))) {
    throw new GoogleIntegrationError(400, "A autorização expirou ou é inválida. Conecte novamente.");
  }
  const attempt = store.consumeOAuth(state, config.key);
  if (!attempt) throw new GoogleIntegrationError(400, "A autorização expirou ou já foi usada.");
  return attempt;
}

export async function exchangeCode(config: GoogleConfig, code: string, verifier: string): Promise<GoogleSecrets> {
  const client = oauthClient(config);
  const { tokens } = await client.getToken({ code, codeVerifier: verifier });
  const missing = tokens.scope && googleScopes.slice(2).some((scope) => !tokens.scope?.split(" ").includes(scope));
  if (missing || !tokens.id_token || !tokens.access_token || !tokens.refresh_token) {
    throw new GoogleIntegrationError(403, "Autorize o acesso solicitado ao Google Calendar e tente novamente.");
  }
  const identity = (await client.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId })).getPayload();
  if (!identity?.sub || !identity.email || !identity.email_verified) {
    throw new GoogleIntegrationError(403, "Não foi possível verificar a conta Google.");
  }
  return {
    subject: identity.sub, email: identity.email, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    accessExpiry: tokens.expiry_date ?? 0,
  };
}

export async function currentSession(store: GoogleStore, config: GoogleConfig, token?: string) {
  const session = token && store.readSession(token, config.key);
  if (!token || !session) throw new GoogleIntegrationError(401, "Conecte a conta Google novamente.");
  if (session.accessExpiry > Date.now() + 60_000) return session;
  try {
    const client = oauthClient(config);
    client.setCredentials({ refresh_token: session.refreshToken });
    const { credentials } = await client.refreshAccessToken();
    if (!credentials.access_token) throw new Error("missing_access_token");
    const updated = { ...session, accessToken: credentials.access_token,
      refreshToken: credentials.refresh_token ?? session.refreshToken, accessExpiry: credentials.expiry_date ?? 0 };
    store.updateSession(token, updated, config.key);
    return updated;
  } catch (error) {
    const response = (error as { response?: { data?: { error?: string }; status?: number } }).response;
    if (response?.data?.error === "invalid_grant" || response?.status === 401) {
      store.deleteSession(token);
      throw new GoogleIntegrationError(401, "O acesso Google expirou ou foi revogado. Conecte novamente.");
    }
    throw new GoogleIntegrationError(502, "Não foi possível renovar a autorização Google. Tente novamente.");
  }
}

export async function revokeGoogle(config: GoogleConfig, token: string) {
  await oauthClient(config).revokeToken(token);
}
