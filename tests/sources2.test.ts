import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ashbySource,
  greenhouseSource,
  leverSource,
  mapAshby,
  mapGreenhouse,
  mapLever,
  type AshbyJob,
  type GreenhouseJob,
  type LeverJob,
} from "../src/sources/boards.ts";
import { adzunaSource, findworkSource, joobleSource } from "../src/sources/keyed.ts";
import { hackernews, mapHn, parseHnHeader, type HnComment } from "../src/sources/hackernews.ts";
import { rolesFor, titleFits } from "../src/sources/roles.ts";
import { selectSources, sourceCatalog } from "../src/sources/index.ts";
import { applySourcePatch, SourceSettings } from "../src/sources/settings.ts";
import { mapWellfound, parseWellfoundJob, parseWellfoundRole } from "../src/sources/wellfound.ts";
import { mapYc, parseYcJob, parseYcList, postedFromAge } from "../src/sources/ycombinator.ts";
import { DEFAULT_CRITERIA, Job } from "../src/types.ts";
import { keepValidJobs } from "../src/sources/common.ts";

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, "fixtures", "sources", name), "utf8");
const json = <T>(name: string) => JSON.parse(fixture(name)) as T;
const valid = (j: Job | null) => expect(Job.safeParse(j).success).toBe(true);
const ctx = (keywords: string[], limit = 50) => ({ criteria: DEFAULT_CRITERIA, keywords, limit });

afterEach(() => vi.unstubAllGlobals());

/** Answers fetch from a URL → body map; anything else is a 404. */
function stubFetch(routes: Record<string, string>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([k]) => url.startsWith(k));
    return hit ? new Response(hit[1], { status: 200 }) : new Response("not found", { status: 404 });
  });
  return calls;
}

/** Records each request and answers with `body` (or the given status). */
function stubKeyed(body: string, status = 200) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status });
  });
  return calls;
}

describe("rolesFor and titleFits", () => {
  it("maps search terms to role pages", () => {
    expect(rolesFor(["react developer", "node.js developer"], "yc")).toEqual(["software-engineer"]);
    expect(rolesFor(["react developer"], "wellfound")).toEqual([
      "software-engineer",
      "frontend-engineer",
      "full-stack-engineer",
    ]);
    expect(rolesFor(["product designer", "devops"], "wellfound")).toEqual([
      "designer",
      "devops-engineer",
    ]);
    expect(rolesFor(["ux designer", "product manager"], "yc")).toEqual([
      "designer",
      "product-manager",
    ]);
    // Nothing recognisable: engineering is the default.
    expect(rolesFor([], "yc")).toEqual(["software-engineer"]);
  });
  it("keeps titles in the searched role family or naming a searched skill", () => {
    const kw = ["react developer", "node.js developer"];
    expect(titleFits("Backend Engineer, GitLab Orbit", kw)).toBe(true);
    expect(titleFits("Senior React Native Developer", kw)).toBe(true);
    expect(titleFits("Administrative Business Partner", kw)).toBe(false);
    expect(titleFits("Account Executive", kw)).toBe(false);
    expect(titleFits("Anything", [])).toBe(true);
  });
});

describe("Y Combinator", () => {
  it("parses the role page and the job page", () => {
    const posts = parseYcList(fixture("yc-list.html"));
    expect(posts).toHaveLength(3);
    expect(posts[0]).toMatchObject({ id: 95790, companyName: "Postscript" });
    const detail = parseYcJob(fixture("yc-job.html"));
    expect(detail.description).toContain("Postscript");
    const j = mapYc(posts[0]!, detail.description, new Date("2026-12-04T00:00:00Z"));
    valid(j);
    expect(j).toMatchObject({
      id: "ycombinator:95790",
      source: "ycombinator",
      company: "Postscript",
      url: "https://www.ycombinator.com/companies/postscript/jobs/ktOBqUe-senior-software-engineer-full-stack-80-backend",
      workMode: "remote",
      employmentType: "full_time",
      salaryText: "$175K - $220K",
    });
    expect(j.applyUrl).toMatch(/^https:\/\/account\.ycombinator\.com\/authenticate\?continue=/);
  });
  it("turns '17 days' into a date", () => {
    const now = new Date("2026-12-04T00:00:00Z");
    expect(postedFromAge("17 days", now)).toBe("2026-11-17T00:00:00.000Z");
    expect(postedFromAge("about 1 month", now)).toBe("2026-11-04T00:00:00.000Z");
    expect(postedFromAge("", now)).toBeNull();
  });
  it("throws a clear error when the page has no data", () => {
    expect(() => parseYcList("<html></html>")).toThrow(/no job data/);
  });
});

