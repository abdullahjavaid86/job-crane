import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyToJob, type ApplyOptions } from "../src/apply/applier.ts";
import type { ButtonInfo, FieldInfo, FormPlan } from "../src/apply/formFiller.ts";
import { closeBrowser } from "../src/browser.ts";
import type { StructuredRequest } from "../src/llm/types.ts";
import { DEFAULT_CRITERIA } from "../src/types.ts";
import { renderCvPdf } from "../src/cv/tailor.ts";
import type { CvDocument } from "../src/cv/document.ts";
import type { z } from "zod";
import { fakeLLM, job, testCv, testProfile } from "./helpers.ts";

const page = (withCoverLetter: boolean, withResume = false) => `<!doctype html><html><body>
<h1>Apply</h1>
<label for="name">Full name</label><input id="name" name="name">
${withCoverLetter ? `<label for="cl">Cover letter</label><textarea id="cl"></textarea>` : ""}
${withResume ? `<label for="cv">Resume</label><input id="cv" type="file"><p id="uploaded"></p>` : ""}
<button type="button" onclick="document.body.innerHTML='<p>Thank you for applying!</p>'">Submit application</button>
</body></html>`;

let dir: string;
let plainUrl: string;
let letterUrl: string;
let resumeUrl: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-apply-"));
  fs.writeFileSync(path.join(dir, "cv.pdf"), "%PDF-1.4 fake");
  fs.writeFileSync(path.join(dir, "plain.html"), page(false));
  fs.writeFileSync(path.join(dir, "letter.html"), page(true));
  fs.writeFileSync(path.join(dir, "resume.html"), page(false, true));
  resumeUrl = pathToFileURL(path.join(dir, "resume.html")).href;
  plainUrl = pathToFileURL(path.join(dir, "plain.html")).href;
  letterUrl = pathToFileURL(path.join(dir, "letter.html")).href;
});
afterAll(async () => {
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true });
});

function inventoryFrom(req: StructuredRequest<z.ZodType>) {
  const m = /\nFIELDS:\n([\s\S]*?)\n\nBUTTONS:\n([\s\S]*?)\n\nPAGE TEXT:/.exec(String(req.content));
  if (!m) throw new Error("no inventory in prompt");
  return { fields: JSON.parse(m[1]!) as FieldInfo[], buttons: JSON.parse(m[2]!) as ButtonInfo[] };
}

/** Fill the name, use the cover letter action when there is a box for it, then final submit. */
function formPlan(req: StructuredRequest<z.ZodType>, unanswered: string[] = []): FormPlan {
  const { fields, buttons } = inventoryFrom(req);
  return {
    pageState: "form",
    fieldActions: fields.map((f) =>
      f.label === "Cover letter"
        ? { fieldId: f.id, action: "fill_cover_letter", value: "" }
        : f.kind === "file"
          ? { fieldId: f.id, action: "upload_cv", value: "" }
          : { fieldId: f.id, action: "fill", value: "Ada Khan" },
    ),
    nextButtonId: buttons.find((b) => b.text === "Submit application")!.id,
    nextButtonIsFinalSubmit: true,
    unanswered,
    note: "filled",
  };
}

const loginPlan: FormPlan = {
  pageState: "login_required",
  fieldActions: [],
  nextButtonId: null,
  nextButtonIsFinalSubmit: false,
  unanswered: [],
  note: "sign in wall",
};

function setup(
  url: string,
  plans: Array<(req: StructuredRequest<z.ZodType>) => FormPlan | CvDocument>,
  answers: string[],
  over: Partial<ApplyOptions> = {},
) {
  const questions: string[] = [];
  const fake = fakeLLM({
    structured: (req) => plans.shift()!(req),
    text: () => "Hi Acme team,\n\nI built the billing API.\n\nThanks,\nAda Khan",
  });
  const opts: ApplyOptions = {
    model: "m",
    dataDir: dir,
    headless: true,
    cvPath: path.join(dir, "cv.pdf"),
    tailorCv: false,
    auto: false,
    interactive: true,
    ask: async (q) => {
      questions.push(q);
      return answers.shift() ?? "";
    },
    ...over,
  };
  const j = job({ id: `test:${Math.random().toString(36).slice(2)}`, url, company: "Acme" });
  return {
    run: () => applyToJob(fake.llm, testProfile, DEFAULT_CRITERIA, j, opts),
    questions,
    fake,
  };
}

