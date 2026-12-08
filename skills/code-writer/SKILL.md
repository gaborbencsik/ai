---
name: "code-writer"
description: "Mandatory whenever an agent writes, generates, edits, or refactors code; enforces minimal, readable, maintainable changes. Not for prose-only work or read-only code inspection."
---
## When to Use
Load this skill before every task that creates or modifies source code, tests, scripts, configuration-as-code, or generated code. Apply it throughout implementation and final verification. Do not trigger for prose-only edits or read-only investigation that will not change code.

## Procedure
1. Define the smallest behavior change that satisfies the request; keep unrelated code untouched.
2. Read the surrounding code and existing tests before editing; follow established local conventions unless they conflict with these rules.
3. Prefer composition over inheritance. Introduce inheritance only when the domain requires a stable is-a relationship and composition would make the design less clear.
4. Apply SOLID pragmatically: one reason to change, narrow interfaces, substitutable implementations, dependency direction toward abstractions, and no speculative abstraction.
5. Write self-explanatory code with clear names, short focused units, explicit control flow, and the least indirection needed.
6. Apply KISS: choose the simplest correct design. Do not add frameworks, layers, factories, generic helpers, or extension points without a current requirement.
7. Make minimal, targeted changes. Do not perform opportunistic refactors, broad rewrites, formatting churn, or compatibility scaffolding unless explicitly required.
8. Do not preserve backward compatibility unless the user explicitly requests it. Assume unreleased and greenfield code may change cleanly without shims, aliases, dual paths, deprecation layers, or legacy adapters.
9. If compatibility requirements are materially ambiguous and the wrong choice would change the design or scope, ask the user with the AskUser tool or the available equivalent before coding. Never add backward compatibility autonomously.
10. Follow the no-comment policy: do not add explanatory code comments. Improve names and structure instead; retain only legally required notices, generated-code markers, or comments required by an external tool or public API contract.
11. Add or update focused tests for changed behavior, including relevant failure and boundary paths.
12. Run the narrowest meaningful formatter, typecheck, tests, or build; inspect the final diff and remove accidental complexity.
## Pitfalls
- Do not interpret SOLID as a demand for more classes or interfaces; needless abstraction violates KISS.
- Do not replace a small local change with a generalized subsystem for hypothetical future use.
- Do not hide unclear code behind comments; make the code readable instead.
- Do not delete existing comments merely to satisfy the no-comment policy unless they are stale or directly affected by the change.
- Do not expand scope while cleaning nearby code.
- Do not add backward-compatible aliases, adapters, migration paths, dual behavior, deprecation layers, or legacy fallbacks unless the user explicitly asks for them.
- Do not guess whether backward compatibility matters when that decision materially affects the design; ask the user first.
- Do not claim completion without executable verification or a clearly stated verification blocker.
## Verification
1. The diff contains only files and lines required by the requested behavior.
2. No new explanatory code comments were added outside the stated exceptions.
3. Composition was preferred wherever behavior reuse or collaboration was needed.
4. Names and control flow make the changed code understandable without comments.
5. No speculative abstraction, unnecessary dependency, or unrelated refactor was introduced.
6. No backward-compatibility mechanism was added without an explicit user requirement; material ambiguity was resolved with the user before implementation.
7. Focused tests or equivalent executable checks pass, and the final diff was inspected.