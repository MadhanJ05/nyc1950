import { describe, expect, it } from "vitest";
import { parseCachedReadingValue, parseReading, postProcess, selectPersons } from "../../src/lib/reader/read";
import type { HouseholdReading, PersonRecord } from "../../src/lib/reader/types";

const FIELDS = [
  "line",
  "surname",
  "given_name",
  "surname_from_ditto",
  "relationship",
  "sex",
  "age_as_written",
  "birthplace",
  "occupation",
  "industry",
  "legibility",
];

function person(over: Partial<PersonRecord> = {}): PersonRecord {
  return {
    line: 1,
    surname: "Kowalski",
    given_name: "Anna",
    surname_from_ditto: false,
    relationship: "head",
    sex: "F",
    age_as_written: "34",
    birthplace: "Poland",
    occupation: "",
    industry: "",
    legibility: "clear",
    ...over,
  };
}

const reading = (...persons: PersonRecord[]): HouseholdReading => ({ v: 1, persons });

describe("parseReading", () => {
  it("accepts a valid reply and keeps values unchanged", () => {
    const p = person({ surname: "Ameila", given_name: "Jos." });
    const out = parseReading(JSON.stringify({ persons: [p] }));
    expect(out).toEqual({ v: 1, persons: [p] });
  });

  it("rejects legibility `unknown`", () => {
    const text = JSON.stringify({ persons: [{ ...person(), legibility: "unknown" }] });
    expect(parseReading(text)).toBeNull();
  });

  it("drops an extra field, including anything not in the 11 fields", () => {
    const text = JSON.stringify({
      persons: [{ ...person(), extra_field: "x", marital_status: "M" }],
      note: "ignored",
    });
    const out = parseReading(text);
    expect(out).not.toBeNull();
    expect(Object.keys(out!.persons[0]).sort()).toEqual([...FIELDS].sort());
  });

  it("accepts a reading with no persons", () => {
    expect(parseReading('{"persons":[]}')).toEqual({ v: 1, persons: [] });
  });

  it("drops lines outside 1..30, keeps the first entry per line, sorts by line", () => {
    // Amendment A: a non-integer line (2.5) used to be dropped. It is now a structural
    // failure that rejects the whole reading, so it moved to its own test below.
    const text = JSON.stringify({
      persons: [
        person({ line: 5, given_name: "First" }),
        person({ line: 0 }),
        person({ line: 31 }),
        person({ line: 5, given_name: "Second" }),
        person({ line: 3 }),
      ],
    });
    const out = parseReading(text)!;
    expect(out.persons.map((p) => p.line)).toEqual([3, 5]);
    expect(out.persons[1].given_name).toBe("First");
  });

  it("returns null for bad JSON, wrong shapes and max_tokens", () => {
    // Amendment A: a missing field is no longer a structural failure (see the field-failure tests).
    expect(parseReading("not json")).toBeNull();
    expect(parseReading(null)).toBeNull();
    expect(parseReading("[]")).toBeNull();
    expect(parseReading('{"people":[]}')).toBeNull();
    expect(parseReading('{"persons":{}}')).toBeNull();
    expect(parseReading('{"persons":[]}', "max_tokens")).toBeNull();
  });

  it("round-trips through JSON", () => {
    const r = parseReading(JSON.stringify({ persons: [person({ line: 2 }), person({ line: 1 })] }))!;
    expect(parseReading(JSON.stringify(r))).toEqual(r);
  });
});

