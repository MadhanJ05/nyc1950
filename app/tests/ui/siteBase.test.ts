import { describe, expect, it } from "vitest";
import { siteBase } from "../../src/lib/ui/siteBase";

describe("siteBase (metadataBase)", () => {
  it("prefers NEXT_PUBLIC_SITE_URL, then the production host, then localhost", () => {
    expect(siteBase({ NEXT_PUBLIC_SITE_URL: "https://occupants.example", VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" }).href).toBe("https://occupants.example/");
    expect(siteBase({ VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" }).href).toBe("https://x.vercel.app/");
    expect(siteBase({ NEXT_PUBLIC_SITE_URL: " ", VERCEL_PROJECT_PRODUCTION_URL: "" }).href).toBe("http://localhost:3000/");
    expect(siteBase({}).href).toBe("http://localhost:3000/");
  });
});
