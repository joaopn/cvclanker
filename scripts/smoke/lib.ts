import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface PdfFacts {
  pages: number;
  text: string;
}

export function fixture(name: string): string {
  return path.join(import.meta.dirname, "fixtures", name);
}

export function pdfFacts(pdf: Uint8Array): PdfFacts {
  const dir = mkdtempSync(path.join(tmpdir(), "smoke-pdf-"));
  try {
    const file = path.join(dir, "out.pdf");
    writeFileSync(file, pdf);
    const info = execFileSync("pdfinfo", [file], { encoding: "utf8" });
    const text = execFileSync("pdftotext", [file, "-"], { encoding: "utf8" });
    return {
      pages: Number(/^Pages:\s+(\d+)$/m.exec(info)?.[1]),
      text: text.replace(/\s+/g, " ").trim(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function matchesGolden(name: string, actual: PdfFacts): boolean {
  const expected = JSON.parse(readFileSync(fixture(name), "utf8")) as PdfFacts;
  if (expected.pages === actual.pages && expected.text === actual.text) {
    return true;
  }
  console.log(`expected (${name}): ${JSON.stringify(expected)}`);
  console.log(`actual: ${JSON.stringify(actual)}`);
  return false;
}
