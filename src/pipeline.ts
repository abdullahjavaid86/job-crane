import fs from "node:fs";
import path from "node:path";
import { closeBrowser } from "./browser.ts";
import type { Config } from "./config.ts";
import { prefilter } from "./filter/prefilter.ts";
import { createLLM } from "./llm/index.ts";
import type { LLM } from "./llm/types.ts";
import { log } from "./log.ts";
import { appHome } from "./paths.ts";
import { ask, canAsk } from "./prompt.ts";
import { ensureTailoredCv } from "./cv/tailor.ts";
import { applyToJob } from "./apply/applier.ts";
import { matchJobs } from "./match/matcher.ts";
import { extractProfile, findCv, inputsHash, readInstructions } from "./profile/extract.ts";
import { keepValidJobs } from "./sources/common.ts";
import { selectSources } from "./sources/index.ts";
import { ControlStore } from "./store/control.ts";
import { StateStore } from "./store/state.ts";
import { Criteria, DEFAULT_CRITERIA, Profile, type Job } from "./types.ts";
import type { JobSource, SearchContext } from "./sources/types.ts";

export interface Runtime {
  config: Config;
  store: StateStore;
  llm: LLM;
}

export function createRuntime(config: Config): Runtime {
  return {
    config,
    store: new StateStore(config.dataDir),
    llm: createLLM(config),
  };
}

function profilePaths(dataDir: string) {
  return {
    profile: path.join(dataDir, "profile.json"),
    criteria: path.join(dataDir, "criteria.json"),
  };
}

/** Criteria as last extracted (data/criteria.json, editable by hand), or the defaults. */
export function loadCriteria(dataDir: string): Criteria {
  const file = profilePaths(dataDir).criteria;
  return fs.existsSync(file)
    ? Criteria.parse(JSON.parse(fs.readFileSync(file, "utf8")))
    : DEFAULT_CRITERIA;
}

export function loadProfile(dataDir: string): { profile: Profile; criteria: Criteria } | null {
  const p = profilePaths(dataDir);
  if (!fs.existsSync(p.profile) || !fs.existsSync(p.criteria)) return null;
  return {
    profile: Profile.parse(JSON.parse(fs.readFileSync(p.profile, "utf8"))),
    criteria: Criteria.parse(JSON.parse(fs.readFileSync(p.criteria, "utf8"))),
  };
}

export async function ensureProfile(
  rt: Runtime,
  force = false,
): Promise<{ profile: Profile; criteria: Criteria; cvPath: string }> {
  const cvPath = findCv(appHome());
  if (!cvPath) throw new Error("No CV found. Put your CV at ./cv.pdf or ./resume.pdf");
  const cvBytes = fs.readFileSync(cvPath);
  const instructions = readInstructions(rt.config.instructionsPath);
  const hash = inputsHash(cvBytes, instructions);
  const cached = loadProfile(rt.config.dataDir);
  if (!force && cached && rt.store.getProfileHash() === hash) {
    log.info(`profile: using cached profile for ${cached.profile.fullName} (data/profile.json)`);
    return { ...cached, cvPath };
  }
  log.info(
    `profile: analysing ${path.basename(cvPath)}${instructions ? " + instructions.txt" : ""} with ${rt.config.provider}/${rt.config.model}…`,
  );
  const { profile, criteria } = await extractProfile(rt.llm, {
    cvBytes,
    cvFilename: cvPath,
    instructions,
    model: rt.config.model,
  });
  const p = profilePaths(rt.config.dataDir);
  fs.writeFileSync(p.profile, JSON.stringify(profile, null, 2));
  fs.writeFileSync(p.criteria, JSON.stringify(criteria, null, 2));
  rt.store.setProfileHash(hash);
  log.info(
    `profile: ${profile.fullName} — ${profile.headline}; keywords: ${profile.searchKeywords.join(", ")}`,
  );
  log.info(`criteria: ${JSON.stringify({ ...criteria, extraInstructions: undefined })}`);
  return { profile, criteria, cvPath };
}

/** Each term is one request per job board, so the list is capped. */
export const MAX_SEARCH_KEYWORDS = 15;

export interface SearchOptions {
  sources?: string[];
  includeBrowser: boolean;
  limitPerSource: number;
}

const jobSearch = async (s: JobSource, opts: SearchContext) => {
  try {
    const jobs = keepValidJobs(
      s.name,
      await s.search({
        criteria: opts.criteria,
        keywords: opts.keywords,
        limit: opts.limit,
      }),
    );
    log.info(`  ${s.name}: ${jobs.length} jobs`);
    return jobs;
  } catch (err) {
    log.warn(`  ${s.name} failed: ${(err as Error).message}`);
    return [];
  }
};

