import type { Job } from "../types.ts";
import { log } from "../log.ts";
import {
  fetchText,
  htmlToText,
  isoDate,
  noSalary,
  normalizeEmployment,
  normalizeWorkMode,
  salaryFields,
  truncate,
} from "./common.ts";
import { rolesFor } from "./roles.ts";
import type { JobSource, SearchContext } from "./types.ts";

export interface WellfoundListing {
  id: string;
  slug: string;
  title: string;
  jobType: string;
  remote: boolean;
  locationNames: string[];
  compensation: string | null;
  liveStartAt: number | null;
}

export interface WellfoundStartup {
  name: string;
  slug: string;
  highConcept: string | null;
}

export interface WellfoundDetail {
  description: string;
  remote: boolean;
  /** Countries applicants must be in, from the posting; empty when open to anywhere. */
  countries: string[];
  postedAt: string | null;
}

const BASE = "https://wellfound.com";

interface ApolloRef {
  __ref: string;
}

/** Role pages embed an Apollo cache: listings hang off their startup's `highlightedJobListings`. */
export function parseWellfoundRole(
  html: string,
): Array<{ listing: WellfoundListing; startup: WellfoundStartup }> {
  const raw = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!raw) throw new Error("wellfound: no job data on the page (blocked or layout changed?)");
  const state = (
    JSON.parse(raw) as { props: { pageProps: { apolloState: { data: Record<string, unknown> } } } }
  ).props.pageProps.apolloState.data;
  const rows: Array<{ listing: WellfoundListing; startup: WellfoundStartup }> = [];
  for (const [key, value] of Object.entries(state)) {
    if (!key.startsWith("StartupResult:")) continue;
    const startup = value as WellfoundStartup & { highlightedJobListings?: ApolloRef[] };
    for (const ref of startup.highlightedJobListings ?? []) {
      // oxlint-disable-next-line no-underscore-dangle -- Apollo's cache names its links `__ref`
      const listing = state[ref.__ref] as WellfoundListing | undefined;
      if (listing) rows.push({ listing, startup });
    }
  }
  return rows;
}

interface LdPosting {
  description?: string;
  datePosted?: string;
  jobLocationType?: string;
  /** schema.org allows one value or a list here, and Wellfound sends both. */
  applicantLocationRequirements?: { name?: string } | Array<{ name?: string }>;
}

/** Job pages carry a schema.org JobPosting with the full description. */
export function parseWellfoundJob(html: string): WellfoundDetail {
  const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!raw) throw new Error("wellfound: no job posting on the page");
  const ld = JSON.parse(raw) as LdPosting;
  return {
    description: htmlToText(ld.description ?? ""),
    remote: ld.jobLocationType === "TELECOMMUTE",
    countries: [ld.applicantLocationRequirements ?? []]
      .flat()
      .flatMap((r) => (r.name ? [r.name] : [])),
    postedAt: isoDate(ld.datePosted),
  };
}

export function mapWellfound(
  l: WellfoundListing,
  s: WellfoundStartup,
  detail: WellfoundDetail | null,
): Job {
  const remote = detail?.remote ?? l.remote;
  const where = l.locationNames.join(", ");
  const location = remote
    ? detail?.countries.length
      ? `Remote (${detail.countries.join(", ")})`
      : "Remote"
    : where;
  // "$80k – $120k • No equity": the pay is the part before the bullet.
  const pay = (l.compensation ?? "").split("•")[0]!.trim();
  const url = `${BASE}/jobs/${l.id}-${l.slug}`;
  return {
    id: `wellfound:${l.id}`,
    source: "wellfound",
    title: l.title,
    company: s.name,
    url,
    applyUrl: url,
    location,
    workMode: remote ? "remote" : normalizeWorkMode(where, "onsite"),
    employmentType: normalizeEmployment(l.jobType),
    ...(pay ? salaryFields(pay) : noSalary()),
    applicants: null,
    postedAt: detail?.postedAt ?? isoDate(l.liveStartAt),
    description: truncate(detail?.description || s.highConcept || ""),
    tags: [],
  };
}

export const wellfound: JobSource = {
  name: "wellfound",
  needsBrowser: false,
  async search(ctx: SearchContext): Promise<Job[]> {
    const rows = new Map<string, { listing: WellfoundListing; startup: WellfoundStartup }>();
    for (const role of rolesFor(ctx.keywords, "wellfound")) {
      try {
        for (const r of parseWellfoundRole(await fetchText(`${BASE}/role/r/${role}`)))
          rows.set(r.listing.id, r);
      } catch (err) {
        // Wellfound answers bot checks with 403 now and then; keep what we have.
        log.warn(`wellfound: ${role}: ${(err as Error).message}`);
      }
      if (rows.size >= ctx.limit) break;
    }
    const jobs: Job[] = [];
    for (const { listing, startup } of [...rows.values()].slice(0, ctx.limit)) {
      let detail: WellfoundDetail | null = null;
      try {
        detail = parseWellfoundJob(await fetchText(`${BASE}/jobs/${listing.id}-${listing.slug}`));
      } catch (err) {
        log.warn(`wellfound: ${listing.title}: ${(err as Error).message}`);
      }
      jobs.push(mapWellfound(listing, startup, detail));
    }
    return jobs;
  },
};
