---
name: answering-from-a-long-document
description: "Read when answering from a long document: bare value of the right type, list literal ['a', 'b'], exact title, search it."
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
