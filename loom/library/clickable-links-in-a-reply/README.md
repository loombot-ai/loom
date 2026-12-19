---
name: clickable-links-in-a-reply
description: Read before writing a reply that names a URL or a file — a URL goes in a markdown link a person can press, a file goes in an image or the File Viewer, and the two are never mixed
as_of: "2026-12-19"
keywords: markdown link, 链接, url, clickable, file viewer
---

# A URL in a reply is a link, not text

**The owner's rule, 2026-12-19, after a trip-planning reply full of bare URLs:**

> 加一个 system library that use clickable url links in the responses

**A URL written as bare text is not a link.** In the loombot web UI a reply is rendered as markdown, so the two
forms look like this:

    https://example.com/trip?from=sha&to=kun      <- text. A person has to copy it by hand.
    [trip plan](https://example.com/trip?from=sha&to=kun)   <- a link. A person presses it.

**Write the link, and write something in it that names where it goes** - not the URL itself as the label, because
the label is what a person reads when they decide whether to press.

## And a file on disk is NOT a URL

| what it is                                 | how to write it                                            |
| ------------------------------------------ | ---------------------------------------------------------- |
| **somewhere to go** (a page, a doc, a map) | `[what it is](https://…)`                                  |
| **an image on disk**                       | `![what it shows](path/to/file.png)` - renders inline      |
| **a file to read or edit**                 | the File Viewer (see the `file-viewer` entry) - not a link |

**Do not mix them.** A path is not a URL: `[report](reports/2026.md)` in a reply is a link that goes nowhere.

## Why this is a library entry

**It costs a person real time** to copy a URL out of a chat bubble, and a reply with six bare URLs is a reply where
none of them can be pressed. **It will recur** - every reply that names something on the web. **And the code does
not say it**: the renderer already makes markdown links, so what is missing is the habit, not a mechanism.
