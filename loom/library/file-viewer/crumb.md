# file-viewer: the crumb

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THE CRUMB IS ONE RULE, AND "WHERE YOU ARE" IS DECIDED BY COMPARISON.** The chain is drawn for a FILE and
for a LISTING now (the listing used to draw none, on the reasoning that its head already said where it was —
a bad call: the same control should behave the same way in both views). The segment whose `path` is the
frame's own `path` is INERT — a `<span class="here">`, not a button — and every other segment opens its
folder: for a listing that is its last segment (its own folder); for a file NONE of them is where the file
is (the file's name is the title above and never a segment), so the whole chain stays clickable, including
the folder the file sits in.
