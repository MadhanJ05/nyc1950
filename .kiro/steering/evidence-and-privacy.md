---
inclusion: always
---
# Evidence and privacy rules (non-negotiable)

1. **Never show a person without their source.** Every person displayed must carry the ED, page image and line number they were read from, and the UI must offer the handwritten line crop as proof.
2. **Never invent.** No guessed names, ages or occupations. If the model's reading is uncertain, show it as uncertain (for example "Ameila (spelling as written)" or "illegible"), never a "corrected" guess. Spell names as the enumerator wrote them.
3. **Never show a wrong family, and never hand the search back to the person.** A confident wrong answer is worse than an honest miss. When the address is uncertain, the app reads every candidate district itself; when it still isn't found, it gives one honest answer that lists the pages read and what was found nearby. It never asks the person to choose a district or a neighbourhood (owner rule, 25 Nov 2026).
4. **Race:** the 1950 schedule records race in period terms. Never extract, store, display or filter by race as text. It may appear only as part of the original page image.
5. **Living people:** anyone born before 1950 may still be alive. The 1950 census is a public record (released 2022 under the 72-year rule), but every result page needs a "report an error / request removal" link. Removals are honored by suppressing that person from results.
6. **Erased neighborhoods** (West End, San Juan Hill, demolished addresses) are presented respectfully: no spooky effects, no jokes, plain historical framing.
7. **Secrets:** API keys live only in `.env` or hosting environment variables. Never commit them, log them or send them to the client.
