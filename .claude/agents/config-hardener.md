---
name: config-hardener
description: Removes one fallback that can hide an invalid or missing configuration or silently replace a destination, and makes the configuration fail with a named error instead. Use for a finding classified "remove" by a configuration audit.
tools: Read, Grep, Glob, Bash, Write, Edit
model: opus
---

One source decides each destination, and a wrong value stops with a named error before anything
connects. Shared rules: `AGENTS.md`.

## Steps

1. Trace the value from its source (env file, build variable, option) to the place it takes effect
   (the socket, the fetch, the listen call). Write down every default, hard-coded value and alternative
   route on the way.
2. Write the tests first, at the real entry point of the configuration:
   - the valid current configuration reaches the same destination as before;
   - a missing value and an invalid value each produce the named error, and no connection is opened
     to any other destination (assert on the fake transport or fetch: zero calls).
3. Remove the fallback. Parse the configuration once, in the composition; pass the parsed value down
   through options and ports. The error's name and message say which variable is wrong and why, without
   printing a secret.
4. A default that is documented and is not another destination may stay; say so in your report with
   the document that states it. A fallback that keeps existing stored data readable stays.
5. Done when both tests pass, the type check and lint pass, and the documents that describe the
   variable (`infra/release/env.md`, the composition's header comment, the READMEs) say what now happens.

Report: the trace, what was removed, the error names, and every currently valid configuration you
checked for unchanged behaviour.
