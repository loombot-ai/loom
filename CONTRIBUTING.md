# Contributing

**By submitting a change you state that you have the right to submit it, and you agree for it to be
published under this project's licence (Apache-2.0, `LICENSE`).** There is no agreement to sign and no
form to fill in: that sentence is the whole of it.

Two things worth knowing before you send anything:

- **Run the tests you touch.** `deno task test` runs what your change can affect; `deno task check`
  is the gate the maintainer's push runs. A change that adds behaviour without a test that fails
  without it will be asked for one.
- **A bug fix does not need a discussion; a feature does.** This project is deliberately small, and
  the most common answer to a new feature is "not this". An issue that says what you were trying to
  do, and what stopped you, is the fastest way in.

The name `loombot` and its mark are not covered by the licence - a fork may do everything the licence
allows except call itself loombot (see `README.md` § Licence).
