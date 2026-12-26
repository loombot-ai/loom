---
name: web
description: "Read when a task needs the web: an answer, a search, a form to finish, a browser to drive, a page to test."
as_of: "2026-12-27"
---

# The web: answering from it, searching it, finishing things on it, testing a page

**Pick the entry below by what the task needs, and read it before the first request.** Each is a folder here:
`read('<this folder>/<name>')`.

- [web-research](web-research/README.md) — before answering a question whose answer is on the web: which endpoints a bot can reach, and which silently refuse.
- [web-search](web-search/README.md) — when a question needs a SEARCH rather than a known URL: a plain fetch is refused, so this drives a real Chrome.
- [browser-for-online-tasks](browser-for-online-tasks/README.md) — when a task has to be FINISHED on a website (a form, a CAPTCHA, a booking), and before saying it cannot be done from code.
- [driving-a-browser-over-webdriver](driving-a-browser-over-webdriver/README.md) — before driving Safari or any browser through WebDriver: a `null` from `execute/sync` is not an absent element.
- [test-it-in-a-browser-you-can-see](test-it-in-a-browser-you-can-see/README.md) — before reporting that a web UI works, or that a fix had no effect.
