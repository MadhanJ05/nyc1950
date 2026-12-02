// The Choice_Control check of nyc-map Property 18 and the amended experience Property 16 (Requirements 17.12, 33.4,
// 33.5, 33.7): every control in a Map_App state is either one of the excluded controls, matched by role and accessible
// name, or it fails. Shared by tests/map/noChoice.property.test.tsx and tests/ui/answer.test.tsx.

/** The excluded controls: the Map_Controls, the Base_Switch, the Card_Actions, the Layers_Control checkboxes, the
 * Landmarks_In_View links and the Share button with its link field. */
export const EXCLUDED: readonly { role: string; name: RegExp; what: string }[] = [
  { role: "button", name: /^Base map: (Photo|Map)$/, what: "Base_Switch" },
  { role: "button", name: /^Show original$/, what: "Show original" },
  // Two years since 30 Nov 2026 (nyc-map task 22): no Today radio, no Compare_Slider and no Layer_Tags are excluded, so
  // one coming back fails this check.
  { role: "radio", name: /^(1924|1951)$/, what: "Year_Switch" },
  { role: "button", name: /^Zoom (in|out)$/, what: "zoom button" },
  { role: "button", name: /^Layers$/, what: "Layers_Control" },
  { role: "checkbox", name: /^(1950 districts|Landmarks|Street names|Neighbourhoods) ?(not loading right now)?$/, what: "Layers_Control checkbox" },
  { role: "button", name: /^What’s here\?$/, what: "What_Is_Here_Control" },
  { role: "button", name: /^Show (more|less)$/, what: "sheet handle" },
  { role: "button", name: /^Close$/, what: "Card_Action close" },
  { role: "button", name: /^See who lived here in April 1950$/, what: "Place_Action" },
  { role: "button", name: /^Share$/, what: "Share" },
  { role: "textbox", name: /^Link to this view$/, what: "Share link field" },
  { role: "button", name: /^Back to .+/, what: "Card_Action back" },
  // The Place_Card's landmark line opens that Landmark's card: it names a landmark, never a district or Candidate.
  { role: "button", name: /^Nearest 1950 landmark: .+, \d+ m$/, what: "nearest landmark" },
  { role: "link", name: /, 1950 landmark$/, what: "Landmarks_In_View link" },
  // The Lot_Photo (nyc-map Req 62.5): it opens the one lot's photo and its credit; it offers no choice of answer.
  { role: "button", name: /^(See the full 1940 photo|Loading the 1940 photo)$/, what: "Lot_Photo" },
  { role: "link", name: /^See this photo at the Municipal Archives$/, what: "Lot_Photo archive link" },
  // Walk the block (nyc-map Req 67.4): it opens the lot's own block, photo by photo; no choice of answer or district.
  { role: "button", name: /^Walk the block$/, what: "Block_Walk" },
];

const ROLE_OF_INPUT: Record<string, string> = { checkbox: "checkbox", radio: "radio", text: "textbox", search: "searchbox", range: "slider" };

export function roleOf(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "button") return "button";
  if (tag === "a") return el.hasAttribute("href") ? "link" : "generic";
  if (tag === "select") return "combobox";
  if (tag === "textarea") return "textbox";
  if (tag === "input") return ROLE_OF_INPUT[(el as HTMLInputElement).type || "text"] ?? "textbox";
  return tag;
}

export function nameOf(el: Element): string {
  const label = el.getAttribute("aria-label");
  if (label) return label.trim();
  const by = el.getAttribute("aria-labelledby");
  if (by) return by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
  const wrap = el.closest("label");
  return visibleText(wrap ?? el);
}

/** Text content without the parts hidden from assistive technology (an arrow glyph, an icon). */
function visibleText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const h of copy.querySelectorAll("[aria-hidden='true']")) h.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

const CONTROLS = "button, a[href], input, select, textarea, [role=slider], [role=radio], [role=radiogroup], [role=option], [role=listbox], [role=menuitemradio], [role=tab], [aria-pressed], [aria-selected], [data-choice], [tabindex]:not([tabindex='-1'])";

/** Every control under `root` that is not excluded, as "role: name"; empty when the state has no Choice_Control. */
export function choiceControls(root: ParentNode, allow: (el: Element) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const el of root.querySelectorAll(CONTROLS)) {
    const role = roleOf(el);
    const name = nameOf(el);
    if (allow(el)) continue;
    if (EXCLUDED.some((x) => x.role === role && x.name.test(name))) continue;
    out.push(`${role}: ${name}`);
  }
  if (/\b(pick|choose|select one)\b/i.test((root as Element).textContent ?? "")) out.push("text: asks the visitor to pick");
  return out;
}
