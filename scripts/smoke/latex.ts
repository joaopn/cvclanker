import { readFileSync } from "node:fs";
import {
  RunTectonicError,
  runTectonic,
} from "@server/services/cv/run-tectonic";
import { fixture, matchesGolden, pdfFacts } from "./lib";

try {
  const { pdf } = await runTectonic({
    renderedTex: readFileSync(fixture("cv.tex"), "utf8"),
  });
  if (!matchesGolden("latex.golden.json", pdfFacts(pdf))) process.exitCode = 1;
} catch (error) {
  process.exitCode = 1;
  const stderr = error instanceof RunTectonicError ? error.stderr : "";
  console.log(String(error), stderr);
  if (/download|fetch|network|resolve|connect|https?:/i.test(stderr)) {
    console.log(
      "tectonic tried to download TeX files: the image's bundle cache lacks a file this CV needs",
    );
  }
}