describe("Hacker News: Who is hiring", () => {
  const item = json<{ id: number; children: HnComment[] }>("hn-item.json");
  it("reads the Company | Role | Location header", () => {
    expect(parseHnHeader(item.children[0]!.text!)).toMatchObject({
      company: "Tasig",
      title: "Founding engineer, as an owner",
    });
    expect(
      parseHnHeader("Shepherd (Series B) | ONSITE | San Francisco, CA &amp; New York<p>…"),
    ).toMatchObject({
      company: "Shepherd (Series B)",
      title: "Shepherd (Series B): open roles",
      location: "ONSITE",
    });
    expect(parseHnHeader("Is this still on? Asking for a friend.")).toBeNull();
  });
  it("maps posts and skips deleted ones, headerless ones, and replies", () => {
    const jobs = item.children.map((c) => mapHn(c, item.id));
    expect(jobs.filter(Boolean)).toHaveLength(3);
    for (const j of jobs.filter(Boolean)) valid(j);
    const flywheel = jobs[2]!;
    expect(flywheel).toMatchObject({
      id: "hackernews:50716636",
      workMode: "remote",
      employmentType: "contract",
      url: "https://news.ycombinator.com/item?id=50716636",
    });
    expect(mapHn({ ...item.children[0]!, parent_id: 999 }, item.id)).toBeNull();
  });
  it("searches the newest hiring thread", async () => {
    const calls = stubFetch({
      "https://hn.algolia.com/api/v1/search_by_date": fixture("hn-search.json"),
      "https://hn.algolia.com/api/v1/items/": fixture("hn-item.json"),
    });
    const jobs = await hackernews.search(ctx(["engineer"]));
    expect(calls[1]).toBe(`https://hn.algolia.com/api/v1/items/${item.id}`);
    expect(jobs.map((j) => j.id)).toContain("hackernews:50716636");
  });
});

/** A Wellfound job page whose JSON-LD carries the given `applicantLocationRequirements`. */
const page = (req: unknown) =>
  `<script type="application/ld+json">${JSON.stringify({
    description: "<p>Build things</p>",
    jobLocationType: "TELECOMMUTE",
    applicantLocationRequirements: req,
  })}</script>`;

describe("Wellfound", () => {
  it("joins each listing with its company", () => {
    const rows = parseWellfoundRole(fixture("wellfound-role.html"));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]!.startup.name).toBe("Cleanview");
    const detail = parseWellfoundJob(fixture("wellfound-job.html"));
    expect(detail).toMatchObject({ remote: true, countries: ["United States"] });
    expect(detail.description).toContain("Cleanview");
    const j = mapWellfound(rows[0]!.listing, rows[0]!.startup, detail);
    valid(j);
    expect(j).toMatchObject({
      id: "wellfound:5154538",
      company: "Cleanview",
      workMode: "remote",
      employmentType: "full_time",
      location: "Remote (United States)",
      url: "https://wellfound.com/jobs/5154538-software-engineer",
    });
    expect(j.salaryText).toBe("$80k – $120k");
  });
  it("reads a single applicant location given as an object, not a list", () => {
    expect(parseWellfoundJob(page({ "@type": "Country", name: "Canada" })).countries).toEqual([
      "Canada",
    ]);
    expect(parseWellfoundJob(page([{ name: "Canada" }, {}])).countries).toEqual(["Canada"]);
    expect(parseWellfoundJob(page(undefined)).countries).toEqual([]);
  });
  it("maps a listing without its detail page", () => {
    const [row] = parseWellfoundRole(fixture("wellfound-role.html"));
    valid(mapWellfound(row!.listing, row!.startup, null));
  });
});

