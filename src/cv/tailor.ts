import { CLICHES, findCliches, slug, tidyProse } from "../apply/coverLetter.ts";
import type { ContentPart, LLM } from "../llm/types.ts";
import { CvDocument, renderCvHtml } from "./document.ts";
import type { Job, MatchResult } from "../types.ts";

import { chromium } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pdfToText } from "../profile/extract.ts";
import { currentBrowser, launchOptions } from "../browserChoice.ts";
import { z } from "zod";

const BASE_SYSTEM = `Transcribe the attached CV into the given structure, exactly as written. Do not rephrase, shorten, reorder, or add anything. Keep dates, titles, company names, and punctuation verbatim. Put each section in the matching field; anything that fits no field goes in extraSections with its own heading.`;

const TAILOR_SYSTEM = `You tailor a candidate's CV to one job posting. You get the CV as structured data and the posting. Return the same structure, tailored.

Hard rules (a program checks these and discards anything that breaks them):
- Never add an employer, title, date, degree, project, skill, tool, number, or achievement that is not in the CV. Rewording is fine; new facts are not.
- Keep every experience entry, with its title, company, and dates unchanged, in the same order.
- Skills: only items that already appear in the CV's skills. Put the groups and items most relevant to the posting first; drop items that are noise for this job.
- Headline: choose and order parts of the existing headline only.
- Projects: keep the 3-5 most relevant ones, most relevant first, names unchanged.

What to change:
- summary: 3-4 sentences for this posting, leading with the experience it cares about most. Plain and specific.
- experience bullets: put the most relevant bullet first in each role and reword bullets so the posting's own terms show up where the CV genuinely supports them. Keep 2-4 bullets per role.
- project descriptions: reword to bring out the parts that match the posting.

Style: concrete, no filler adjectives, no em dashes, no first person in bullets. Never use: ${CLICHES.join(", ")}.`;

const lc = (s: string) => s.trim().toLowerCase();

/**
 * Keep the tailored CV honest: identity, roles, dates, education, and earlier roles always come
 * from the base; skills, projects, and headline parts must already exist in it.
 */
export function guardTailored(base: CvDocument, tailored: CvDocument): CvDocument {
  const baseSkills = new Map(
    base.skills.flatMap((g) => g.items.map((i) => [lc(i), { item: i, group: g.group }] as const)),
  );
  const baseGroups = new Map(base.skills.map((g) => [lc(g.group), g.group] as const));
  const skills = tailored.skills.flatMap((g) => {
    const known = [...new Set(g.items.map(lc))].flatMap((i) => baseSkills.get(i) ?? []);
    if (known.length === 0) return [];
    return [
      { group: baseGroups.get(lc(g.group)) ?? known[0]!.group, items: known.map((k) => k.item) },
    ];
  });

  const headParts = new Map(base.headline.split("|").map((p) => [lc(p), p.trim()] as const));
  const pickedHead = tailored.headline.split("|").map((p) => headParts.get(lc(p)));
  const headline = pickedHead.every((p) => p !== undefined)
    ? pickedHead.join(" | ")
    : base.headline;

  const tailoredRoles = new Map(tailored.experience.map((e) => [lc(e.company), e] as const));
  const experience = base.experience.map((e) => {
    const bullets = tailoredRoles.get(lc(e.company))?.bullets.map(tidyProse).filter(Boolean);
    return { ...e, bullets: bullets?.length ? bullets : e.bullets };
  });

  const baseProjects = new Map(base.projects.map((p) => [lc(p.name), p] as const));
  const projects = tailored.projects.flatMap((p) => {
    const original = baseProjects.get(lc(p.name));
    return original
      ? [{ ...original, description: tidyProse(p.description) || original.description }]
      : [];
  });

  return {
    ...base,
    headline,
    summary: tidyProse(tailored.summary) || base.summary,
    skills: skills.length ? skills : base.skills,
    experience,
    projects: projects.length ? projects : base.projects,
  };
}

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** data/cv-base.json: the original CV as data. Edit it by hand to fix the transcription. */
export function baseCvPath(dataDir: string): string {
  return path.join(dataDir, "cv-base.json");
}

const BaseFile = z.object({ sourceHash: z.string(), document: CvDocument });

