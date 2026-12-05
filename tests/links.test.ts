import { describe, expect, it } from "vitest";
import { COMPANY_URL, RELEASES_URL, REPO_URL, WEBSITE_URL } from "../electron/links.ts";

describe("links", () => {
  it("point at the website, the company, and the renamed repository", () => {
    expect(WEBSITE_URL).toBe("https://jobcrane.cranedev.io");
    expect(COMPANY_URL).toBe("https://cranedev.io");
    expect(REPO_URL).toBe("https://github.com/abdullahjavaid86/job-crane");
    expect(RELEASES_URL).toBe(`${REPO_URL}/releases`);
  });
});
