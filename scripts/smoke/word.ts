import {
  convertDocxToPdf,
  stopUnoserver,
} from "@server/services/cv/docx/convert-docx-pdf";
import AdmZip from "adm-zip";
import { fixture, matchesGolden, pdfFacts } from "./lib";

const zip = new AdmZip();
zip.addLocalFolder(fixture("cv-docx"));
try {
  const pdf = await convertDocxToPdf({ docx: zip.toBuffer() });
  if (!matchesGolden("word.golden.json", pdfFacts(pdf))) process.exitCode = 1;
} catch (error) {
  process.exitCode = 1;
  console.log(error);
} finally {
  await stopUnoserver();
}
