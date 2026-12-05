import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  coverLetterPath,
  ensureCoverLetter,
  findCliches,
  tidyProse,
  writeCoverLetter,
} from "../src/apply/coverLetter.ts";
import { DEFAULT_CRITERIA } from "../src/types.ts";
import { fakeLLM, job, testProfile } from "./helpers.ts";

const CLEAN =
  "Hi Acme team,\n\nI built the billing API at Foo.\n\nHappy to talk this week.\n\nThanks,\nAda Khan";

describe("tidyProse", () => {
  it("replaces em and en dashes with commas", () => {
    expect(tidyProse("I shipped it — fast. Then – again.")).toBe(
      "I shipped it, fast. Then, again.",
    );
  });
  it("strips bold markdown, trailing spaces, and extra blank lines", () => {
    expect(tidyProse("  **Hello**  \n\n\n\nThere  ")).toBe("Hello\n\nThere");
  });
  it("leaves hyphenated words alone", () => {
    expect(tidyProse("full-stack, 5-year")).toBe("full-stack, 5-year");
  });
  it("handles empty input", () => {
    expect(tidyProse("")).toBe("");
  });
});

describe("findCliches", () => {
  it("finds stock phrases regardless of case or curly apostrophes", () => {
    expect(findCliches("I’m excited to LEVERAGE my skills.")).toEqual(["i'm excited", "leverage"]);
  });
  it("matches whole words only", () => {
    expect(findCliches("Built a leveraged-buyout model")).toEqual([]);
    expect(findCliches(CLEAN)).toEqual([]);
  });
});

describe("writeCoverLetter", () => {
  it("tells the model where the candidate works from, not the job's location", async () => {
    const { llm, textCalls } = fakeLLM({ text: () => CLEAN });
    const letter = await writeCoverLetter(
      llm,
      "m",
      testProfile,
      DEFAULT_CRITERIA,
      job({ location: "Yogyakarta" }),
    );
    expect(letter).toBe(CLEAN);
    expect(textCalls).toHaveLength(1);
    expect(textCalls[0]!.content).toContain(
      "CANDIDATE LOCATION\nLahore, Pakistan, working remotely",
    );
    expect(textCalls[0]!.system).toMatch(/Never say they are in, live in, or will move to/);
  });

  it("rewrites once when the draft contains stock phrases, naming them", async () => {
    const drafts = ["I am writing to apply. I'm passionate about Node — truly.", CLEAN];
    const { llm, textCalls } = fakeLLM({ text: () => drafts.shift()! });
    const letter = await writeCoverLetter(llm, "m", testProfile, DEFAULT_CRITERIA, job());
    expect(letter).toBe(CLEAN);
    expect(textCalls).toHaveLength(2);
    expect(textCalls[1]!.content).toContain("without these phrases: i am writing to, passionate");
    expect(textCalls[1]!.content).toContain("I'm passionate about Node, truly.");
  });
});

describe("ensureCoverLetter", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-cl-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes once, then reuses the saved file until asked to regenerate", async () => {
    const j = job({ id: "linkedin:42" });
    let n = 0;
    const { llm, textCalls } = fakeLLM({ text: () => `${CLEAN} ${++n}` });
    const first = await ensureCoverLetter(llm, "m", testProfile, DEFAULT_CRITERIA, j, dir);
    expect(first.path).toBe(coverLetterPath(dir, j.id));
    expect(fs.readFileSync(first.path, "utf8")).toBe(`${CLEAN} 1`);

    fs.writeFileSync(first.path, "edited by hand");
    const again = await ensureCoverLetter(llm, "m", testProfile, DEFAULT_CRITERIA, j, dir);
    expect(again.text).toBe("edited by hand");
    expect(textCalls).toHaveLength(1);

    const fresh = await ensureCoverLetter(llm, "m", testProfile, DEFAULT_CRITERIA, j, dir, true);
    expect(fresh.text).toBe(`${CLEAN} 2`);
  });
});
