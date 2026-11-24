import type { DocumentPage } from "./extract";

export function documentReferenceYear(pages: DocumentPage[]): number | undefined {
  const years = new Set<number>();
  for (const { text } of pages) {
    const matches = text.matchAll(/\bano(?:\s+(?:letivo|acad[eê]mico|de refer[eê]ncia))?\s*(?:\|\s*)?[:–—-]\s*(?:\|\s*)?((?:19|20|21)\d{2})\b/giu);
    for (const match of matches) years.add(Number(match[1]));
  }
  return years.size === 1 ? [...years][0] : undefined;
}

export function documentSubjectName(pages: DocumentPage[]): string | undefined {
  const subjects = new Set<string>();
  for (const { text } of pages) {
    for (const match of text.matchAll(/(?:^|\s)disciplina(?:\s+e\s+c[oó]digo)?[ \t]*:[ \t]*([^\n|]{2,120})/gimu)) {
      const name = match[1].split(/\s{2,}/)[0].replace(/\s+[–—-]\s+[A-Z]{2,6}\s*\d+.*$/i, "").trim();
      if (name) subjects.add(name);
    }
  }
  return subjects.size === 1 ? [...subjects][0] : undefined;
}
