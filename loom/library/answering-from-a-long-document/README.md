---
name: answering-from-a-long-document
description: "Answering from a long document: give the bare value of the right type, a list as a list literal like ['a', 'b'], a title copied exactly, and search the whole text for \"list all\" or \"how many\"."
keywords: PDF, report, manual, extract, table, figure, page, quote, list all, how many, title, document, long document, reading, reading-a-pdf
as_of: "2026-12-26"
---

# Answer from a document in the form the question asks for

- **Extract the text first** so you can search it.
- **A value: the bare value of the right type.** A number is just the number (no units unless asked, no
  "approximately", no sentence around it); yes/no is `yes` or `no`; a date as the question writes dates.
- **A list: a list literal**, e.g. `['a', 'b']`, items in the document's order unless the question gives one.
- **A title or name: exactly as the document writes it** — copy the string, keep its capitals and punctuation.
- **"List all", "how many", "which ones": search the WHOLE text** with a script (every page, tables and
  captions too), not only the first section that matched; count the matches you found, don't estimate.

## Example

"Which sections of the annual report mention supply-chain risk?" Search the extracted text for every
occurrence of the phrase and its variants, map each hit to its section heading, and answer
`['Risk Factors', 'Operations Review']` — headings copied exactly, in document order.
