# Blog post draft (for the Bonus Blog Prize)

Rules: publish on a third-party blog platform (dev.to, Medium, Hashnode or similar) before **4 Dec 2026, 2 pm PT**. The post must say it was written as part of the Kiroween 2026 hackathon. Put its URL in the Devpost form. The owner edits and publishes it under their own name. Fill in every [TBD] before publishing.

---

# Who lived in your home in 1950? Reading census handwriting with spec-driven Kiro

*I wrote this post as part of the Kiroween 2026 hackathon.*

Type an address in Manhattan or Boston, and The Previous Occupants shows you the people who lived there on 1 April 1950: their names, ages, where they were born and what they did for work. The data is read straight from the census taker's handwriting, and every name sits next to the crop of the line of ink it came from. [TBD: live URL] · [TBD: repo URL]

## The problem: the pages are public, but you can't search them by address

The 1950 census is the most recent US census whose original pages are open to everyone. The National Archives put the scans online in 2022, and they sit in a public AWS Open Data bucket. But the pages are filed by *enumeration district*, not by address. To find your own building you have to work out which district it was in from boundary descriptions written in 1950 ("bounded by E. 7th St, 1st Ave, E. 6th St…"), then page through dozens of handwritten sheets.

I wanted the reverse: type where you live, and the house tells you who it remembers.

## Three things that were harder than they looked

**1. Finding the 1950 district.** Nobody publishes the 1950 district outlines for these cities as data, so I rebuilt them from NARA's written boundary descriptions and the Census Bureau's TIGER street lines. Along the way:
- the Census geocoder flips East and West on some Manhattan streets;
- TIGER codes uptown Park Avenue as a railroad;
- New York districts split blocks mid-street ("to and including dwelling at house number 74").

The resolver now places 17 of 17 Manhattan test addresses and 15 of 18 Boston ones, with no confident-wrong answer.

**2. Reading the address column.** Our first live test on a Manhattan page found nothing. New York and Boston enumerators wrote the apartment number *under* the house number in the same cell, and wrote street names sideways. The fix was a rotated crop of the street column and an apartment rule that knows about units. Claude Haiku 5.5 scans the address column of every page, and Claude Sonnet 5.5 reads the household.

**3. Pointing at the right ink.** Microfilm scans drift, so a fixed line position put crops on the column headings. Each page now gets a fitted line grid that is trusted only when two independent signals agree: the printed rules and the ends of the column lines. If they don't agree, the crop is never shown as a person's line.

## How I used Kiro

I built the whole thing with the Kiro CLI running headless in spec mode (`kiro-cli chat --v3 --mode spec`), one task brief at a time, often overnight. A coordinator agent (Claude Code) launched each run, read the event stream and reviewed the screenshots and test output. It then wrote its review back into the spec before the next run. [TBD, owner: one or two sentences in your own words on how you directed this.]

**Specs.** Four specs in total: the district resolver, the page reader, the web experience and an MCP server. Together they hold 89 requirements and 116 numbered correctness properties. When a live test surprised us, the surprise became a numbered requirement *before* any code changed. That's how the stacked-cell problem became requirements 19 to 22 and tasks 24 to 29. Compared with the quick prototype I scripted on day one, the spec-driven resolver went from 7 of 18 Boston addresses to 15 of 18.

**Steering.** Six steering files use all three inclusion modes. The most important one, `evidence-and-privacy.md`, is always loaded and holds the rules:
- never invent a person;
- every person cites a page and a line;
- race is never extracted and appears only inside the original page image.

A 1950 census glossary loads automatically, and the design system loads only when Kiro edits UI files. Each privacy rule also has a property test, so the rule can't drift.

**Hooks.** Two hooks:
- A PreToolUse guard blocks secrets, publishing, paid API scripts and edits to the answer keys, and logs every decision.
- An agent-type Stop hook makes Kiro run the full offline regression (about 40 seconds) at the end of every turn and fix what it broke.

One lesson: a command-type Stop hook's output never reaches a headless agent, but an agent-type hook does.

**MCP and a custom agent.** I wanted Kiro to check its own evidence, so it built an MCP server, `census-mcp`, with four read-only tools that return address lookups, page lists, line crops and cached readings. The server never makes a paid call, and a test proves there is no import path from it to the model SDK. A custom agent, `evidence-auditor`, can use only those tools plus read-only file access: no shell, no writes, no network. It pulls each person's line crop and compares the ink with the cached reading. Over two independent audits of one sheet, the passes disagreed on 2 of 10 hard letters (is it "Pazineta" or "Pazinets"?). Nothing was corrected. Instead, the record page shows the ink beside every name so you can judge for yourself. The agent's restrictions held: when the self-check hook asked it to run the tests, it declined, because it has no shell.

**Property-based testing.** Property tests (fast-check and Hypothesis) found cases the line-grid detector accepted when it shouldn't have, such as a grid shifted by exactly one line. Unit tests had missed them. Those cases changed a product rule: an uncertain crop is never presented as a person's line.

## The numbers
- House numbers read correctly: 99.5% with Sonnet, 97.3% with Haiku (the production scanner), against answer keys transcribed line by line from the page images.
- Lighthouse 100 on Home for performance, accessibility, best practices and SEO; zero axe violations across 66 page states.
- A cold lookup takes about a minute and costs about $0.10. A repeat lookup is cached and costs nothing.
- Kiro credits: [TBD: final] of 4,000.

## Two neighborhoods that were erased
Boston's West End and Manhattan's San Juan Hill were cleared by urban renewal within a decade of the census. The 1950 pages are the last federal census taken before they disappeared. The app has an exhibition page for each, with a street index of the 1950 addresses and short histories in which every sentence is cited. [TBD: coverage after the pre-read.]

## Try it
[TBD: live URL]. Try `74 E 7th St, Manhattan`. The code, specs, steering and hooks are in [TBD: repo URL], in the `.kiro/` folder.
