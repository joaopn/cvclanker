import { createCoverLetterDocument } from "@server/repositories/cover-letter-documents";
import { createCvDocument } from "@server/repositories/cv-documents";
import { createJob, updateJob } from "@server/repositories/jobs";
import type { JobStatus, SuitabilityCategory } from "@shared/types";

const BASE = "http://localhost:3001";

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  }
  return json.data;
}

const profile = await api("POST", "/api/profiles", {
  name: "Smoke profile",
  config: {
    searchTerms: ["Data Engineer", "Platform Engineer"],
    searchCountry: "Germany",
    searchCities: "Berlin",
  },
});
await api("POST", `/api/profiles/${profile.id}/set-default`);

await api("POST", "/api/schedules", {
  name: "Weekday mornings",
  enabled: false,
  cadenceKind: "every_n_hours",
  intervalHours: 24,
  profileIds: [profile.id],
});

const jobs: Array<{
  title: string;
  employer: string;
  status: JobStatus;
  fit?: SuitabilityCategory;
}> = [
  {
    title: "Data Engineer",
    employer: "Acme",
    status: "discovered",
    fit: "great_fit",
  },
  {
    title: "Backend Developer",
    employer: "Example Labs",
    status: "discovered",
    fit: "good_fit",
  },
  {
    title: "Platform Engineer",
    employer: "Example Corp",
    status: "processing",
    fit: "very_good_fit",
  },
  {
    title: "Analytics Engineer",
    employer: "Example Systems",
    status: "ready",
    fit: "great_fit",
  },
  {
    title: "Machine Learning Engineer",
    employer: "Example Analytics",
    status: "applied",
    fit: "very_good_fit",
  },
  {
    title: "Staff Engineer",
    employer: "Example Logistics",
    status: "in_progress",
    fit: "great_fit",
  },
  { title: "Junior Developer", employer: "Example Retail", status: "backlog" },
  { title: "QA Engineer", employer: "Example Media", status: "stale" },
  {
    title: "Sales Engineer",
    employer: "Example Finance",
    status: "skipped",
    fit: "bad_fit",
  },
  {
    title: "DevOps Engineer",
    employer: "Example Health",
    status: "closed",
    fit: "good_fit",
  },
];

for (const [i, seed] of jobs.entries()) {
  const sourceJobId = `20000${String(10001 + i)}`;
  const job = await createJob({
    source: "linkedin",
    profileId: profile.id,
    title: seed.title,
    employer: seed.employer,
    jobUrl: `https://www.linkedin.com/jobs/view/${sourceJobId}`,
    sourceJobId,
    location: "Berlin, Germany",
    salary: "EUR 60,000 - 80,000",
    datePosted: new Date(Date.now() - (i + 1) * 86_400_000)
      .toISOString()
      .slice(0, 10),
    jobDescription: `${seed.employer} is hiring a ${seed.title} to build data pipelines in Python and SQL.`,
  });
  await updateJob(job.id, {
    status: seed.status,
    ...(seed.fit
      ? { suitabilityCategory: seed.fit, suitabilityReason: "Synthetic score." }
      : {}),
    ...(seed.status === "ready"
      ? {
          tailoringMatched: ["Python", "SQL"],
          tailoringSkipped: ["Kubernetes"],
        }
      : {}),
    ...(seed.status === "closed"
      ? { outcome: "rejected", closedAt: Math.floor(Date.now() / 1000) }
      : {}),
  });
}

const cvTex = String.raw`\documentclass{article}
\begin{document}
\section*{Jane Q. Doe}
Data engineer with eight years of Python and SQL.
\end{document}
`;
await createCvDocument({
  name: "Jane Q. Doe CV",
  originalArchive: new TextEncoder().encode(cvTex),
  flattenedTex: cvTex,
  fields: [
    { id: "basics.name", role: "name", value: "Jane Q. Doe" },
    {
      id: "summary.0",
      role: "summary",
      value: "Data engineer with eight years of Python and SQL.",
    },
  ],
  personalBrief: "Jane Q. Doe builds data platforms at Acme.",
  templatedTex: cvTex
    .replace("Jane Q. Doe", "«basics.name»")
    .replace(
      "Data engineer with eight years of Python and SQL.",
      "«summary.0»",
    ),
  defaultFieldValues: {},
});

const letterTex = String.raw`\documentclass{letter}
\begin{document}
Dear Hiring Team at Example Corp,
\end{document}
`;
await createCoverLetterDocument({
  name: "Jane Q. Doe cover letter",
  originalArchive: new TextEncoder().encode(letterTex),
  flattenedTex: letterTex,
  fields: [
    {
      id: "greeting",
      role: "body",
      value: "Dear Hiring Team at Example Corp,",
    },
  ],
  templatedTex: letterTex.replace(
    "Dear Hiring Team at Example Corp,",
    "«greeting»",
  ),
  defaultFieldValues: {},
});

console.log(profile.id);
process.exit(0);