export async function search(
  rt: Runtime,
  profile: Profile,
  criteria: Criteria,
  opts: SearchOptions,
): Promise<Job[]> {
  const keywords = (criteria.keywords.length ? criteria.keywords : profile.searchKeywords).slice(
    0,
    MAX_SEARCH_KEYWORDS,
  );
  const control = new ControlStore(rt.config.dataDir);
  const settings = control.getSourceSettings();
  control.close();
  const sources = selectSources(
    opts.sources,
    { dataDir: rt.config.dataDir, headless: rt.config.headless, settings },
    opts.includeBrowser,
  );
  log.info(`search: ${sources.map((s) => s.name).join(", ")} for [${keywords.join(", ")}]`);
  const found: Job[] = [];
  const httpRuns = sources
    .filter((s) => !s.needsBrowser)
    .map(async (s) => {
      const jobs = await jobSearch(s, {
        criteria,
        keywords,
        limit: opts.limitPerSource,
      });
      found.push(...jobs);
    });
  await Promise.all(httpRuns);
  for (const s of sources.filter((x) => x.needsBrowser)) {
    const jobs = await jobSearch(s, {
      criteria,
      keywords,
      limit: opts.limitPerSource,
    });
    found.push(...jobs);
  }
  const { added } = rt.store.upsertJobs(found);
  log.info(`search: ${found.length} jobs fetched, ${added} new`);
  return found;
}

export async function match(
  rt: Runtime,
  profile: Profile,
  criteria: Criteria,
  maxJobs?: number,
): Promise<number> {
  const candidates = rt.store.unscoredJobs();
  const { keep, rejected } = prefilter(candidates, criteria);
  for (const r of rejected) rt.store.reject(r.job.id, r.reason);
  const toMatch = keep
    .toSorted((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
    .slice(0, maxJobs ?? criteria.maxJobsToMatch);
  log.info(
    `match: ${candidates.length} unscored → ${rejected.length} prefiltered out → scoring ${toMatch.length} with ${rt.config.model}`,
  );
  let applyCount = 0;
  await matchJobs(rt.llm, profile, criteria, toMatch, { model: rt.config.model }, (m) => {
    rt.store.setMatch(m);
    const j = rt.store.getJob(m.jobId)!;
    if (m.recommendation === "apply") applyCount++;
    log.info(
      `  ${String(m.score).padStart(3)} ${m.recommendation.padEnd(5)} ${j.title} @ ${j.company} [${j.source}] ${m.eligible ? "" : "(ineligible: " + m.eligibilityReason + ")"}`,
    );
  });
  log.info(`match: ${applyCount} recommended to apply`);
  return applyCount;
}

export interface ApplyRunOptions {
  auto: boolean;
  tailorCv: boolean;
  max?: number;
}

export async function apply(
  rt: Runtime,
  profile: Profile,
  criteria: Criteria,
  cvPath: string,
  opts: ApplyRunOptions,
): Promise<void> {
  const pending = rt.store
    .pendingApplications(criteria.minMatchScore)
    .slice(0, opts.max ?? criteria.maxApplicationsPerRun);
  if (pending.length === 0) {
    log.info("apply: nothing pending");
    return;
  }
  const interactive = !opts.auto && !rt.config.headless && canAsk();
  log.info(
    `apply: ${pending.length} job(s), mode=${opts.auto ? "AUTO SUBMIT" : interactive ? "review (asks before each submit)" : "review (stops before submit)"}`,
  );
  let leftOpen = 0;
  for (const job of pending) {
    log.info(`apply: ${job.title} @ ${job.company} — ${job.applyUrl ?? job.url}`);
    const verdict = rt.store.getMatch(job.id);
    const rec = await applyToJob(rt.llm, profile, criteria, job, {
      model: rt.config.model,
      dataDir: rt.config.dataDir,
      headless: rt.config.headless,
      cvPath,
      tailorCv: opts.tailorCv,
      ...(verdict ? { match: verdict } : {}),
      auto: opts.auto,
      interactive,
    });
    rt.store.recordApplication(rec);
    if (
      job.source !== "toptal" &&
      (rec.status === "needs_manual" || rec.status === "login_required")
    )
      leftOpen++;
    log.info(`  → ${rec.status}: ${rec.notes}`);
  }
  if (interactive && leftOpen > 0)
    await ask(`apply: ${leftOpen} tab(s) left open for you. Press Enter to close the browser. `);
  await closeBrowser();
}

export interface CvRunOptions {
  /** Specific job ids; when empty, the top queued jobs. */
  jobIds: string[];
  max?: number;
  regenerate: boolean;
}

/** Write tailored CVs ahead of applying, e.g. for jobs you will apply to by hand. */
export async function tailorCvs(
  rt: Runtime,
  criteria: Criteria,
  cvPath: string,
  opts: CvRunOptions,
): Promise<void> {
  const jobs = opts.jobIds.length
    ? opts.jobIds.map((id) => {
        const job = rt.store.getJob(id);
        if (!job) throw new Error(`Unknown job id ${id}`);
        return job;
      })
    : rt.store.pendingApplications(criteria.minMatchScore).slice(0, opts.max ?? 5);
  if (jobs.length === 0) {
    log.info("cv: no queued jobs to tailor for");
    return;
  }
  log.info(`cv: tailoring ${jobs.length} CV(s) with ${rt.config.model}`);
  for (const job of jobs) {
    try {
      const verdict = rt.store.getMatch(job.id);
      const { pdfPath } = await ensureTailoredCv({
        llm: rt.llm,
        model: rt.config.model,
        cvPath,
        dataDir: rt.config.dataDir,
        job,
        ...(verdict ? { match: verdict } : {}),
        regenerate: opts.regenerate,
      });
      log.info(`  ${job.title} @ ${job.company} → ${pdfPath}`);
    } catch (err) {
      log.warn(`  ${job.title} @ ${job.company}: ${(err as Error).message.split("\n")[0]}`);
    }
  }
}
