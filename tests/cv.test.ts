import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderCvHtml, type CvDocument } from "../src/cv/document.ts";
import {
  baseCvPath,
  ensureTailoredCv,
  guardTailored,
  loadBaseCv,
  renderCvPdf,
  tailorCv,
  tailoredCvPaths,
} from "../src/cv/tailor.ts";
import { fakeLLM, job, testCv } from "./helpers.ts";

const BASE = testCv;

describe("guardTailored", () => {
  it("keeps reworded content but restores identity, roles, dates, and education", () => {
    const tailored: CvDocument = {
      ...BASE,
      name: "Someone Else",
      contacts: [{ text: "evil", url: "https://evil.example" }],
      headline: "Senior Full-Stack Engineer | AI Architect",
      summary: "Node.js lead — ships billing systems.",
      experience: [
        {
          title: "CTO",
          company: "dologics",
          dates: "2010 - PRESENT",
          bullets: ["Runs AWS deploys for Node services.", ""],
        },
        { title: "Founder", company: "Invented Inc", dates: "2020", bullets: ["Made it up."] },
      ],
      education: [{ degree: "PhD", institution: "MIT", dates: "2020" }],
    };
    const out = guardTailored(BASE, tailored);
    expect(out.name).toBe("Ada Khan");
    expect(out.contacts).toEqual(BASE.contacts);
    expect(out.headline).toBe("Senior Full-Stack Engineer | AI Architect");
    expect(out.summary).toBe("Node.js lead, ships billing systems.");
    expect(out.experience).toEqual([
      { ...BASE.experience[0], bullets: ["Runs AWS deploys for Node services."] },
      BASE.experience[1],
    ]);
    expect(out.education).toEqual(BASE.education);
    expect(out.previousExperience).toEqual(BASE.previousExperience);
  });

  it("drops skills, skill groups, and projects that are not in the CV", () => {
    const out = guardTailored(BASE, {
      ...BASE,
      skills: [
        { group: "Backend", items: ["typescript", "Rust", "PostgreSQL", "TypeScript"] },
        { group: "Made Up", items: ["Kubernetes"] },
      ],
      projects: [
        { name: "mozn", tagline: "changed", description: "PDF reports for banks." },
        { name: "Skynet", tagline: "", description: "Invented." },
      ],
    });
    expect(out.skills).toEqual([
      { group: "Programming Languages", items: ["TypeScript", "PostgreSQL"] },
    ]);
    expect(out.projects).toEqual([
      { name: "Mozn", tagline: "Fintech Platform", description: "PDF reports for banks." },
    ]);
  });

  it("falls back to the original when the model returns nothing usable", () => {
    const out = guardTailored(BASE, {
      ...BASE,
      headline: "Chief Wizard",
      summary: "",
      skills: [{ group: "X", items: ["Cobol"] }],
      projects: [],
      experience: [],
    });
    expect(out).toEqual(BASE);
  });
});

describe("renderCvHtml", () => {
  it("lays the CV out in the original's section order", () => {
    const html = renderCvHtml(BASE);
    const order = [
      "<h1>Ada Khan</h1>",
      "Summary",
      "Skills",
      "Experience",
      "Previous Experience",
      "Selected AI &amp; SaaS Projects",
      "Education",
    ];
    const positions = order.map((s) => html.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    expect(html).toContain("<b>Technical Team Lead | DoLogics</b>");
    expect(html).toContain('<a href="mailto:ada@example.com">ada@example.com</a>');
    expect(html).toContain(
      "<b>Maxximus (AI-Driven Services Platform):</b> Booking platform with RAG.",
    );
  });
  it("escapes text and links only safe URLs", () => {
    const html = renderCvHtml({
      ...BASE,
      summary: "<script>alert(1)</script>",
      contacts: [{ text: "x", url: "javascript:alert(1)" }],
    });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("javascript:");
  });
  it("leaves out empty sections", () => {
    const html = renderCvHtml({ ...BASE, previousExperience: [], projects: [], extraSections: [] });
    expect(html).not.toContain("Previous Experience");
    expect(html).not.toContain("Selected AI");
  });
});

describe("CV files", () => {
  let dir: string;
  let cvPath: string;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-cv-"));
    cvPath = path.join(dir, "cv.pdf");
    await renderCvPdf(BASE, cvPath);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("renders a real PDF", () => {
    expect(fs.readFileSync(cvPath).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("transcribes the CV once and reuses it, including hand edits, until the PDF changes", async () => {
    const { llm, structuredCalls } = fakeLLM({ structured: () => BASE });
    expect((await loadBaseCv(llm, "m", cvPath, dir)).name).toBe("Ada Khan");
    const saved = JSON.parse(fs.readFileSync(baseCvPath(dir), "utf8")) as { document: CvDocument };
    saved.document.name = "Ada K.";
    fs.writeFileSync(baseCvPath(dir), JSON.stringify(saved));
    expect((await loadBaseCv(llm, "m", cvPath, dir)).name).toBe("Ada K.");
    expect(structuredCalls).toHaveLength(1);
    expect(JSON.stringify(structuredCalls[0]!.content)).toContain("Technical Team Lead | DoLogics");
    await renderCvPdf({ ...BASE, summary: "Updated." }, cvPath);
    expect((await loadBaseCv(llm, "m", cvPath, dir)).name).toBe("Ada Khan");
    expect(structuredCalls).toHaveLength(2);
  });

  it("rewrites a summary that uses stock phrases", async () => {
    const { llm, textCalls } = fakeLLM({
      structured: () => ({ ...BASE, summary: "Passionate engineer who will leverage React." }),
      text: () => "Engineer who ships React.",
    });
    const out = await tailorCv(llm, "m", BASE, job(), { strengths: ["React"], gaps: ["Go"] });
    expect(out.summary).toBe("Engineer who ships React.");
    expect(textCalls[0]!.content).toContain("Remove: passionate, leverage");
  });

  it("tailors per job, reuses the file, and regenerates on request", async () => {
    let n = 0;
    const { llm } = fakeLLM({ structured: () => ({ ...BASE, summary: `Version ${++n}.` }) });
    const j = job({ id: "linkedin:77", title: "Node.js Lead" });
    const first = await ensureTailoredCv({ llm, model: "m", cvPath, dataDir: dir, job: j });
    expect(path.basename(first.pdfPath)).toBe("Ada-Khan-CV.pdf");
    expect(first.pdfPath).toBe(tailoredCvPaths(dir, j.id, "Ada Khan").pdf);
    const again = await ensureTailoredCv({ llm, model: "m", cvPath, dataDir: dir, job: j });
    expect(again.document.summary).toBe(first.document.summary);
    const fresh = await ensureTailoredCv({
      llm,
      model: "m",
      cvPath,
      dataDir: dir,
      job: j,
      regenerate: true,
    });
    expect(fresh.document.summary).not.toBe(first.document.summary);
  });
});