describe("applyToJob review prompt", () => {
  it("submits when the user answers y, without writing a letter the form never asked for", async () => {
    const t = setup(plainUrl, [formPlan], ["y"]);
    const rec = await t.run();
    expect(rec.status).toBe("applied");
    expect(t.questions).toHaveLength(1);
    expect(t.questions[0]).toMatch(/Submit "React Developer" at Acme\?/);
    expect(t.fake.textCalls).toHaveLength(0);
    expect(rec.coverLetterPath).toBeNull();
  });

  it("records a skip when the user answers s", async () => {
    const rec = await setup(plainUrl, [formPlan], ["s"]).run();
    expect(rec).toMatchObject({ status: "skipped", notes: "Skipped at the review prompt." });
  });

  it("leaves the form open for the user on any other answer", async () => {
    const rec = await setup(plainUrl, [formPlan], [""]).run();
    expect(rec.status).toBe("needs_manual");
    expect(rec.notes).toMatch(/^Left open for you at file:/);
  });

  it("names unanswered questions and still submits after the user fills them", async () => {
    const t = setup(plainUrl, [(r) => formPlan(r, ["Notice period"])], ["y"]);
    expect((await t.run()).status).toBe("applied");
  });

  it("stops before submit without asking when not interactive", async () => {
    const t = setup(plainUrl, [formPlan], [], { interactive: false });
    const rec = await t.run();
    expect(rec.status).toBe("needs_manual");
    expect(rec.notes).toMatch(/stopped before final submit/);
    expect(t.questions).toEqual([]);
  });

  it("reports unanswered questions without asking when not interactive", async () => {
    const t = setup(plainUrl, [(r) => formPlan(r, ["Notice period"])], [], {
      interactive: false,
    });
    const rec = await t.run();
    expect(rec.notes).toBe("Ready to submit but 1 required question(s) need you: Notice period");
  });

  it("submits straight through in auto mode", async () => {
    const t = setup(plainUrl, [formPlan], [], { auto: true, interactive: false });
    expect((await t.run()).status).toBe("applied");
    expect(t.questions).toEqual([]);
  });
});

describe("applyToJob login wall", () => {
  it("waits for the user to sign in, then carries on with the same job", async () => {
    const t = setup(plainUrl, [() => loginPlan, formPlan], ["", "y"]);
    const rec = await t.run();
    expect(rec.status).toBe("applied");
    expect(t.questions[0]).toMatch(/^ {2}Sign in in the browser window/);
    expect(t.fake.structuredCalls).toHaveLength(2);
    expect(String(t.fake.structuredCalls[1]!.content)).toContain("STEP 1.");
  });

  it("moves on when the user answers s, keeping the job for a retry", async () => {
    const t = setup(plainUrl, [() => loginPlan], ["s"]);
    const rec = await t.run();
    expect(rec.status).toBe("login_required");
    expect(t.fake.textCalls).toHaveLength(0);
  });

  it("gives up without asking when not interactive", async () => {
    const t = setup(plainUrl, [() => loginPlan], [], { interactive: false });
    expect((await t.run()).status).toBe("login_required");
    expect(t.questions).toEqual([]);
  });
});

describe("applyToJob AI-training checks", () => {
  it("skips a posting that reads as AI-training work without opening the browser or the model", async () => {
    const fake = fakeLLM({});
    const rec = await applyToJob(
      fake.llm,
      testProfile,
      DEFAULT_CRITERIA,
      job({ url: plainUrl, description: "Join our AI training project, paid per task." }),
      {
        model: "m",
        dataDir: dir,
        headless: true,
        cvPath: path.join(dir, "cv.pdf"),
        tailorCv: false,
        auto: true,
        interactive: false,
      },
    );
    expect(rec.status).toBe("skipped");
    expect(rec.notes).toMatch(/^Skipped: looks like AI-training data work, not a hire/);
    expect(fake.structuredCalls).toHaveLength(0);
  });

  it("skips when the application page itself reveals AI-training work", async () => {
    const t = setup(
      plainUrl,
      [() => ({ ...loginPlan, pageState: "ai_training", note: "interview recorded for training" })],
      [],
    );
    const rec = await t.run();
    expect(rec.status).toBe("skipped");
    expect(rec.notes).toMatch(/^Skipped: AI-training data work, not a hire\. interview recorded/);
    expect(t.questions).toEqual([]);
  });
});

describe("applyToJob cover letter", () => {
  it("writes the letter only when the form has a box for it, and records where it went", async () => {
    const t = setup(letterUrl, [formPlan], ["y"]);
    const rec = await t.run();
    expect(rec.status).toBe("applied");
    expect(t.fake.textCalls).toHaveLength(1);
    expect(rec.coverLetterPath).not.toBeNull();
    expect(fs.readFileSync(rec.coverLetterPath!, "utf8")).toMatch(/^Hi Acme team,/);
  });
});

describe("applyToJob tailored CV", () => {
  // Renders two PDFs in Chromium (the CV, then the tailored one): slow on CI's Windows machines.
  it("uploads a CV tailored to the job when the form asks for one", async () => {
    await renderCvPdf(testCv, path.join(dir, "cv.pdf"));
    const t = setup(
      resumeUrl,
      [formPlan, () => testCv, () => ({ ...testCv, summary: "Tailored." })],
      ["y"],
      {
        tailorCv: true,
      },
    );
    const rec = await t.run();
    expect(rec.status).toBe("applied");
    expect(rec.notes).not.toContain("tailored CV failed");
    expect(t.fake.structuredCalls).toHaveLength(3);
    const tailored = path.join(dir, "cvs");
    const files = fs.readdirSync(tailored, { recursive: true }).map(String);
    expect(files.some((f) => f.endsWith("Ada-Khan-CV.pdf"))).toBe(true);
  }, 45_000);

  it("falls back to the original CV when tailoring fails, and says so", async () => {
    const t = setup(
      resumeUrl,
      [
        formPlan,
        () => {
          throw new Error("model down");
        },
      ],
      ["y"],
      { tailorCv: true },
    );
    const rec = await t.run();
    expect(rec.status).toBe("applied");
    expect(rec.notes).toContain("tailored CV failed, uploaded the original: model down");
  });
});
