import { scheduleRows } from "./schedule";
import { DocumentError } from "./limits";

export type DocumentPage = { page: number | null; text: string };

function normalize(text: string) {
  return text.normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

type PositionedText = { text: string; x: number; y: number; width: number };

function visualRows(items: PositionedText[]): string {
  const rows: { baseline: number; items: PositionedText[] }[] = [];
  for (const item of items.sort((first, second) => second.y - first.y || first.x - second.x)) {
    const current = rows.at(-1);
    if (current && Math.abs(item.y - current.baseline) <= 2) current.items.push(item);
    else rows.push({ baseline: item.y, items: [item] });
  }
  return rows.map(({ items }) => {
    let right: number | undefined;
    return items.sort((first, second) => first.x - second.x).map((item) => {
      const separator = right === undefined ? "" : item.x - right > 12 ? " | " : " ";
      right = item.x + item.width;
      return separator + item.text;
    }).join("");
  }).join("\n");
}

function tooMuchText(): never {
  throw new DocumentError(413, "O documento ultrapassa o limite de texto extraído. Divida-o e envie as partes.");
}

export async function extractDocument(
  file: File, limits: { bytes: number; pages: number; characters: number }, signal?: AbortSignal,
): Promise<DocumentPage[]> {
  if (!file.size) throw new DocumentError(422, "O arquivo está vazio.");
  if (file.size > limits.bytes) throw new DocumentError(413, "O arquivo ultrapassa o limite de tamanho.");
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  if (!extension || !["pdf", "txt", "md", "markdown"].includes(extension)) {
    throw new DocumentError(415, "Envie um arquivo PDF, TXT ou Markdown.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdfHeader = new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
  if (extension !== "pdf") {
    let text: string;
    try {
      if (pdfHeader) throw new Error("wrong_format");
      text = normalize(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text)) throw new Error("binary");
    } catch {
      throw new DocumentError(415, "O arquivo deve ser texto válido em UTF-8.");
    }
    if (!text) throw new DocumentError(422, "O arquivo não contém texto.");
    if (text.length > limits.characters) tooMuchText();
    return [{ page: null, text }];
  }

  if (!pdfHeader) throw new DocumentError(415, "O conteúdo do arquivo não corresponde a um PDF.");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal?.throwIfAborted();
  const task = getDocument({
    data: bytes, stopAtErrors: true, verbosity: 0, useWasm: false, disableFontFace: true,
    enableXfa: false, useSystemFonts: false, useWorkerFetch: false,
  });
  const cancel = () => { void task.destroy().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });

  try {
    const pdf = await task.promise;
    if (pdf.numPages > limits.pages) {
      throw new DocumentError(413, "O PDF ultrapassa o limite de páginas. Envie um trecho menor.");
    }
    if (await pdf.getPermissions() !== null) {
      throw new DocumentError(422, "PDFs criptografados ou protegidos por senha não são suportados.");
    }

    const pages: DocumentPage[] = [];
    let characters = 0;
    for (let index = 1; index <= pdf.numPages; index++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(index);
      const reader = page.streamTextContent().getReader();
      const pieces: string[] = [];
      const positioned: PositionedText[] = [];
      let previousY: number | undefined;
      let previousRight: number | undefined;
      let lineEnded = true;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!("str" in item)) continue;
            const x = item.transform[4];
            const y = item.transform[5];
            if (item.str.trim()) positioned.push({ text: item.str.trim(), x, y, width: item.width });
            const separator = lineEnded ? "" : previousY !== undefined && Math.abs(y - previousY) > 2
              ? "\n" : previousRight !== undefined && x - previousRight > 12 ? " | " : " ";
            const piece = separator + item.str + (item.hasEOL ? "\n" : "");
            characters += piece.length;
            if (characters > limits.characters) tooMuchText();
            pieces.push(piece);
            previousY = y;
            previousRight = x + item.width;
            lineEnded = item.hasEOL;
          }
        }
      } finally {
        reader.releaseLock();
        page.cleanup();
      }
      const streamText = normalize(pieces.join(""));
      const layoutText = normalize(visualRows(positioned));
      const layoutRows = scheduleRows(layoutText);
      const streamRows = scheduleRows(streamText);
      const text = layoutRows?.length && layoutRows.length >= (streamRows?.length ?? 0) ? layoutText : streamText;
      characters += Math.max(0, text.length - streamText.length);
      if (characters > limits.characters) tooMuchText();
      pages.push({ page: index, text });
    }
    if (!pages.some(({ text }) => text)) {
      throw new DocumentError(422, "O PDF não possui texto extraível. PDFs digitalizados ainda não são suportados.");
    }
    return pages;
  } catch (error) {
    if (error instanceof DocumentError || signal?.aborted) throw error;
    if (error instanceof Error && error.name === "PasswordException") {
      throw new DocumentError(422, "PDFs criptografados ou protegidos por senha não são suportados.");
    }
    throw new DocumentError(422, "Não foi possível ler o PDF. O arquivo pode estar corrompido ou ser incompatível.");
  } finally {
    signal?.removeEventListener("abort", cancel);
    await task.destroy().catch(() => undefined);
  }
}