describe("company boards", () => {
  it("maps Greenhouse, Lever and Ashby postings", () => {
    const gh = mapGreenhouse(json<{ jobs: GreenhouseJob[] }>("greenhouse.json").jobs[0]!, "gitlab");
    valid(gh);
    expect(gh).toMatchObject({
      id: "greenhouse:gitlab:8771512002",
      company: "GitLab",
      workMode: "remote",
    });
    expect(gh.description).not.toContain("&lt;");
    const lv = mapLever(json<LeverJob[]>("lever.json")[0]!, "palantir");
    valid(lv);
    expect(lv).toMatchObject({
      company: "Palantir",
      workMode: "hybrid",
      employmentType: "full_time",
    });
    const ab = mapAshby(json<{ jobs: AshbyJob[] }>("ashby.json").jobs[0]!, "ramp");
    valid(ab);
    // Ashby flags hybrid jobs as remote too; the workplace type wins.
    expect(ab).toMatchObject({ company: "Ramp", workMode: "hybrid", employmentType: "full_time" });
    expect(ab.salaryText).toContain("$211.4K");
  });
  it("searches each company, keeps fitting titles, and survives a missing company", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubFetch({
      "https://boards-api.greenhouse.io/v1/boards/gitlab/jobs": fixture("greenhouse.json"),
    });
    const jobs = await greenhouseSource(["nosuchco", "gitlab"]).search(ctx(["backend engineer"]));
    expect(jobs.map((j) => j.id)).toEqual([
      "greenhouse:gitlab:8771512002",
      "greenhouse:gitlab:8962191002",
    ]);
    expect(warn.mock.calls.flat().join(" ")).toMatch(/nosuchco/);
    stubFetch({ "https://api.lever.co/v0/postings/palantir": fixture("lever.json") });
    expect(await leverSource(["palantir"]).search(ctx(["backend engineer"]))).toEqual([]);
    stubFetch({ "https://api.ashbyhq.com/posting-api/job-board/ramp": fixture("ashby.json") });
    expect(await ashbySource(["ramp"]).search(ctx(["android engineer"], 1))).toHaveLength(1);
  });
});

describe("sources that need a key", () => {
  it("Adzuna: maps results and sends the app id and key", async () => {
    const calls = stubKeyed(fixture("adzuna.json"));
    const jobs = await adzunaSource({ appId: "id1", appKey: "key-secret-1", country: "gb" }).search(
      ctx(["react developer"]),
    );
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.adzuna.com/v1/api/jobs/gb/search/1");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      app_id: "id1",
      app_key: "key-secret-1",
      what: "react developer",
    });
    for (const j of jobs) valid(j);
    expect(jobs[0]).toMatchObject({
      id: "adzuna:5012345678",
      title: "Senior React Developer (Remote)",
      company: "Acme Ltd",
      workMode: "remote",
      employmentType: "contract",
      applyUrl: "https://www.adzuna.co.uk/jobs/land/ad/5012345678?se=abc",
      salaryCurrency: "GBP",
    });
    expect(jobs[1]!.salaryText).toBe("");
  });

  it("Jooble: posts the search with the key in the path", async () => {
    const calls = stubKeyed(fixture("jooble.json"));
    const jobs = await joobleSource({ apiKey: "jk-123", location: "Remote" }).search(
      ctx(["react"]),
    );
    expect(calls[0]!.url).toBe("https://jooble.org/api/jk-123");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      keywords: "react",
      location: "Remote",
    });
    valid(jobs[0]!);
    expect(jobs[0]).toMatchObject({
      id: "jooble:-8123456789012345678",
      workMode: "remote",
      employmentType: "part_time",
      salaryPeriod: "hour",
    });
    expect(jobs[0]!.description).not.toContain("<b>");
  });

  it("Findwork: sends the token header and maps remote jobs", async () => {
    const calls = stubKeyed(fixture("findwork.json"));
    const jobs = await findworkSource({ token: "fw-token" }).search(ctx(["python"]));
    expect(calls[0]!.url).toBe(
      "https://findwork.dev/api/jobs/?search=python&remote=true&sort_by=date",
    );
    expect(new Headers(calls[0]!.init?.headers).get("authorization")).toBe("Token fw-token");
    valid(jobs[0]!);
    expect(jobs[0]).toMatchObject({
      id: "findwork:98765",
      title: "Backend Engineer (Python)",
      workMode: "remote",
      employmentType: "full_time",
      location: "Worldwide",
      tags: ["python", "postgres"],
    });
  });

  it("Findwork: a posting without a role does not break the search", async () => {
    const data = json<{ results: Array<Record<string, unknown>> }>("findwork.json");
    data.results.push(
      { ...data.results[0], id: "QGBeJzn", role: null },
      { ...data.results[0], id: "noText", text: null },
    );
    stubKeyed(JSON.stringify(data));
    const jobs = await findworkSource({ token: "fw-token" }).search(ctx(["python"]));
    const ids = jobs.map((j) => j.id);
    expect(ids).not.toContain("findwork:QGBeJzn");
    expect(jobs.find((j) => j.id === "findwork:noText")?.description).toBe("");
    for (const j of jobs) valid(j);
  });

  it("says the key was rejected, without the key or URL in the message", async () => {
    for (const [source, label] of [
      [adzunaSource({ appId: "id1", appKey: "key-secret-1", country: "gb" }), "Adzuna"],
      [joobleSource({ apiKey: "jk-secret", location: "" }), "Jooble"],
      [findworkSource({ token: "fw-secret" }), "Findwork"],
    ] as const) {
      stubKeyed("denied", 401);
      const err = await source.search(ctx(["react"])).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        `${label} rejected the key (HTTP 401). Check it in Settings → Job sites.`,
      );
      stubKeyed("down", 503);
      const down = (await source.search(ctx(["react"])).catch((e: Error) => e)) as Error;
      expect(down.message).toBe(`${label} answered HTTP 503.`);
      expect(down.message).not.toMatch(/secret|http/);
    }
  });
});

