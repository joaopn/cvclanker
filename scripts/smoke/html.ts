import { readFileSync } from "node:fs";
import {
  renderHtmlToPdf,
  stopHtmlRenderer,
} from "@server/services/cv/html/render-html-pdf";
import { fixture, matchesGolden, pdfFacts } from "./lib";

try {
  const pdf = await renderHtmlToPdf({
    files: new Map([["cv.html", readFileSync(fixture("cv.html"))]]),
    entry: "cv.html",
  });
  if (!matchesGolden("html.golden.json", pdfFacts(pdf))) process.exitCode = 1;
} catch (error) {
  process.exitCode = 1;
  console.log(error);
} finally {
  await stopHtmlRenderer();
}
