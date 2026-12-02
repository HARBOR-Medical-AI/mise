---
"@fnndsc/brasa": patch
---

The long builtins run as named steps, each owning its part, and every command answers exactly as before.

How: `query` reads its line, its servers and its questions in steps; the shape of a fan-out (its questions, stand-ins, union model and tally) lives in `query.cohort.ts`, and where a table goes (shown, written or asked where) in `query.deliver.ts`. A plugin run places its operand, reads its parameters, notes the run in the cache and answers it in turn; `play` settles its parameters, walks its lines and says its outcome; `find` parses with a parser and walks with a walk that owns its counts; `rm` and `cat` keep their reports in one place; `pull`, `pipeline run`, `expect` and a plugin's `--readme`/`--parameters` each split by what they answer; the tokenizer builds each word with a word builder; the answer adapters are one function per model kind; and a feed's DAG model sums each group's metrics, compute, status and tally in steps of its own.