/** Transcribe the CV once; reuse the saved transcription (including hand edits) until the PDF changes. */
export async function loadBaseCv(
  llm: LLM,
  model: string,
  cvPath: string,
  dataDir: string,
): Promise<CvDocument> {
  const bytes = fs.readFileSync(cvPath);
  const file = baseCvPath(dataDir);
  if (fs.existsSync(file)) {
    const saved = BaseFile.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (saved.sourceHash === sha(bytes)) return saved.document;
  }
  const isPdf = cvPath.toLowerCase().endsWith(".pdf");
  const part: ContentPart =
    isPdf && llm.supportsDocuments
      ? { type: "pdf", bytes, title: "CV" }
      : { type: "text", text: isPdf ? await pdfToText(bytes) : bytes.toString("utf8") };
  const document = await llm.structured({
    model,
    system: BASE_SYSTEM,
    content: [part, { type: "text", text: "Transcribe this CV." }],
    schema: CvDocument,
    effort: "low",
  });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sourceHash: sha(bytes), document }, null, 2));
  return document;
}

export async function tailorCv(
  llm: LLM,
  model: string,
  base: CvDocument,
  job: Job,
  match?: Pick<MatchResult, "strengths" | "gaps">,
): Promise<CvDocument> {
  const content = [
    `CV\n${JSON.stringify(base, null, 2)}`,
    `JOB\n${JSON.stringify({ title: job.title, company: job.company, location: job.location }, null, 2)}`,
    match
      ? `MATCH NOTES\nStrengths: ${match.strengths.join("; ")}\nGaps: ${match.gaps.join("; ")}`
      : "",
    `DESCRIPTION\n${job.description.slice(0, Math.min(8000, llm.maxInputChars))}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const tailored = guardTailored(
    base,
    await llm.structured({
      model,
      system: TAILOR_SYSTEM,
      content,
      schema: CvDocument,
      effort: "medium",
    }),
  );
  const hits = findCliches(tailored.summary);
  if (hits.length === 0) return tailored;
  const summary = tidyProse(
    await llm.text({
      model,
      system:
        "Rewrite the CV summary without the listed phrases. Same facts, same length. Return only the summary.",
      content: `SUMMARY\n${tailored.summary}\n\nRemove: ${hits.join(", ")}`,
      effort: "low",
    }),
  );
  return { ...tailored, summary: summary || tailored.summary };
}

export async function renderCvPdf(doc: CvDocument, outPath: string): Promise<void> {
  const browser = await chromium.launch(launchOptions(currentBrowser()));
  try {
    const page = await browser.newPage();
    await page.setContent(renderCvHtml(doc), { waitUntil: "load" });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await page.pdf({
      path: outPath,
      format: "Letter",
      preferCSSPageSize: true,
      printBackground: true,
    });
  } finally {
    await browser.close();
  }
}

interface TailoredCv {
  pdfPath: string;
  document: CvDocument;
}

/** data/cvs/<job>/<First>-<Last>-CV.pdf, so the uploaded file carries the candidate's name. */
export function tailoredCvPaths(dataDir: string, jobId: string, name: string) {
  const dir = path.join(dataDir, "cvs", slug(jobId));
  const file = `${
    name
      .trim()
      .split(/\s+/)
      .join("-")
      .replace(/[^\w-]/g, "") || "CV"
  }-CV.pdf`;
  return { dir, pdf: path.join(dir, file), json: path.join(dir, "cv.json") };
}

interface EnsureCvInput {
  llm: LLM;
  model: string;
  cvPath: string;
  dataDir: string;
  job: Job;
  match?: Pick<MatchResult, "strengths" | "gaps">;
  regenerate?: boolean;
}

/** Reuse the job's tailored CV if it exists, otherwise tailor and render one. */
export async function ensureTailoredCv(input: EnsureCvInput): Promise<TailoredCv> {
  const base = await loadBaseCv(input.llm, input.model, input.cvPath, input.dataDir);
  const paths = tailoredCvPaths(input.dataDir, input.job.id, base.name);
  if (!input.regenerate && fs.existsSync(paths.pdf) && fs.existsSync(paths.json)) {
    return {
      pdfPath: paths.pdf,
      document: CvDocument.parse(JSON.parse(fs.readFileSync(paths.json, "utf8"))),
    };
  }
  const document = await tailorCv(input.llm, input.model, base, input.job, input.match);
  await renderCvPdf(document, paths.pdf);
  fs.writeFileSync(paths.json, JSON.stringify(document, null, 2));
  return { pdfPath: paths.pdf, document };
}
