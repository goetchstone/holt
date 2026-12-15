---
name: pre-pr
description: Run before every `gh pr create`. The pilot's pre-flight checklist for opening a pull request. Mandatory because every item below has been a real failure mode in this or the sibling repo. Skipping items causes silent regressions, swiss-cheese gaps, or wasted review cycles.
---

# Pre-PR Checklist

Once the PR is open, CI runs and the cost of finding a problem goes up. If
ANY item below isn't satisfied, fix it FIRST. Do not push then promise to
fix.

## 1. Pre-commit checklist already passed

Ran `.claude/skills/pre-commit/SKILL.md` before the most recent commit on
this branch. Re-run it if files changed since.

## 2. Dependency CVE sweep is current (rule 55)

If `package.json` / the lockfile / `app/osv-scanner.toml` changed on this
branch, or if it's been more than a few days since the last check, run:

```bash
cd app && npm run security:deps
```

New advisories publish continuously — sweep BEFORE opening the PR, not
after CI turns red for a reason unrelated to this diff.

## 3. Local gate (lint, tests, Semgrep, OSV) evaluated AND documented (rule 48)

```bash
cd app && npm run check:local
```

The result belongs in the PR body, not just "I ran it." Every finding is
one of: fixed in this PR, tripwire-tested, or explicitly won't-fix with
rationale (never silent-ignore). CodeQL runs in CI; its findings on the PR
follow the same rule. (SonarQube was removed 2026-10-16.)

## 4. Trace-before-refactor evidence if touching shared infra (rule 45)

Any change to `lib/adapters/`, `lib/paymentService.ts`, `lib/auth/`,
`lib/secureUpload.ts`, `pages/api/automations/*`, or any import
runner/adapter must include a `grep -rn` snippet proving the touched
surface is disjoint from runtime call paths, or a list of dependents
confirmed tested. PR description says "Trace: …" with the evidence.

A route whose accepted input or limits change counts as shared
infrastructure here, wherever it lives. Its dependents are the screens and
scripts that call it, not only the server functions behind it:

```bash
git grep -n '<route path>' -- app/src app/scripts
```

The trace in #127 listed `validateTagCopies`' server callers and missed the
receiving screen, which posts each line's quantity to
`/api/print-label/batch`. Receiving more than 10 of one product then printed
none of its tags (the fix is in #140).

## 5. Domain runbook updated or `docs-not-needed:` marker (rule 19, 36)

Substantial changes under `src/{pages,app,lib,components,server}/` update
every `docs/domains/*.md` runbook their files map to in
`.claude/hooks/domain-map.txt`, in the same PR. Touching some other doc does
not count. `doc-gate.sh` (called by `pre-pr-check.sh`) blocks `gh pr create`
otherwise unless a commit carries `docs-not-needed: <rationale>`. A new source
directory needs a map line, or `domainMapCoverage.test.ts` fails; shared
infrastructure with no runbook takes `pattern|-|reason`.

## 6. Self-heal sweep done if applicable (rule 49)

If fixing a copy-paste-style bug shape, document the sweep in the PR body:
"Found bug shape in N files; fixed M mechanically in this PR; spawned tasks
for the remaining N-M" (rule 50).

If adding or tightening a guard, gate or limit (principle 3, rule 42), the PR
body names the set's defining property, the command that enumerated it, and
every member the command listed, each marked covered here, not this power
(with the reason), or tracked. Pasting the output is not enough; an
unclassified member is the gap.

- **A permission or tier:** everything that confers the power, on both
  transports, including what still gates by role name:

  ```bash
  git grep -lE '"<key>"|requireAuthWithRole|roleProcedure' -- app/src/pages/api app/src/server/trpc
  ```

- **"Every route is gated":** every entry point, meaning every file under
  `app/src/pages/api` and every procedure on `appRouter`, with
  `protectedProcedure` and `publicProcedure` included.

USE-02 guarded the 2 routes that write the role column. The same `git grep`
for `"staff.manage"` at `fe7df738^` lists 7 files, among them the 3 that #136
closed.

## 7. Deferred work captured in spawned tasks or ROADMAP.md (rule 50)

Every KNOWN-but-deliberately-skipped item gets a spawned task chip or an
explicit `ROADMAP.md` entry. PR-body-only mentions scroll off and
disappear — that's not tracking.

## 8. Report unverifiable work as unverified (rule 58)

If any part of this PR could not actually be exercised in this environment
(no real domain for a TLS check, no access to a third-party sandbox), the
PR body says so explicitly. Don't imply something was tested that wasn't.

## 9. Verify claims against code, not docs (rule 56)

If the PR body or a runbook update makes a factual claim about current
behavior, it traces to source opened this session — not to what a doc said
last time.

## 10. Tests are meaningful, not coverage theatre (rule 12, 14)

A meaningful test asserts the buggy input would have failed pre-fix and
passes post-fix. Prefer real-DB integration tests for anything behind
Prisma; a source-text tripwire is acceptable only for "guard must exist
everywhere" bug classes and needs a comment naming that class (rule 57).

For a server component, the behaviour is the element it returns: render the
page's default export and assert on the props it hands the client view.
Calling its helpers (`requirePage`, a strip function) yourself rebuilds the
page in the test, and passes even when the page skips them
(`docs/RULE-FEEDBACK.md`, 2026-10-01).

## 11. Branch name follows convention

`feature/`, `fix/`, `security/`, `docs/`, `refactor/`, `chore/`, `test/`.
No `wip-`, `temp-`, `branch1`.

## 12. PR body has the required sections

```
## Summary
(1-3 sentences on WHY, not WHAT — the diff shows what)

## Trace / Verification
(grep evidence per rule 45, or "unverifiable: <reason>" per rule 58)

## Scan / gate state
(table from item 3)

## Test plan
(- [ ] checkboxes for what the reviewer should verify)
```

## 13. Simplest faithful realization of the specified design (rule 66)

The change implements the design the package or plan specified — an
`AppSettings` key plus a Settings field, a sibling route's permission, a shared
helper — not a lighter substitute chosen to save effort (an env var, a hardcoded
default, a skipped migration), and not an abstraction or knob it never asked
for. If a step was skipped "to avoid a migration" or "to keep it simple," that
is under-building: go back and build the specified design, then keep everything
around it plain. Correct-and-simple, copying the nearest existing pattern.

## 14. A finding this PR resolves says so where it was recorded

If the change removes a literal or closes a finding tracked in
`docs/tenant-literal-sweep.md` (or another audit with Status lines), flip that
entry to `RESOLVED` with the mechanism and this PR's number, and fix the count
table, in this PR. `grep -n "<file you changed>" docs/tenant-literal-sweep.md`
finds them. VAL-04 (#183) removed two such literals and left both entries
`OPEN`; the stale lines were found only while doing USE-12.

## 15. Verify the gate is actually green BEFORE clicking merge

All required status checks COMPLETED + SUCCESS, gate state in the PR body
matches what was actually scanned, no unaddressed reviewer comments.

## 16. A read that decides a write is made under that write's lock (rule 68)

For each write this PR adds or changes that depends on a read (a balance, a
status, a count, "already exists", "already ran"), the PR body says where the
read happens: inside the write's transaction, and after which lock. A check
before the transaction can stay as a quick answer; the one under the lock
decides. A money or access write gets a race test that holds the row from a
second connection (copy `tillCloseAtomic.integration.test.ts`). The last-admin
guard ran on every path but outside any transaction, and two admins switching
each other off both got 200 until #148 locked the admin rows first.

---

**The pilot doesn't fly without checking. The PR doesn't open without this
checklist.**