describe("parseReading leniency (Amendment A, Req 7.9, 7.13, 7.14)", () => {
  const good1 = person({ line: 1, surname: "Murphy", given_name: "Pat", legibility: "clear" });
  const good3 = person({ line: 3, surname: "Walsh", given_name: "Ann", legibility: "unclear" });

  it("keeps a person with one bad field, makes that field uncertain, raises legibility, leaves good persons unchanged", () => {
    const bad = { ...person({ line: 2, surname: "Quigley", occupation: "painter" }), age_as_written: 41 };
    const out = parseReading(JSON.stringify({ persons: [good1, bad, good3] }))!;
    expect(out).not.toBeNull();
    expect(out.persons).toHaveLength(3);
    expect(out.persons[0]).toEqual(good1);
    expect(out.persons[2]).toEqual(good3);
    // The bad field is the uncertain "", never the converted "41"; everything else is as written.
    expect(out.persons[1]).toEqual(
      person({ line: 2, surname: "Quigley", occupation: "painter", age_as_written: "", legibility: "unclear" }),
    );
    expect(Object.keys(out.persons[1]).sort()).toEqual([...FIELDS].sort());
  });

  it("never lowers legibility: an `illegible` person with a bad field stays `illegible`", () => {
    const bad = { ...person({ line: 4, legibility: "illegible" }), birthplace: null };
    const out = parseReading(JSON.stringify({ persons: [bad] }))!;
    expect(out.persons[0].legibility).toBe("illegible");
    expect(out.persons[0].birthplace).toBe("");
  });

  it("treats a missing field, a non-boolean ditto flag and an invalid legibility as field failures", () => {
    const { sex: _sex, ...noSex } = person({ line: 1 });
    const badDitto = { ...person({ line: 2 }), surname_from_ditto: "yes" };
    const badLeg = { ...person({ line: 3 }), legibility: "fuzzy" };
    const badLegType = { ...person({ line: 4 }), legibility: 7 };
    const out = parseReading(JSON.stringify({ persons: [noSex, badDitto, badLeg, badLegType] }))!;
    expect(out.persons.map((p) => p.line)).toEqual([1, 2, 3, 4]);
    expect(out.persons[0].sex).toBe("");
    expect(out.persons[1].surname_from_ditto).toBe(false);
    expect(out.persons[2].legibility).toBe("unclear");
    expect(out.persons[3].legibility).toBe("unclear");
    for (const p of out.persons) expect(p.legibility).not.toBe("clear");
  });

  it("a bad ditto flag never fills a surname from another line", () => {
    const out = postProcess(
      parseReading(
        JSON.stringify({
          persons: [person({ line: 1, surname: "Murphy" }), { ...person({ line: 2, surname: "" }), surname_from_ditto: 1 }],
        }),
      )!,
    );
    expect(out.persons[1].surname).toBe("");
    expect(out.persons[1].legibility).toBe("illegible");
  });

  it("returns null for a structurally invalid response", () => {
    const structural = [
      "42",
      "null",
      '{"persons":null}',
      '{"persons":"x"}',
      JSON.stringify({ persons: [person(), "not an object"] }),
      JSON.stringify({ persons: [person(), null] }),
      JSON.stringify({ persons: [person(), [1, 2]] }),
      JSON.stringify({ persons: [{ ...person(), line: "3" }] }),
      JSON.stringify({ persons: [{ ...person(), line: 2.5 }] }),
      JSON.stringify({ persons: [(({ line: _l, ...rest }) => rest)(person())] }),
    ];
    for (const text of structural) expect(parseReading(text), text).toBeNull();
    expect(parseReading(JSON.stringify({ persons: [good1] }), "max_tokens")).toBeNull();
  });

  it("legibility `unknown` rejects the whole reading, even next to good persons and on a dropped line", () => {
    const unknown = { ...person({ line: 2 }), legibility: "unknown" };
    expect(parseReading(JSON.stringify({ persons: [good1, unknown, good3] }))).toBeNull();
    const outOfRange = { ...person({ line: 40 }), legibility: "unknown" };
    expect(parseReading(JSON.stringify({ persons: [good1, outOfRange] }))).toBeNull();
  });

  it("a ditto and legibility case behaves as before after the lenient parse", () => {
    const text = JSON.stringify({
      persons: [
        person({ line: 1, surname: "Murphy" }),
        person({ line: 2, surname: "", surname_from_ditto: true, given_name: "Mary" }),
        person({ line: 3, surname: "Walsh", given_name: "", legibility: "clear" }),
      ],
    });
    const out = postProcess(parseReading(text)!);
    expect(out.persons.map((p) => p.surname)).toEqual(["Murphy", "Murphy", "Walsh"]);
    expect(out.persons.map((p) => p.legibility)).toEqual(["clear", "clear", "illegible"]);
    expect(out.persons[2].given_name).toBe("");
  });
});

