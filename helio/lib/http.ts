export function acceptsOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const host = request.headers.get("host") ?? new URL(request.url).host;
  const originHost = origin && URL.canParse(origin) ? new URL(origin).host : null;
  return fetchSite !== "cross-site" && fetchSite !== "same-site" && (!origin || originHost === host);
}
