---
name: web
description: "Read when a task needs the web: an answer, a search, a form to finish, a browser to drive, a page to test."
as_of: "2026-12-27"
---

# The web: answering from it, searching it, finishing things on it, testing a page

**Pick the entry below by what the task needs, and read it before the first request.** Each is a folder here:
`read('<this folder>/<name>')`.

- [web-research](web-research/README.md) — Read before answering a question whose answer is on the web: which endpoints a bot can reach, which refuse.
- [web-search](web-search/README.md) — Read when a question needs a web SEARCH rather than a known URL: a plain fetch is refused, so drive Chrome.
- [browser-for-online-tasks](browser-for-online-tasks/README.md) — Read when a task must be FINISHED on a website (a form, a CAPTCHA, a booking), before saying code cannot.
- [driving-a-browser-over-webdriver](driving-a-browser-over-webdriver/README.md) — Read before driving a browser over WebDriver: a null from execute/sync means no value, not no element.
- [test-it-in-a-browser-you-can-see](test-it-in-a-browser-you-can-see/README.md) — Read before reporting that a web UI works, or that a fix had no effect: look at a real browser first.
