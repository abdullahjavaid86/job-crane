import type { Job } from "../types.ts";
import {
  htmlToText,
  isoDate,
  noSalary,
  normalizeEmployment,
  normalizeWorkMode,
  salaryFields,
  truncate,
} from "./common.ts";
import type { SourceSettings } from "./settings.ts";
import type { JobSource, SearchContext } from "./types.ts";

const USER_AGENT = "jobcrane (personal job search)";

/**
 * Calls a keyed API. Errors never include the URL or the request: Adzuna and Jooble carry the key
 * in the URL, and run logs are kept.
 */
async function keyedJson<T>(label: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403)
    throw new Error(
      `${label} rejected the key (HTTP ${res.status}). Check it in Settings → Job sites.`,
    );
  if (!res.ok) throw new Error(`${label} answered HTTP ${res.status}.`);
  // Jooble's ids are 64-bit integers; JSON numbers would round them into each other.
  const text = (await res.text()).replace(/"id"\s*:\s*(-?\d{16,})/g, '"id":"$1"');
  return JSON.parse(text) as T;
}

/** Searches once per term, merging results by id, up to the limit. */
async function perKeyword(
  ctx: SearchContext,
  fetchTerm: (term: string) => Promise<Job[]>,
): Promise<Job[]> {
  const out = new Map<string, Job>();
  for (const term of ctx.keywords.length ? ctx.keywords : [""]) {
    for (const j of await fetchTerm(term)) out.set(j.id, j);
    if (out.size >= ctx.limit) break;
  }
  return [...out.values()].slice(0, ctx.limit);
}

// ---------- Adzuna ----------

const ADZUNA_CURRENCY: Record<SourceSettings["adzuna"]["country"], string> = {
  gb: "GBP",
  us: "USD",
  at: "EUR",
  au: "AUD",
  be: "EUR",
  br: "BRL",
  ca: "CAD",
  ch: "CHF",
  de: "EUR",
  es: "EUR",
  fr: "EUR",
  in: "INR",
  it: "EUR",
  mx: "MXN",
  nl: "EUR",
  nz: "NZD",
  pl: "PLN",
  sg: "SGD",
  za: "ZAR",
};

export interface AdzunaJob {
  id: string;
  title: string;
  description: string;
  redirect_url: string;
  created: string;
  company?: { display_name?: string };
  location?: { display_name?: string };
  salary_min?: number;
  salary_max?: number;
  salary_is_predicted?: string;
  contract_type?: string;
  contract_time?: string;
  category?: { label?: string };
}

export function mapAdzuna(j: AdzunaJob, country: SourceSettings["adzuna"]["country"]): Job {
  // Adzuna wraps matched words in <strong>.
  const title = htmlToText(j.title);
  const description = htmlToText(j.description);
  const pay =
    j.salary_min || j.salary_max
      ? `${ADZUNA_CURRENCY[country]} ${j.salary_min ?? j.salary_max}–${j.salary_max ?? j.salary_min} per year${j.salary_is_predicted === "1" ? " (Adzuna's estimate)" : ""}`
      : "";
  const location = j.location?.display_name ?? "";
  return {
    id: `adzuna:${j.id}`,
    source: "adzuna",
    title,
    company: j.company?.display_name ?? "",
    url: j.redirect_url,
    applyUrl: j.redirect_url,
    location,
    workMode: normalizeWorkMode(`${title} ${description}`),
    employmentType: normalizeEmployment(`${j.contract_type ?? ""} ${j.contract_time ?? ""}`),
    ...(pay ? salaryFields(pay) : noSalary()),
    applicants: null,
    postedAt: isoDate(j.created),
    description: truncate(description),
    tags: j.category?.label ? [j.category.label] : [],
  };
}

export const adzunaSource = (s: SourceSettings["adzuna"]): JobSource => ({
  name: "adzuna",
  needsBrowser: false,
  search: (ctx) =>
    perKeyword(ctx, async (term) => {
      const q = new URLSearchParams({
        app_id: s.appId,
        app_key: s.appKey,
        what: term,
        results_per_page: "50",
        "content-type": "application/json",
      });
      const data = await keyedJson<{ results: AdzunaJob[] }>(
        "Adzuna",
        `https://api.adzuna.com/v1/api/jobs/${s.country}/search/1?${q}`,
      );
      return data.results.map((j) => mapAdzuna(j, s.country));
    }),
});

// ---------- Jooble ----------

export interface JoobleJob {
  id: number | string;
  title: string;
  location: string;
  snippet: string;
  salary: string;
  type: string;
  link: string;
  company: string;
  updated: string;
}

export function mapJooble(j: JoobleJob): Job {
  const description = htmlToText(j.snippet);
  return {
    id: `jooble:${j.id}`,
    source: "jooble",
    title: j.title,
    company: j.company,
    url: j.link,
    applyUrl: j.link,
    location: j.location,
    workMode: normalizeWorkMode(`${j.location} ${j.title} ${description}`),
    employmentType: normalizeEmployment(j.type),
    ...(j.salary ? salaryFields(j.salary) : noSalary()),
    applicants: null,
    postedAt: isoDate(j.updated),
    description: truncate(description),
    tags: [],
  };
}

export const joobleSource = (s: SourceSettings["jooble"]): JobSource => ({
  name: "jooble",
  needsBrowser: false,
  search: (ctx) =>
    perKeyword(ctx, async (term) => {
      const data = await keyedJson<{ jobs: JoobleJob[] }>(
        "Jooble",
        `https://jooble.org/api/${encodeURIComponent(s.apiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ keywords: term, location: s.location }),
        },
      );
      return data.jobs.map(mapJooble);
    }),
});

// ---------- Findwork ----------

export interface FindworkJob {
  id: number | string;
  /** Null on some postings (the title then turns up in `location`); those are skipped. */
  role: string | null;
  company_name: string;
  employment_type: string | null;
  location: string;
  remote: boolean;
  url: string;
  text: string | null;
  date_posted: string;
  keywords: string[] | null;
}

export function mapFindwork(j: FindworkJob & { role: string }): Job {
  return {
    id: `findwork:${j.id}`,
    source: "findwork",
    title: j.role,
    company: j.company_name,
    url: j.url,
    applyUrl: j.url,
    location: j.location || (j.remote ? "Remote" : ""),
    workMode: j.remote ? "remote" : normalizeWorkMode(j.location),
    employmentType: normalizeEmployment(j.employment_type),
    ...noSalary(),
    applicants: null,
    postedAt: isoDate(j.date_posted),
    description: truncate(htmlToText(j.text ?? "")),
    tags: j.keywords ?? [],
  };
}

export const findworkSource = (s: SourceSettings["findwork"]): JobSource => ({
  name: "findwork",
  needsBrowser: false,
  search: (ctx) =>
    perKeyword(ctx, async (term) => {
      const data = await keyedJson<{ results: FindworkJob[] }>(
        "Findwork",
        `https://findwork.dev/api/jobs/?search=${encodeURIComponent(term)}&remote=true&sort_by=date`,
        { headers: { authorization: `Token ${s.token}` } },
      );
      return data.results
        .filter((j): j is FindworkJob & { role: string } => Boolean(j.role))
        .map(mapFindwork);
    }),
});
