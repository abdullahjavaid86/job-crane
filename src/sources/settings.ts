import { z } from "zod";

/** Countries Adzuna's API serves. */
const ADZUNA_COUNTRIES = [
  "gb",
  "us",
  "at",
  "au",
  "be",
  "br",
  "ca",
  "ch",
  "de",
  "es",
  "fr",
  "in",
  "it",
  "mx",
  "nl",
  "nz",
  "pl",
  "sg",
  "za",
] as const;

/** A company's id in a board URL, e.g. `gitlab` in boards.greenhouse.io/gitlab. */
const Slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "use the company name from the board URL (a-z, 0-9, -)");
const Slugs = z.array(Slug).max(50, "at most 50 companies per board");
const Text = z.string().trim().max(200);

/** Keys and company lists for the sources that need them. Stored in ControlStore under `sources`. */
export const SourceSettings = z.object({
  adzuna: z
    .object({
      appId: Text.default(""),
      appKey: Text.default(""),
      country: z.enum(ADZUNA_COUNTRIES).default("gb"),
    })
    .prefault({}),
  jooble: z.object({ apiKey: Text.default(""), location: Text.default("") }).prefault({}),
  findwork: z.object({ token: Text.default("") }).prefault({}),
  greenhouse: Slugs.default([]),
  lever: Slugs.default([]),
  ashby: Slugs.default([]),
});
export type SourceSettings = z.infer<typeof SourceSettings>;

/** A secret in a patch: a new value, `null` to remove it, or absent to keep it. */
export const SecretPatch = z
  .string()
  .trim()
  .min(1, "enter the key, or remove it")
  .max(200)
  .nullable()
  .optional();

const SourcePatch = z
  .object({
    adzuna: z
      .object({
        appId: Text.optional(),
        appKey: SecretPatch,
        country: z.enum(ADZUNA_COUNTRIES).optional(),
      })
      .strict()
      .optional(),
    jooble: z.object({ apiKey: SecretPatch, location: Text.optional() }).strict().optional(),
    findwork: z.object({ token: SecretPatch }).strict().optional(),
    greenhouse: Slugs.optional(),
    lever: Slugs.optional(),
    ashby: Slugs.optional(),
  })
  .strict();

export const mergeSecret = (patch: string | null | undefined, current: string) =>
  patch === undefined ? current : (patch ?? "");

/** Merges a dashboard patch into the saved settings. Throws a ZodError on bad input. */
export function applySourcePatch(current: SourceSettings, raw: unknown): SourceSettings {
  const p = SourcePatch.parse(raw);
  return SourceSettings.parse({
    adzuna: {
      appId: p.adzuna?.appId ?? current.adzuna.appId,
      appKey: mergeSecret(p.adzuna?.appKey, current.adzuna.appKey),
      country: p.adzuna?.country ?? current.adzuna.country,
    },
    jooble: {
      apiKey: mergeSecret(p.jooble?.apiKey, current.jooble.apiKey),
      location: p.jooble?.location ?? current.jooble.location,
    },
    findwork: { token: mergeSecret(p.findwork?.token, current.findwork.token) },
    greenhouse: p.greenhouse ?? current.greenhouse,
    lever: p.lever ?? current.lever,
    ashby: p.ashby ?? current.ashby,
  });
}

interface MaskedSecret {
  set: boolean;
  /** The last 4 characters, only for secrets long enough that this gives little away. */
  last4: string;
}

export const maskSecret = (s: string): MaskedSecret => ({
  set: s !== "",
  last4: s.length >= 12 ? s.slice(-4) : "",
});

/** What the page sees: everything but the secret values. */
export function maskSourceSettings(s: SourceSettings) {
  return {
    adzuna: {
      appId: s.adzuna.appId,
      appKey: maskSecret(s.adzuna.appKey),
      country: s.adzuna.country,
    },
    jooble: { apiKey: maskSecret(s.jooble.apiKey), location: s.jooble.location },
    findwork: { token: maskSecret(s.findwork.token) },
    greenhouse: s.greenhouse,
    lever: s.lever,
    ashby: s.ashby,
  };
}

/** Sites the bot signs in to in its own browser (sign in once, session kept). */
export const LoginSite = z.enum(["yc", "wellfound", "linkedin", "indeed"]);
export type LoginSite = z.infer<typeof LoginSite>;

const LoginStatus = z.object({ signedIn: z.boolean(), checkedAt: z.string() });
export type LoginStatus = z.infer<typeof LoginStatus>;

export const Logins = z.partialRecord(LoginSite, LoginStatus);
export type Logins = z.infer<typeof Logins>;
