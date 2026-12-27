---
name: measuring-countable-constraints
description: "Writing a reply with countable rules (words, sentences, paragraphs, bullets, letters): count each with code before sending, and send only the requested content."
keywords: word count, word limit, at least, at most, exactly, paragraphs, bullet points, sentences, capital letters, format
as_of: "2026-12-26"
---

# Measure every countable rule with a script before you answer

1. **List each countable rule** in the request: words, sentences, paragraphs, bullets, sections, how many times
   a word or a letter appears, words in capitals, a required first or last phrase, a forbidden word or character.
2. **Write the draft to a file and run one script** that prints each count and pass or fail.
3. **Fix and measure again** until every rule passes.
4. **Reply with only the content that was asked for**: no preamble ("Here is…"), no notes on how the rules were
   met, no title or sign-off unless requested.

## Example

"Write a product description in exactly 3 paragraphs, under 120 words, using the word 'durable' at least twice."

    const t = await Deno.readTextFile("draft.txt");
    const paras = t.trim().split(/\n\s*\n/).length;
    const words = t.trim().split(/\s+/).length;
    const durable = (t.match(/\bdurable\b/gi) || []).length;
    return { paras, paras_ok: paras === 3, words, words_ok: words < 120, durable, durable_ok: durable >= 2 };