describe("parseCachedReadingValue (strict, Req 10.9)", () => {
  const stored = (r: HouseholdReading): unknown => JSON.parse(JSON.stringify({ kind: "reading", ...r }));

  it("accepts a canonical reading and returns it unchanged", () => {
    const r = reading(person({ line: 1 }), person({ line: 4 }));
    expect(parseCachedReadingValue(stored(r))).toEqual(r);
  });

  it("rejects what the lenient parser would repair, drop or reject", () => {
    const ok = reading(person({ line: 1 }), person({ line: 2 }));
    const wrongType = stored(ok) as { persons: Record<string, unknown>[] };
    wrongType.persons[0].age_as_written = 34;
    const extra = stored(ok) as { persons: Record<string, unknown>[] };
    extra.persons[0].note = "x";
    const outOfRange = stored(reading(person({ line: 1 }), person({ line: 31 })));
    const repeated = stored(reading(person({ line: 1 }), person({ line: 1 })));
    const unsorted = stored(reading(person({ line: 2 }), person({ line: 1 })));
    const unknown = stored(reading({ ...person({ line: 1 }), legibility: "unknown" as never }));
    for (const v of [wrongType, extra, outOfRange, repeated, unsorted, unknown, null, "x", { persons: 3 }]) {
      expect(parseCachedReadingValue(v)).toBeNull();
    }
  });
});

describe("postProcess", () => {
  it("a ditto with no earlier written surname gets an empty surname and `unclear`", () => {
    const out = postProcess(reading(person({ line: 1, surname: "Kowalski", surname_from_ditto: true })));
    expect(out.persons[0].surname).toBe("");
    expect(out.persons[0].surname_from_ditto).toBe(true);
    expect(out.persons[0].legibility).toBe("unclear");
  });

  it("a ditto takes the nearest earlier written surname", () => {
    const out = postProcess(
      reading(
        person({ line: 1, surname: "Murphy" }),
        person({ line: 2, surname: "Murphy", surname_from_ditto: true, given_name: "Mary" }),
        person({ line: 3, surname: "Walsh" }),
        person({ line: 4, surname: "", surname_from_ditto: true, given_name: "Pat" }),
      ),
    );
    expect(out.persons.map((p) => p.surname)).toEqual(["Murphy", "Murphy", "Walsh", "Walsh"]);
    expect(out.persons[3].legibility).toBe("clear");
  });

  it("an empty given name becomes `illegible` and is not filled", () => {
    const out = postProcess(reading(person({ given_name: "" })));
    expect(out.persons[0].given_name).toBe("");
    expect(out.persons[0].legibility).toBe("illegible");
  });

  it("an empty non-ditto surname becomes `illegible`", () => {
    expect(postProcess(reading(person({ surname: "" }))).persons[0].legibility).toBe("illegible");
  });

  it("legibility never decreases and other fields are unchanged", () => {
    const p = person({ legibility: "illegible", occupation: "clrk" });
    const out = postProcess(reading(p));
    expect(out.persons[0]).toEqual(p);
    const unclear = postProcess(reading(person({ legibility: "unclear" })));
    expect(unclear.persons[0].legibility).toBe("unclear");
  });

  it("is idempotent and does not mutate its input", () => {
    const input = reading(
      person({ line: 1, surname_from_ditto: true }),
      person({ line: 2, surname: "Lee" }),
      person({ line: 3, surname: "", surname_from_ditto: true, given_name: "" }),
    );
    const copy = structuredClone(input);
    const once = postProcess(input);
    expect(input).toEqual(copy);
    expect(postProcess(once)).toEqual(once);
  });
});

describe("selectPersons", () => {
  const r = reading(person({ line: 4 }), person({ line: 2 }), person({ line: 9 }), person({ line: 3 }));

  it("returns only persons inside the segment, ascending", () => {
    expect(selectPersons(r, { first_line: 2, last_line: 4 }).map((p) => p.line)).toEqual([2, 3, 4]);
  });

  it("returns an empty list for a segment with no persons", () => {
    expect(selectPersons(r, { first_line: 10, last_line: 12 })).toEqual([]);
    expect(selectPersons(reading(), { first_line: 1, last_line: 30 })).toEqual([]);
  });
});
