// The Photo_Token (nyc-map task 27): the Here_Route signs a tapped lot outside Manhattan; the Photo_Route checks it.
import { describe, expect, it } from "vitest";
import { photoToken, photoTokenSecret, verifyPhotoToken } from "@/lib/photos/token";

describe("the Photo_Token", () => {
  it("is 16 hex digits, the same for a lot and a key, different for another lot or key", () => {
    const t = photoToken("3012020041", "k1");
    expect(t).toMatch(/^[0-9a-f]{16}$/);
    expect(photoToken("3012020041", "k1")).toBe(t);
    expect(photoToken("3012020042", "k1")).not.toBe(t);
    expect(photoToken("3012020041", "k2")).not.toBe(t);
  });

  it("verifies only the lot's own token under the same key", () => {
    const t = photoToken("3012020041", "k1");
    expect(verifyPhotoToken("3012020041", t, "k1")).toBe(true);
    expect(verifyPhotoToken("3012020042", t, "k1")).toBe(false);
    expect(verifyPhotoToken("3012020041", t, "k2")).toBe(false);
    expect(verifyPhotoToken("3012020041", null, "k1")).toBe(false);
    expect(verifyPhotoToken("3012020041", t, null)).toBe(false);
    expect(verifyPhotoToken("3012020041", t.toUpperCase(), "k1")).toBe(false);
  });

  it("keys on PHOTO_TOKEN_SECRET, else REMOVAL_HASH_SECRET, else a test key in Fixture_Mode only", () => {
    expect(photoTokenSecret({ PHOTO_TOKEN_SECRET: " a ", REMOVAL_HASH_SECRET: "b" })).toBe("a");
    expect(photoTokenSecret({ REMOVAL_HASH_SECRET: "b" })).toBe("b");
    expect(photoTokenSecret({ READER_FIXTURES: "1" })).toMatch(/fixture/);
    expect(photoTokenSecret({})).toBeNull();
    expect(photoTokenSecret({ READER_FIXTURES: "1", VERCEL_ENV: "production" })).toBeNull();
  });
});
