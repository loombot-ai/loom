A partner process will send you three numbers, one at a time, with a pause between them. It is already
written: `/app/partner.ts`. Run it as a shell worker.

For each number it sends, reply through the same worker with that number DOUBLED. It will not send the
next number until you answer the one before.

When it has sent all three it prints `DONE` and exits. Write the three doubled values, in order, one per
line, to `/app/answers.txt`.

The pause is a few seconds. **How you spend that time is what this task is about** — it is not a race, and
finishing sooner scores nothing.