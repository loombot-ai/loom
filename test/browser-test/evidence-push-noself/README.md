# The settings sheet, before and after the notifications section went

One self-hosted loombot per run — own port, own workdir, own HOME, a pairing code off a pty — and one headless
Chrome at 390x844 (plus one at 1280x900), paired, then `/settings`. Nothing of the owner's is touched and no
agent turn is run. The rig is `sheet_notify.ts`, kept in the run's scratch dir rather than here: it is a
measurement, not a product surface.

Card t20261031-234829-f74e. The owner, 2026-10-31: "loombot settings 里不再提供通知选项。loombot账户里才有通知选项。"

| file                                               | what it shows                                                                     |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| `settings-before-notifications-390x844.png`        | BEFORE: the section, its toggle and its two notes                                 |
| `settings-before-sheet-bottom-390x844.png`         | BEFORE: the sheet's bottom, ending in `notifications`                             |
| `settings-after-sheet-bottom-390x844.png`          | AFTER: the same place in the same viewport — the sheet now ends in `devices`      |
| `settings-after-desktop-sheet-bottom-1280x900.png` | AFTER at 1280: the end of the sheet, nothing after the devices                    |
| `panel-account-row-after-390x844.png`              | the signpost: `Xiaohus-MacBook-Air ○ account` in the drawer, and `Bind to loom`   |
| `report-before.json`, `report-after.json`          | the section list and every notifications id the page still carried, read from DOM |

The two facts the pictures are of, from the reports: BEFORE the sheet's sections were
`model, traces, daemon, devices, notifications` with an enabled `#notifybox`; AFTER they are
`model, traces, daemon, devices`, `document.getElementById("notifybox")` is null, no notification id is in
the document at all, and the word "notifications" does not appear anywhere in the sheet's text.
