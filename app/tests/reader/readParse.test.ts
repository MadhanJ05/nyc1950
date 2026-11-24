import { describe, expect, it } from "vitest";
import { parseReading, postProcess, selectPersons } from "../../src/lib/reader/read";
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
    const text = JSON.stringify({
      persons: [
        person({ line: 5, given_name: "First" }),
        person({ line: 0 }),
        person({ line: 31 }),
        person({ line: 2.5 }),
        person({ line: 5, given_name: "Second" }),
        person({ line: 3 }),
      ],
    });
    const out = parseReading(text)!;
    expect(out.persons.map((p) => p.line)).toEqual([3, 5]);
    expect(out.persons[1].given_name).toBe("First");
  });

  it("returns null for bad JSON, wrong shapes, missing fields and max_tokens", () => {
    expect(parseReading("not json")).toBeNull();
    expect(parseReading(null)).toBeNull();
    expect(parseReading("[]")).toBeNull();
    expect(parseReading('{"people":[]}')).toBeNull();
    const { sex: _sex, ...missing } = person();
    expect(parseReading(JSON.stringify({ persons: [missing] }))).toBeNull();
    expect(parseReading('{"persons":[]}', "max_tokens")).toBeNull();
  });

  it("round-trips through JSON", () => {
    const r = parseReading(JSON.stringify({ persons: [person({ line: 2 }), person({ line: 1 })] }))!;
    expect(parseReading(JSON.stringify(r))).toEqual(r);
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
