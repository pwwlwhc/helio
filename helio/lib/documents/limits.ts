function limit(name: string, fallback: number, maximum: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 && value <= maximum ? value : fallback;
}

export function documentLimits() {
  return {
    bytes: limit("DOCUMENT_MAX_MB", 10, 20) * 1024 * 1024,
    pages: limit("DOCUMENT_MAX_PAGES", 30, 100),
    characters: limit("DOCUMENT_MAX_CHARACTERS", 60_000, 160_000),
    calls: limit("DOCUMENT_MAX_CALLS", 12, 30),
  };
}

export class DocumentError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}
