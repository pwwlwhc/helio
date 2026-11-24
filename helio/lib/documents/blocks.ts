import type { DocumentPage } from "./extract";
import { maxEvents } from "../events/schema";
import { scheduleRows, type ScheduleRow } from "./schedule";

type DocumentBlock = DocumentPage & { heading: string; rows?: ScheduleRow[] };

function rowBlock(block: DocumentBlock, rows: ScheduleRow[]): DocumentBlock {
  return { ...block, rows, text: rows.map((row) => row.text).join("\n") };
}

export function splitPage(text: string, maxLength = 3200, overlap = 220): string[] {
  if (text.length <= maxLength) return text ? [text] : [];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxLength);
    if (end < text.length) {
      const line = text.lastIndexOf("\n", end - 1);
      const space = text.lastIndexOf(" ", end - 1);
      const boundary = line > start + maxLength * 0.65 ? line : space;
      if (boundary > start + maxLength * 0.65) end = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end === text.length) break;
    const softStart = Math.max(start + 1, end - overlap);
    const newline = text.indexOf("\n", softStart);
    start = newline >= softStart && newline < end - 32 ? newline + 1 : softStart;
    if (/[\uDC00-\uDFFF]/.test(text[start])) start++;
  }
  return chunks;
}

export function bisectPage(text: string): [string, string] {
  const middle = Math.floor(text.length / 2);
  const line = text.lastIndexOf("\n", middle);
  const space = text.lastIndexOf(" ", middle);
  let cut = (line > middle - 100 ? line : space > middle - 100 ? space : middle) + 1;
  if (/[\uDC00-\uDFFF]/.test(text[cut])) cut++;
  let overlapStart = Math.max(0, cut);
  if (/[\uDC00-\uDFFF]/.test(text[overlapStart])) overlapStart--;
  return [text.slice(0, cut).trim(), text.slice(overlapStart).trim()];
}

export function splitBlock(block: DocumentBlock): DocumentBlock[] {
  if (block.rows) {
    if (block.rows.length < 2) return [];
    const middle = Math.ceil(block.rows.length / 2);
    return [rowBlock(block, block.rows.slice(0, middle)), rowBlock(block, block.rows.slice(middle))];
  }
  if (block.text.length < 160) return [];
  const parts = bisectPage(block.text);
  return parts.every((text) => text.length && text.length < block.text.length)
    ? parts.map((text) => ({ ...block, text })) : [];
}

export function documentBlocks(pages: DocumentPage[]): DocumentBlock[] {
  return pages.flatMap(({ page, text }) => {
    const firstLine = text.split("\n", 1)[0];
    let heading = firstLine.length <= 160 ? firstLine : "";
    const rows = scheduleRows(text);
    if (rows) {
      const result: DocumentBlock[] = [];
      let group: ScheduleRow[] = [];
      let size = 0;
      for (const row of rows) {
        if (group.length === maxEvents || (group.length && size + row.text.length + 1 > 3200)) {
          result.push(rowBlock({ page, heading, text: "" }, group));
          group = [];
          size = 0;
        }
        group.push(row);
        size += row.text.length + 1;
      }
      if (group.length) result.push(rowBlock({ page, heading, text: "" }, group));
      return result;
    }

    return splitPage(text).map((chunk) => {
      const contextHeading = heading;
      for (const line of chunk.split("\n")) {
        if (/^#{1,6}\s+/.test(line) && line.length <= 160) heading = line;
      }
      return { page, text: chunk, heading: contextHeading };
    });
  });
}