const names = (list: Array<{ name: string }>) => list.map((s) => s.name);

const opts = (patch: unknown = {}) => ({
  dataDir: "",
  headless: true,
  settings: applySourcePatch(SourceSettings.parse({}), patch),
});

describe("source registry", () => {
  it("leaves out sources that are not set up", () => {
    const picked = names(selectSources(undefined, opts(), false));
    expect(picked).toEqual(
      expect.arrayContaining(["ycombinator", "hackernews", "wellfound", "remotive"]),
    );
    for (const n of ["greenhouse", "lever", "ashby", "adzuna", "jooble", "findwork"])
      expect(picked).not.toContain(n);
    const ready = names(
      selectSources(
        undefined,
        opts({
          lever: ["palantir"],
          findwork: { token: "t" },
          adzuna: { appId: "a", appKey: "k" },
        }),
        false,
      ),
    );
    expect(ready).toEqual(expect.arrayContaining(["lever", "findwork", "adzuna"]));
    expect(ready).not.toContain("jooble");
  });

  it("refuses a named source that is not set up, saying what is missing", () => {
    expect(() => selectSources(["jooble"], opts(), false)).toThrow(
      "jooble is not set up: add an API key in Settings → Job sites",
    );
    expect(() => selectSources(["ashby"], opts(), false)).toThrow(
      "ashby is not set up: add companies in Settings → Job sites",
    );
    expect(names(selectSources(["hackernews"], opts(), false))).toEqual(["hackernews"]);
  });

  it("describes each source's setup for the dashboard", () => {
    const cat = sourceCatalog(SourceSettings.parse({}));
    const by = Object.fromEntries(cat.map((s) => [s.name, s.setup]));
    expect(by).toMatchObject({
      ycombinator: "ready",
      greenhouse: "needs_companies",
      adzuna: "needs_key",
      indeed: "ready",
    });
    expect(cat.find((s) => s.name === "indeed")?.needsBrowser).toBe(true);
  });
});

const good = (id: string): Job => ({
  id,
  source: "x",
  title: "Engineer",
  company: "Acme",
  url: "https://example.com",
  location: "Remote",
  workMode: "remote",
  employmentType: "full_time",
  salaryText: "",
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
  applicants: null,
  postedAt: null,
  description: "",
  tags: [],
});

describe("keepValidJobs", () => {
  it("drops jobs missing required fields and warns with the source, id and fields", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const kept = keepValidJobs("findwork", [
      good("x:1"),
      { ...good("x:2"), title: null },
      { ...good("x:3"), company: undefined, url: 5 },
      good("x:4"),
    ]);
    expect(kept.map((j) => j.id)).toEqual(["x:1", "x:4"]);
    const msg = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(msg).toContain("findwork: skipped 2 jobs with missing or malformed fields");
    expect(msg).toContain("x:2 (title)");
    expect(msg).toContain("x:3 (company, url)");
    warn.mockRestore();
  });

  it("keeps everything and stays quiet when all jobs are valid", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(keepValidJobs("x", [good("x:1")])).toHaveLength(1);
    expect(keepValidJobs("x", [])).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
