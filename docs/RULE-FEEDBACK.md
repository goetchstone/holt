# Rule feedback ledger

Append-only. **Observations go here, not into CLAUDE.md.**

That split is the point. Deciding what deserves a constitutional rule *while the
incident is still warm* is how CLAUDE.md reached 65 numbers with gaps and five
conflicting citations — every session, in the moment, judged its own bruise
worth a rule. This ledger costs nothing to write and commits to nothing. The
judgment happens later, with distance, in
`.claude/skills/improve-rules/SKILL.md`.

So: write the entry even when you are not sure it matters. An entry that turns
out to be noise costs one line. The entry you skipped because it felt too small
is the one the next incident needed.

## Format

One entry per observation, newest at the bottom.

```
### YYYY-MM-DD — one-line summary

- **Signal:** fix-commit <sha> | CI failure <run url> | user correction | tripwire fired | near miss
- **What happened:** what was proposed or shipped, and what reality required instead.
- **Principle:** the CLAUDE.md principle this is an instance of, or `NEW` if none fits.
- **Would a rule have caught it?** yes (which) / no / only if enforced differently (how).
```

The last field is the one that matters. "No" is a useful answer — it means the
rules were fine and something else failed. "Only if enforced differently" is the
most useful of all: it says the rule exists but lives in the wrong layer, which
is a change to *where* it is enforced, not to *what* it says
(`docs/FRAMEWORK.md` §3: skill / hook / tripwire).

## Entries

### 2026-08-26 — a drift test compared words instead of decisions, and passed while broken

- **Signal:** user correction + fix-commit `412a314`
- **What happened:** `setup.sh` reimplements `guard.ts`'s database allowlist in
  shell. The test asserting the two stayed in step checked that the shell file
  *contained the same tokens*. It did — while using unanchored substring globs
  against the guard's word-bounded regex, so `setup.sh` accepted `holt_samples`
  and `demolition_prod`, ran migrate and seed:roles into them, and only then did
  the seed refuse. The test passed the entire time this was broken.
- **Principle:** 4 (verify with an instrument that can disagree).
- **Would a rule have caught it?** Only if enforced differently. Rule 12 already
  says tests exercise actual behaviour; nothing says that when one rule has two
  implementations, the test must compare their *decisions* over a shared input
  set rather than their text. Candidate strengthening of principle 4.

### 2026-08-26 — permissive defaults invented a deployment fact

- **Signal:** fix-commit `412a314`
- **What happened:** de-tenanting turned hardcoded literals into config with
  permissive defaults so nothing broke unconfigured. `[A-Z]{2,}` as a store code
  classified `SOFA1` and `MEGA1234` as returns and subtracted them from revenue;
  `.+_` as a report-name prefix routed `Deleted_Customers.csv` into the customer
  master. Both were invisible: no fixture used a non-store word.
- **Principle:** 7 (deployment facts are configuration).
- **Would a rule have caught it?** No — rules 61-63 covered moving the literal
  out, and said nothing about what the default should be. Added to 63 as
  "unconfigured must fail closed, not guess", cited to this incident.

### 2026-08-26 — the guard against publishing identifiers published them

- **Signal:** tripwire fired (own audit)
- **What happened:** `clientDataTripwire.test.ts` listed, in plaintext in a
  public repo, the surnames, town names, ZIP and phone numbers it existed to
  keep out — concentrating in one indexed file exactly what every other file had
  been scrubbed of.
- **Principle:** 3 (a guard on one path is no guard) — obliquely; the real shape
  is "the guard is inside the set it guards".
- **Would a rule have caught it?** No. Possibly too narrow to generalise; left
  here rather than promoted, as a data point in case a second instance appears.

### 2026-09-23 — a specified AppSettings + UI design shipped as env vars to dodge a migration

- **Signal:** user correction (repeated)
- **What happened:** VAL-04 moved the hardcoded Google Drive projects folder and
  Slides template out of `create-project.ts`. The package specified `AppSettings`
  keys (`google.drive.*`, `google.slides.*`) plus fields on the Settings →
  Integrations page. It shipped instead (PR #183) as env vars, justified in the
  PR body as "to avoid another migration". The owner corrected it — "if a
  migration is the correct way do it, we always do things the correct way",
  "quality and correctness over quickness", "KISS", "KISS was always supposed to
  be fundamental" — and #183 is being reworked to the specified design.
- **Principle:** NEW → reinstated as principle 11 (Keep it simple), rule 66. The
  incident is *under*-building, not over-building: the shortcut was less than the
  specified design, dressed up as simplicity.
- **Would a rule have caught it?** Only if enforced differently. KISS (retired
  rule 1) named the value but carried no incident and no enforcement home, so
  nothing fired when "to avoid a migration" justified the substitute. Reinstated
  with both: rule 66 + `.claude/skills/pre-pr` item 13. Also captured in PLAN.md
  rule 0.1.12 for this plan's execution.

### 2026-10-01 — a unit-test run wrote rows into the developer database

- **Signal:** near miss (own audit)
- **What happened:** to run the integration suite, `DATABASE_URL` was exported
  in a shell that then ran the pre-push hook. The hook's unit tests reached the
  error recorder, which wrote `ErrorEvent` rows into `fbc_dev_db` (one created,
  one incremented). The integration harness swaps to `fbc_test_db` and guards
  the name; the unit project had no guard and used whatever URL it inherited.
  #225 added `jest.no-database.setup.ts`, which removes every `*DATABASE_URL`
  from the unit and performance projects.
- **Principle:** 3 (a guard on one path is no guard): rule 59's database guard
  covered the integration path only.
- **Would a rule have caught it?** Only if enforced differently: rule 59 says
  only `fbc_test_db` may be written, but nothing enforced it outside the
  integration harness. #225 is the enforcement.

### 2026-10-01 — "View cost" under View as answered from the viewed role alone

- **Signal:** near miss (a design review's skeptic, before any user saw it)
- **What happened:** #224 answered keys beside a gate (`{ also }`) exactly as a
  gate decides, so under View as they followed the viewed role's grants. An
  administrator whose role the owner had edited to untick View cost could view
  as MANAGER and get every cost figure back, on all six PRs shipped under the
  key (#224-#229). The menu already intersected the real and viewed roles
  (`resolveViewerPermissions`); the server did not. Fixed in SEC-14 PR 11a.
- **Principle:** 6 (one home per fact): "what may a viewer see under View as"
  was decided twice, differently, in the menu and in the resolver.
- **Would a rule have caught it?** No. Each PR's review probed impersonation
  only with unedited roles, where both answers agree. The case that splits them
  is an edited real role viewing as an unedited one.

### 2026-10-01 — tests of a server page re-ran its logic instead of rendering it

- **Signal:** near miss (adversarial review of #229)
- **What happened:** the Open Orders and Consignment Summary tests called
  `requirePage(...)` and the strip function themselves, rebuilding what the page
  does. A page that skipped the strip, or passed `true`, would still have passed.
  Both now render the page's default export and read the props it hands the
  client view.
- **Principle:** 4 (verify with an instrument that can disagree).
- **Would a rule have caught it?** Only if enforced differently: rule 12 asks
  for actual behaviour, but nothing says that for a server component the
  behaviour is the element it returns.

### 2026-10-22 — the CVE gate went red twice between a sweep and its merge train

- **Signal:** tripwire fired (Dependency CVE scan, npm advisory audit)
- **What happened:** #45 swept the advisories that had turned the scan red on
  main. Hours after it opened, two critical unauthenticated RCEs in Next
  16.0.0–16.4.0 were published; on 2026-10-23, advisories against zod,
  nodemailer and fast-uri followed, each after the branch's last push. The
  sweep was re-run when the train started (2026-10-24) and caught the second
  batch on #45 itself, so none of the PRs queued behind it went red for a reason
  unrelated to it.
- **Principle:** 10 (own the version state you depend on).
- **Would a rule have caught it?** Yes: rule 55, and it did. Recorded because a
  guard that fired is the evidence a retirement argument will ask for. What it
  adds: the sweep that counts is the one run when the train starts, not when the
  sweep PR opens.

### 2026-10-22 — a clean `npm ci` leaves typecheck red until the Prisma client is generated

- **Signal:** near miss
- **What happened:** verifying #45 with the dependency-sweep skill's Step 5
  (`rm -rf node_modules && npm ci && npm test`), `npm run validate` afterwards
  failed typecheck. `npm ci` does not run `prisma generate`, and
  `app/package.json` has no `postinstall` that would; `npx prisma generate`
  fixed it. Step 5 stops at `npm test` and never runs typecheck.
- **Principle:** 4 (an instrument that can disagree): the step the skill names
  as the clean-install check does not exercise the gate that broke.
- **Would a rule have caught it?** Only if enforced differently: rule 52 is
  right, but the skill's command should be `npm ci && npx prisma generate &&
  npm run validate && npm test`.

### 2026-10-22 — two docs said the entrypoint seeds the roles; the source said a migration does

- **Signal:** near miss (found while changing the entrypoint for #46)
- **What happened:** `docs/domains/seed-data.md` and a comment in
  `prisma/seed/coverage.ts` said the container entrypoint seeds the system
  roles. The entrypoint runs `migrate deploy` and then `next start`; the roles
  are inserted by migration `20260806160000_role_and_role_permission` and
  reconciled at boot by `src/instrumentation.ts`. #46 corrected both.
- **Principle:** 5 (a claim is exactly as strong as its evidence), rule 56.
- **Would a rule have caught it?** Rules 19 and 56 did, once the entrypoint was
  opened. Nothing re-checks a runbook's claim when the file it describes
  changes.

### 2026-10-24 — a search across env files printed a database URL into the transcript

- **Signal:** near miss
- **What happened:** a `grep` for where a connection setting is read matched a
  local env file and printed the start of its `DATABASE_URL`, part of the
  password included, into the session transcript. Local Docker database only,
  no deployment's credential; disclosed to the owner at the time.
- **Principle:** `NEW`: no principle covers what tool output exposes.
- **Would a rule have caught it?** No. The habit that prevents it is
  `grep -l` (file names only) or printing only the key (`cut -d= -f1`) when the
  search can reach an env file.

### 2026-10-27 — the rules improver's trigger cannot fire in this repository

- **Signal:** near miss (own audit, asked to run the learning routines)
- **What happened:** `.claude/hooks/rules-improver-check.sh` counts commits whose
  subject starts with `fix` or `revert`, plus ledger entries dated after
  `.claude/.rules-last-run` (2026-10-02). Since the fresh repository
  (2026-10-07) every commit on main is a squash merge titled in prose ("The CVE
  gate is green again: …"). Of the 31 commits since the stamp none starts with
  either word, though several are fixes (#38, #45, #46), and the ledger's last
  entry before today was 2026-10-01. So at every session start for three weeks
  the hook counted 0 against a threshold of 8 and, below threshold, printed
  nothing. Silence read as "nothing to learn".
- **Principle:** 4 (an instrument that can disagree), and rule 65's "prove the
  tripwire in both directions": the count was right for the old history's
  `fix:` subjects and was never re-proven when the commit style changed.
- **Would a rule have caught it?** Only if enforced differently: the signal has
  to come from something this repository still writes (merged PRs whose head
  branch starts `fix/`, `sec/` or `revert/`, or the ledger alone), and a count
  of zero on both inputs should be reported rather than read as quiet.

### 2026-10-27 — eight PRs took eight serial CI cycles over three days to land

- **Signal:** process observation
- **What happened:** main requires branches to be up to date and has no merge
  queue, so each merge put every other PR behind, and each needed an update and
  a full CI run in turn (#45, #40, #41, #39, #46, #44, #49, #50). Each merge
  needed a human nudge, because the app's CI monitor wakes a session on a
  failure but not on a merge. Meanwhile Dependabot closed and reopened its
  grouped bump twice (#42, then #48, then #50) as the train landed some of its
  packages.
- **Principle:** not a rules problem.
- **Would a rule have caught it?** No. Recorded so the next train knows the
  cost. A merge queue would remove it; that is a ruleset decision for the owner.

### 2026-10-27 — Dependabot's update job failed 15 times on main and nobody saw

- **Signal:** near miss (found by the 2026-10-27 improver pass reading CI failures)
- **What happened:** since 2026-10-07, 15 of 42 "Dependabot Updates" runs on
  main failed. The latest says `npm error Override for postcss@8.5.31 conflicts
  with direct dependency` (EOVERRIDE): `app/package.json` declares `postcss`
  both as a devDependency and as an override, so a bump of the direct one
  breaks the override and the update is dropped. No PR, check or session start
  surfaces a failed Dependabot job, so it failed into a log.
- **Principle:** 4 (an instrument that can disagree) and rule 65's third part:
  the job runs unattended, but its failure reaches no one. It is the fourth
  instance found 2026-10-27, with the improver trigger, the warn-only weekly
  Trivy job and `ci.yml`'s missing push trigger (#39).
- **Would a rule have caught it?** Only if enforced differently: rule 65 asks
  for a gate that runs unattended, not for its failure to reach someone.
  Proposed for the next pass (`ROADMAP.md`, "Learning loop", item 5).

### 2026-11-05 — three PRs' CodeQL checks passed while 11 high alerts landed on main

- **Signal:** improver pass, reading #89 and the code-scanning API
- **What happened:** #89 found 17 high CodeQL alerts open on main. Six dated from
  2026-10-07 with no recorded state (rule 48). Three of those six were real (#17,
  #21, #24), and of the three only #17 was in the roadmap. The other eleven
  arrived with every gate green. The scan of #68's merge went from 6 results to
  15, while #68's own CodeQL check read "No new alerts in code changed by this
  pull request"; `git blame` puts all nine flagged lines in the repository's first
  commit. #75 and #85 each added one more with the same check green, and those two
  lines are ones the PRs did change, so "only changed code" doesn't fully explain
  it. Why they passed isn't known. All eleven were false positives, dismissed with
  reasons on 2026-11-03. Nobody was told about them for up to four days, or about
  the older six for 27. `docs/CI-OPERATIONS.md` said the gate refuses "an alert the
  pull request adds".
- **Principle:** 5 for that sentence; rule 48 and rule 65's third part for the
  rest.
- **Would a rule have caught it?** Only if enforced differently: rule 48 says every
  finding ends in a state, and nothing brought the finding to anyone. The
  2026-11-05 pass sharpened rule 65, and the session-start report now counts open
  alerts.

### 2026-11-05 — Dependabot's job is still failing, and its last run reads green

- **Signal:** CI failure, runs 41460112540 and 41314489881
- **What happened:** 16 of 42 "Dependabot Updates" runs on main have failed since
  2026-10-07 (API count today; the 2026-10-27 entry said 15 of 42). On 2026-11-02
  the npm job failed with EOVERRIDE on `nodemailer@10.3.1` and `postcss@8.5.32`, so
  neither update can land, and the docker and GitHub Actions jobs passed beside it.
  The workflow's latest conclusion therefore reads success. `ROADMAP.md`, "Learning
  loop", item 4 is still open.
- **Principle:** rule 65's third part.
- **Would a rule have caught it?** Only if enforced differently. A check of "the
  latest run" would have read green too, so the session-start report reads dynamic
  workflows as a count over a week.

### 2026-11-05 — a SessionStart hook's stderr reaches no session

- **Signal:** near miss (improver pass)
- **What happened:** `session-start-check.sh` wrote everything to stderr. In all 23
  transcripts of the last 30 days, that hook's record has `stderr` filled and the
  delivered `content` empty, while `rules-improver-check.sh`, on stdout, is
  delivered. So the ORIENT checklist the hook exists to surface has reached no
  session, and neither would rule 54's expired-suppression warning. No suppression
  has expired since, so that warning has missed nothing yet. The improver's banner
  did arrive, and this pass ran because of it.
- **Principle:** 4 (an instrument that can disagree), rule 65.
- **Would a rule have caught it?** Only if enforced differently. The warning and
  the gate report now go to stdout. ORIENT stays on stderr: moving it adds about 30
  lines to every session's context, so that is left to the next pass to weigh.

### 2026-11-05 — pre-commit's failure-log block can't fire

- **Signal:** near miss (improver pass)
- **What happened:** `pre-commit-check.sh` hard-blocks a commit whose message
  carries `fix(` or `fix:` unless `post-failure/SKILL.md` changed in the last hour.
  None of the 44 commit messages on main since 2026-10-27 matches its pattern. The
  post-failure log's last entry is 2026-10-15, and this ledger had no entry between
  2026-10-27 and today, across ten fix PRs. #52 moved the improver's trigger off
  the same dead commit style and didn't sweep this sibling (rule 49). The block
  also reads a file's mtime, which in a fresh worktree is the checkout's time, so
  it would pass for a worktree's first hour anyway. `docs/FRAMEWORK.md` §7 still
  describes it as live.
- **Principle:** 3 (a guard on one path is no guard) and 4.
- **Would a rule have caught it?** Only if enforced differently: key it on the
  branch (`fix/`, `security/`, `sec/`, `revert/`) and the branch's own diff, or
  retire it. This pass found plenty in PR bodies without it, so the ledger's
  silence cost less than it looks. Proposed for the next pass.

### 2026-11-05 — the improver's stamp lives in each checkout

- **Signal:** near miss (improver pass)
- **What happened:** `.claude/.rules-last-run` is gitignored, and this pass's
  worktree held a copy of the main checkout's, made when the worktree was created.
  The skill's `date > .claude/.rules-last-run` stamps that copy, so a pass run in a
  worktree doesn't reach the main checkout, and new sessions keep counting from the
  old date.
- **Principle:** 6 (one home per fact).
- **Would a rule have caught it?** No. The skill or the hook should resolve the
  main checkout (`git rev-parse --git-common-dir`). Proposed for the next pass.

### 2026-11-05 — a screen and its route disagree, and no gate can see it

- **Signal:** fix PR #90, and fixes riding inside #76, #77, #78, #80 and #94
  (improver pass)
- **What happened:** in ten days, these turned up by accident, while reading code
  or checking something else in a browser:
  - #78: three service lookup routes answered a bare list where four screens read
    `{ types }`, `{ statuses }` or `{ priorities }`, so no case could be opened from
    the new-case form. `/api/staff` answers a bare list and four more screens read
    `.staff`, so they listed nobody.
  - #90: two customer searches read `customers` from `{ data, totalPages }` and
    never showed a match. The house call form's address picker calls a GET its route
    doesn't have (recorded, not fixed).
  - #77: the customer edit form called a PUT its route didn't answer, so no name,
    email or phone could be changed.
  - #76: the product list's Edit saved every field on the form, and the list never
    sent two of them, so an edit cleared them.
  - #94: the product form's Print button sent a blank template and got a 400.
  - #80: a vendor row opened a page that doesn't exist.

  All of it compiled. A REST answer reaches a screen as `any`, and a generic only
  asserts: `SalesGoalsView` reads `/api/staff` as `.get<{ staff: StaffOption[] }>`
  while the route answers a bare list. At least eleven reads in nine files still
  guess between shapes (`res.data.staff || res.data`), which is how #90's order
  page failed.
- **Principle:** 6 (one home per fact), rule 7.
- **Would a rule have caught it?** Only if enforced differently: rule 7's "contract
  drift is a compile error" holds only where a shared contract file exists. A rule
  65 tripwire could check that every client call resolves to a route and a method it
  answers; keys read from an answer are harder. That is a build, not a text change,
  so the 2026-11-05 pass proposed it as its own session.

### 2026-11-05 — the rest of the pass's evidence, not rules problems

- **Signal:** fix PRs and CI failures since 2026-10-27
- **What happened:**
  - #55, #56, #61: a guard or writer on some paths and not others (principle 3), in
    code that predates the rule. Found by audit and fixed with one shared function,
    as rules 42 and 49 ask; #55 also added a tripwire (rule 65).
  - #59: the seed printed `balanced=` from totals taken after the plug (principle
    4). It is a gate now.
  - #64: two columns answered one question (principle 6), found when the feature
    was built.
  - #70: `api500Bodies.test.ts` sees only inline bodies, so the shared helper got
    past it. The helper is fixed, and the roadmap holds about 25 local-variable
    sites with the tripwire step named.
  - #63: a line total read as a unit price.
  - #74: a seed read UTC dates where the journal reads the business day. CI's smoke
    job caught it the morning the clocks went back.
  - CI: a merge left a statement open in `db-guards.sql` on #92's branch, and #93
    reports the same conflict on its closing line. `errorRecorder` (on #51) and
    `idleLogoff` (on #83) each failed one test once; whether they are flaky wasn't
    checked. The Markdown job failed once on a 503 from the SheetJS CDN (#59's
    branch).
- **Principle:** as listed.
- **Would a rule have caught it?** The rules were right in each; no change.

### 2026-11-05 — guards that fired, for the next retirement argument

- **Signal:** tripwire fired
- **What happened:** between 2026-10-27 and today:
  - the CVE gate, for `qs` (#54), `deepmerge` (#57), `re2js` (#64) and
    `follow-redirects`, `glob` and `minimatch` (#73);
  - CI's smoke job, on the clock change (#74);
  - `dbGuardsCoverage`, a CHECK missing from `db-guards.sql` (#68);
  - `clientDataTripwire`, real names in a working copy with nothing committed (#96);
  - the seed check, dotenv lines in generated SQL (#80);
  - the pre-push hook, an unformatted paragraph (#86).
- **Principle:** 3, 4 and 10.
- **Would a rule have caught it?** Yes, and each did: rules 55 and 65.

### 2026-11-05 — a test's `git init` set core.bare in the shared .git/config during a pre-push

- **Signal:** user-visible breakage from this pass's own work, caught by the
  pre-push hook failing and `git status` then refusing
- **What happened:** the first version of `sessionStartHook.test.ts` ran `git init`
  in a temp directory. Under a git hook the environment carries `GIT_DIR`, and from
  a linked worktree it points at `.git/worktrees/<name>`. `git init` took that
  repository as its target, guessed "bare" because the path doesn't end in `/.git`,
  and wrote `core.bare = true` to the shared `.git/config`. From 14:04:06 to
  14:05:42, git refused work-tree commands in the main checkout and all nine other
  worktrees ("this operation must be run in a work tree"). The test had passed on
  every run outside the hook. Setting the value back to `false` restored all ten.
  A scratch linked worktree reproduced it afterwards, false to true, with the same
  test failing. The test now uses a stub `git`, and no real git runs in that file.
- **Principle:** 3 (a guard on one path is no guard): rule 59's guards keep tests
  out of the wrong database, and nothing keeps them out of the surrounding
  repository. Also 4: a test run outside the hook is not the run the hook makes.
- **Would a rule have caught it?** Only if enforced differently:
  `jest.no-database.setup.ts` removes `*DATABASE_URL` from the unit project (#225),
  and removing `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` there would close this
  for every test. Proposed for the next pass.

### 2026-11-06 — the screen-to-route tripwire's first run found dead screens, and its reader had two bugs of its own

- **Signal:** tripwire fired, on its first run; near miss in the reader, caught by a second instrument
- **What happened:** `__tests__/clientApiRoutes.test.ts` reads every REST call on a
  screen against the route file it reaches. The known bug (the house call form's GET)
  failed it, and so did a PUT in a modal nothing renders. A one-off check of the
  manifest's rows then found the first version wrong: it filed
  `/items/${id}/${action}` as "a runtime value picks among routes" when no route is
  that deep, and that would have put a dead call in the manifest with a reason. Every
  action button on the consignment item page got a 404. The reader also read
  `if (req.method !== "GET" && locked)` as "this route answers GET". Comparing the
  reader's methods with each route's own `Allow` declaration showed that one, and
  also a route whose `Allow` claims a GET it doesn't have. Both reader bugs are fixed
  and have tests; the `Allow` comparison was a one-off and doesn't ship.
- **Principle:** 4 (a tripwire only ever seen passing is not evidence: its manifest
  was the part nobody had checked) and 5 (a row's reason is a claim).
- **Would a rule have caught it?** Rule 7 only where a shared contract exists. The
  path and method half is enforced now. **The keys half is still open:** nothing checks
  which keys a screen reads from an answer, or sends. Measured 2026-11-06, before this
  PR's fixes: 135 `axios.get<T>` generics that assert and check nothing; 195 key reads
  on axios GETs, 105 against an answer readable from source, 3 of them wrong, and that
  count missed `.zones` because the route maps its rows first. Reads that accept two
  shapes (`res.data.staff || res.data`): 17 in 15 files. Of the screens opened by hand
  for other reasons, all three had key or body errors: the house call form, the
  consignment item page and the delivery zones page. The last was unusable, and each
  fix there exposed the next. Typed answers shared by route and screen would close it
  (rule 7), which is a build of its own.

### 2026-11-10 — rule 33's own filter counted a replaced line twice

- **Signal:** near miss, found reading report filters while building GAP-34 (#108).
- **What happened:** rule 33 names `lineItemStatus: { not: "CANCELLED" }`, and 43 files
  used it, with a tripwire requiring that exact text. Replacing a line leaves the old one
  REPLACED with its price, so every one of those totals counted a replaced line and its
  replacement: the order screen, the reports, commission, the books, customer lifetime
  spend. `COUNTED_LINE_STATUSES` had said since 2026-10-15 that replaced lines are out,
  and `computeBalance` used it, so the balance was right while the totals beside it were
  not. No local database had a replaced line yet. Fixed with one shared filter
  (`COUNTED_LINE_FILTER`, `countedLineSql`), and the tripwire now fails on the old text.
- **Principle:** 6 (one home per fact: the counted set had a home, but the rule's text and
  its tripwire were a second, older one) and 2 (an aggregate must declare its population).
- **Would a rule have caught it?** Only if enforced differently. The tripwire checked the
  literal the rule printed, so it enforced the copy rather than the fact. **Proposal for the
  improver:** have rule 33 cite `COUNTED_LINE_FILTER` and `countedLineSql` rather than a
  literal, so the rule and the code share one spelling.

### 2026-11-18 — improver pass: rule 33's text now names the shared filter

- **Signal:** the session-start report (9 signals over a threshold of 8 since
  2026-11-06), read together with a health audit run the same day.
- **Window:** 8 fix-branch PRs since 2026-11-06 (#104, #107, #112, #116, #117,
  #119, #121, #122) and the 2026-11-10 ledger entry. This pass read the titles,
  the 2026-11-10 entry and the audit's per-PR findings; it did not re-read every
  diff.
- **Verdicts:**
  - #112 and the 2026-11-10 entry: **known mode, weak wording** (principles 2 and
    6). Rule 33 printed the literal that double-counts a replaced line, and two
    skills and two runbooks repeated it. Changed in this PR: rule 33 names
    `COUNTED_ITEM_LINE`, `COUNTED_LINE_FILTER`, `countedItemLineSql` and
    `countedLineSql`, the copies follow, and `countedLineFilter.test.ts` fails
    when the rule stops naming them, when a named one stops being an export, or
    when a rule, skill or runbook prints the old filter again. Seen failing on the
    old CLAUDE.md (2 tests) and the old pre-commit skill (1).
  - #116: the same shape found on the order screens a day later; covered by the
    change above and by the source tripwire `#112` added.
  - #107, #117, #119 (money moving once, the gift-card ledger, payment races) and
    #121 (several app processes): **not a rules problem**. Each built behaviour
    that did not exist yet; principles 3 and 8 already name the shapes.
  - #122 (password and PIN hashes leaving the server in an export): **not a rules
    problem** in this pass; principle 3's "enumerate the set" covers it and the PR
    added an allowlist. Worth watching for a second instance.
  - #104 (overrides): rule 53 held; the fix followed it.
- **Also found, for a later pass (one change per PR):**
  - **Known mode, wrong layer:** the pre-PR and pre-commit hooks did not match
    `GH_TOKEN=… gh pr create` or `git -C … commit`, so their gates were skipped
    for some sessions. Fixed with a matcher test in goetchstone/holt#127.
  - **Known mode, wrong layer:** first-draft tests that could not fail, caught
    only by review (#120, #121, #122). Rule 12 and pre-pr item 10 say a test
    must fail before the fix; nothing makes the author show it. Candidate:
    a pre-pr item asking for the mutation (remove the fix, watch it fail) in the
    PR body, then a hook if that is skipped.
  - The pre-commit hook's `fix(` block still cannot fire on prose titles, and
    `FRAMEWORK.md:194` still says it hard-blocks.
  - `CLAUDE.md`'s "203 files cite rules" and "rule 33 cited 65 times" are stale.
  - The five contested rule numbers in `RULE-PROVENANCE.md` still await the owner.

### 2026-11-21 — improver pass: principle 3 says which set to enumerate

- **Signal:** the session-start report (8 fix-branch PRs merged since 2026-11-18,
  threshold 8).
- **Window:** the fix-branch PRs merged since 2026-11-18 (#127, #129, #130, #132,
  #134, #135, #136, #138), the fix PRs still open (#139, #140, #141), and three
  observations from the session running the merge train. Readers went through
  each PR's body and diff, a judge re-checked their load-bearing claims against
  source, and three skeptics (the bar, redundancy, cost and accuracy) each failed
  to refute the change and corrected it.
- **Verdicts:**
  - **Weak wording, changed in this PR:** #136 and #129 (principle 3). USE-02
    guarded the paths that write the role column; setting a member's password and
    editing a role's grants confer the same power behind the same key.
    `git grep -l '"staff.manage"' fe7df738^ -- app/src/pages/api app/src/server/trpc`
    lists 7 files, and 2 of them import `roleAssignment`. The REST authorization
    tripwires walked `src/pages/api`, so five tRPC reads any signed-in user could
    call sat beside gated screens (#129). Rule 42 already says "every mutation
    path that needs it", but USE-02's author cited principle 3 and still read
    "mutation paths" as the paths that write the guarded column, so the principle
    now says what decides membership. Pre-pr item 6 asks for the property, the
    command, and each listed member's classification.
  - **Rule 45, the trace's population (#127):** the trace listed
    `validateTagCopies`' server callers and never the screens that post to the
    batch route, and receiving more than 10 of one product prints none of its
    tags (the fix is in #140, open). Pre-pr item 4 now counts a changed route's
    screens as its dependents.
  - **Wrong layer:** #134's coverage floors, the overrides audit and the hook
    environment (#135), and the shared test database's lock; each has its own
    entry below. #129 and #140 (open) also moved their own enforcement onto tRPC.
  - **Held until it merges:** #139 (principle 6, one decision computed twice),
    whose exposure is still on main.
  - **Not a rules problem:** #130, #132, #138, #141 (open), CodeQL's file-race
    finding on #139, and the merge train's cost.
  - **#122**, which the 2026-11-18 pass asked to watch for a second instance, is
    a related but different shape: an exact-name blocklist (principle 8). It is
    not counted here.
- **The change is persuasive (the principle's text and a skill), with no
  tripwire.** It was checked by replaying the enumeration it asks for at each
  incident's pre-fix commit. The narrow set each PR used lists only covered
  members, and the property-defined set lists the ones it missed:
  - #136 at `fe7df738^`: 7 files behind `staff.manage`, 3 of them the ones #136
    closed.
  - #127 at `da22009c`: `ReceivePOView.tsx:199` and `TagsToChangePanel.tsx:156`
    post to `/api/print-label/batch`.
  - #129 at `b5a0b96c^`: `reports.ts:426` and `:550` are `protectedProcedure`,
    commented "visible to any signed-in user".

  The replay shows the wider search finds them, not that the text makes anyone
  run it (rule 58).
- **2026-11-18 leftovers:** the hook matchers are closed (#127, and #135 fixed
  the hook's root). Still open: a pre-pr item asking for the mutation in the PR
  body; the pre-commit `fix(` block that cannot fire on prose titles while
  `FRAMEWORK.md:194` says it hard-blocks; CLAUDE.md's stale citation counts
  (about 428 files cite a rule now, and rule 33 is cited about 120 times in 76
  files); the five contested numbers.

### 2026-11-21 — three gates check one direction, or fail into a log

- **Signal:** fix PRs #134, #135 and #132.
- **What happened:** the coverage floors in `test-coverage.sh`, measured
  2026-05-01, sat about 15 points under measured coverage on three metrics until
  #134 ratcheted them, because nothing fails when coverage pulls away from its
  floor; the ratchet is still a manual step. `audit-overrides.mjs` checks only
  that an exact pin has an entry: a `pinnedTo` of 2.18.1 sat beside 2.18.2 in
  `package.json`, a passed review date went unread, and three blanket overrides
  that break rule 53 sat in the same block until #135. osv-scanner's "unused
  ignores" warning names dead suppressions only in its log (#132).
- **Principle:** rule 65 (a check fails in both directions, and its failure
  reaches someone); rules 53 and 54.
- **Would a rule have caught it?** Only if enforced differently: a headroom check
  in `test-coverage.sh`, a `pinnedTo` and review-date check in
  `audit-overrides.mjs`, and a CVE job that fails on unused ignores. Each is a
  tripwire, not a text change.

### 2026-11-21 — the hook environment leaked into a test again

- **Signal:** a pre-push unit run failed during #135.
- **What happened:** `prePrCheckRoot.test.ts` inherited `GIT_DIR` under pre-push
  and failed; #135 fixed that one file. The 2026-11-05 entry proposed removing
  `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` for every unit test in
  `jest.no-database.setup.ts`, and that was never applied. #135 also stopped
  `pre-pr-check.sh` taking its root from its own path, while
  `pre-commit-check.sh:25` still does.
- **Principle:** 3, and rule 49 (sweep the shape).
- **Would a rule have caught it?** Only if enforced differently: remove the `GIT_*`
  variables in `app/jest.no-database.setup.ts`, beside the `*DATABASE_URL`
  removal already there. This second incident confirms the 2026-11-05 proposal.

### 2026-11-21 — the shared test database's lock lives outside the repo

- **Signal:** near miss: two integration runs overlapped on `fbc_test_db`.
- **What happened:** one integration run at a time is a convention kept in a
  personal note and in scratch scripts. `run-integration-tests.sh`,
  `test-coverage.sh` and `jest.integration.setup.ts` take no lock. A lock judged
  stale was removed by hand while its run was still going, and two integration
  files failed; the rerun passed. The fix, a lock that records its owner and
  releases only its own, went into scratch scripts again.
- **Principle:** 3 (rule 42: one shared guard on every path), for the database
  rule 59 names.
- **Would a rule have caught it?** Only if enforced differently: an owner-aware
  lock in the integration setup every run goes through.

### 2026-11-21 — the rest of the pass's evidence, not rules problems

- **Signal:** #130, #132, #138, #141, CodeQL on #139, the merge train.
- **What happened:**
  - #130: CodeQL did not see a bound that was checked but not returned, and
    main's post-merge analysis kept alert 65 open until the bounded value was
    returned.
  - #132: an upstream advisory, handled by a rule-55 sweep with a path-scoped
    override verified on `npm ci`.
  - #138: a disclosed, tracked CSP weakness, delivered, plus an embed conflict
    found by review; embeds in a real browser are still unverified.
  - #141 (open): the fuzz could not reach regexes over text joined from many
    lines, or numbers just short of overflow; the rebuilt properties failed
    against the old parsers.
  - CodeQL's file-system-race finding failed #139's check, and the fix landed in
    the same PR.
  - The merge train still costs every waiting PR one update and one CI run per
    merge (2026-10-27).
- **Principle:** 4, 10, 48 and 50 held.
- **Would a rule have caught it?** No: the rules held, or the cause was outside
  them (tool behaviour, an upstream advisory, the ruleset).

### 2026-11-21 — guards that fired, for the next retirement argument

- **Signal:** gates that caught something in this window.
- **What happened:**
  - The browser sweep (#133) found the Leads board's 500 and the owner-only
    commission screens, and put two Owner refusals on its ratchet. The role-list
    sweep (#142, open) fixes them.
  - The coverage floors #134 ratcheted failed the role-list branch until its
    page tests stopped counting client views they never ran.
  - CodeQL failed #139's check on a test walker's file-system race.
- **Principle:** rule 65 (a manifest and a tripwire); 4.
- **Would a rule have caught it?** Yes: these are the rules' own gates firing.

### 2026-12-10 — an outside review read stale comments as fact

- **Signal:** outside review of `schema.prisma`, checked against the code.
- **What happened:** Of seven findings, two rested on comments that had gone
  false. The schema said "334 of 335 API routes still gate on the enum"; two did,
  frozen by `apiRolePermissionRatchet.test.ts`. `CommissionCountsWhen` said
  DELIVERED was "NOT YET IMPLEMENTED"; it was built when `SalesOrder.deliveredAt`
  landed, while COLLECTED, really unbuilt, was silently counted as WRITTEN. The
  Organization header still described a shared-database SaaS build that
  DECISIONS #1 rejects, and the review's multi-tenancy finding was built on it.
  A sweep then found about 260 comment lines carrying counts, "not yet", dated
  history or planning labels.
- **Principle:** 6 (one home per fact): a comment that copies a count or a state
  is a second home, wrong in whichever direction nobody looked. Also 5.
- **Would a rule have caught it?** Only if enforced differently: nothing checked
  comment text. `__tests__/commentDrift.test.ts` now flags the shapes that rot;
  the rule text is proposed through `improve-rules`.

### 2026-12-11 — an outside review found what diff-scoped gates cannot see

- **Signal:** three outside reviews in two days (the schema, the architecture
  doc, the payment code), each checked against the code.
- **What happened:** The payment review named two import cycles, `as any` on
  enum writes, and money kept in JavaScript numbers. Checking it found more
  than it said: 40 local copies of `round2` and 104 inline
  `Math.round(n * 100) / 100`, beside a `lib/money.ts` whose header said it had
  ended them. All of them took 1.005 to 1.00 where Postgres stores 1.01, and
  `__tests__/money.test.ts` asserted the 1.00, with a comment explaining the
  float artifact as expected. Earlier the same day, `runbookPaths.test.ts`
  scanned `docs/domains` while the stale paths were in `ARCHITECTURE.md`.
- **Why our gates missed it:** each one reads a diff or a set someone listed
  after an incident. Every copy of `round2` looked harmless in its own diff; no
  incident ever named "rounding helpers" as a set; lint is warn-only, so a new
  `any` adds one warning to 894 nobody reads; and a test written by reading the
  code agreed with the code. Debt that sits in untouched files and causes no
  visible incident is invisible to every gate here.
- **Principle:** 6 (one home per fact) had no tripwire behind its stated home;
  4 (an instrument that can disagree): the test pinned the implementation, not
  Postgres; 3: a check's scope set by directory, not by what makes a file matter.
- **Would a rule have caught it?** Rule 65 would have, had anyone listed the
  set. Now `__tests__/roundingHome.test.ts` and `__tests__/importCycles.test.ts`
  hold it. Candidate for `improve-rules`: a stated home (a file that says it is
  the one place for X) gets a tripwire in the same PR, and a periodic
  whole-tree review, since each outside review found in a day what diff review
  had not.

### 2026-12-11 — a whole-repo review: code older than the rules, and claims nobody re-read

- **Signal:** outside review of the whole repo, checked against the code; owner
  correction ("lets stop writing essays").
- **What happened:** `lib/upboard.ts` predated the rules: no transaction, boards
  keyed by store-name text, logic in routes, `any`. Its runbook already called
  the race a "concurrency caveat" and its tests "not yet written", and said an
  expired shift closes at 9 hours while the code closed it at the read. Two
  pickup screens changed a return's status in two requests from the browser.
  The NOTICE and README offered a commercial licence and a Premium tier the
  owner had ruled out; that decision was in agent memory, not DECISIONS.
  CONTRIBUTING and OPERATIONS described an older app. "For now" comments
  survived the rule-67 sweep. The owner called long incident-history comments
  essays. And on #185 I reported lint warnings fixed that the lint run still
  showed.
- **Principle:** 9 (a runbook's "known gap" is a verbal promise, rule 50);
  6 (a decision with no home in the repo); 3 (a two-request change guards one
  path); 5 (my lint claim).
- **Would a rule have caught it?** Only if enforced differently.
  `commentDrift.test.ts` now has a "for now" shape, proven both ways.
  Candidates for `improve-rules`: a runbook "gap", "caveat" or "not yet" line
  must point at a ROADMAP item (a tripwire over `docs/domains`); an owner
  decision goes in DECISIONS the session it is made; rule 67's "fewest words"
  gets a measure; and a periodic whole-tree review, the second time that has
  come up.

### 2026-12-12 — help written against the code found what testing hadn't

- **Signal:** an agent writing the daily-flow help read each screen against
  its API; a review of the agents' work.
- **What happened:** writing the help surfaced stuck returns (a drop-off was
  in no queue tab; a page-marked or driver pickup was offered Inspect, which
  the server refused), an Add Item button that started a new quote, a dead
  Return to Vendor button, and a special-order PO costed at the whole line's
  cost per piece. Separately, a new refusal test passed for a role without
  the key: with no admin in the database the first-run pass lets everyone
  in, so a 403 assertion in such a test can never fail.
- **Principle:** 4 (an instrument that could not disagree); 3 (the screen
  refused negative lines, the routes did not).
- **Would a rule have caught it?** Partly. Several gate tests already say
  "an admin exists, so the safeguard is off"; nothing enforces it. Candidate
  for `improve-rules`: a tripwire that an integration file asserting 403
  creates an active privileged staff member. Writing help against the code
  is a cheap audit worth repeating per area.

### 2026-12-15 — Dependabot offered a version inside a repository-only advisory

- **Signal:** the dependency sweep that replaced #189–#191 (#193).
- **What happened:** #191 moved nodemailer to 10.6.6. Two days earlier nodemailer had published two advisories on its
  own repository (one high: `addressparser` sends mail to a different domain than validators read), both affecting
  10.6.6 and fixed in 10.6.7. Neither GitHub's database nor OSV listed them yet, so Dependabot, osv-scanner and the
  pre-push scan all passed 10.6.6. The sweep took 10.6.7 only because an agent memory said to check the repository's
  own advisories.
- **Principle:** 10 (own the version state you depend on); 4 (the scanners could not disagree about an advisory they
  hadn't ingested).
- **Would a rule have caught it?** Only if enforced differently. The lesson lives in one agent's memory; the
  `dependency-sweep` skill doesn't say to check `gh api repos/<owner>/<repo>/security-advisories` for packages whose
  maintainers publish there first (nodemailer and axios have). Candidate: a step in the skill.

### 2026-12-15 — a base-image digest bump moved the Postgres client major

- **Signal:** verifying Dependabot's `node:24-alpine` digest bump (#188) locally.
- **What happened:** the new digest moved Alpine from 3.24.4 to 3.25.0, and the Dockerfile's unpinned
  `apk add postgresql-client` went from 18.7 to 19.0 against a 17.9 server. The in-app backup and restore use those
  tools. Nothing in the PR said so: the diff is three digests, and PR CI never builds the image. A backup and restore
  round trip through 19.0 came back identical, so no harm this time.
- **Principle:** 10 (a dependency that resolves at build time is version state nobody owns).
- **Would a rule have caught it?** No check compares the image's client major with the server's. Candidates: pin the
  client's major in the Dockerfile, or a check in the weekly image job. Tracked in ROADMAP.

### 2026-12-15 — the first CodeQL fix could only be judged by CI

- **Signal:** CodeQL on #187 (alerts 72, then 73).
- **What happened:** `js/unvalidated-dynamic-method-call` on the up-board's action dispatch. The first fix (a Map plus
  a function check) still failed: the check sat outside the transaction callback that made the call, and CodeQL's
  guard does not carry into a closure. No CodeQL runs locally, so each attempt cost a full CI run. The second fix looks
  the handler up by a constant name found in the fixed list, so no request text is ever used as a key.
- **Principle:** 4.
- **Would a rule have caught it?** Not a rules problem. The durable lesson is the shape: dispatch by a constant found
  in a fixed list, not by the request's string, and judge a CodeQL fix only by CodeQL.

### 2026-12-15 — a local commit never reached its PR

- **Signal:** branch cleanup after the merge train.
- **What happened:** `fix/customer-ledger-locking` held a commit (`587fb6cf`, an error-recorder test hardening) made
  on 2026-11-27 before #163 merged, but the PR's head was an earlier merge commit, so it never shipped. It was found
  only because the branch was checked against its PR before deletion.
- **Principle:** 9 (nothing leaves the session unaddressed).
- **Would a rule have caught it?** Yes, cheaply: enabling auto-merge with `--match-head-commit $(git rev-parse HEAD)`
  refuses when the local branch is ahead of the PR. The merge train of 2026-12-15 did this; nothing makes it the
  practice. Candidate: the merge step of `pre-pr` or the merge-train notes.

### 2026-12-15 — guards and checks that fired

- The client-API tripwire (`clientApiRoutes.test.ts`) refused #195's first shape twice: once for a new file naming an
  `/api` path it didn't scan, once for URLs built wholly inside a helper, which it can't read. The fix kept the path
  literal at each call site.
- The tRPC group's own comment predicted #190: Dependabot moved client and server without `@trpc/react-query`, and
  CI failed with ERESOLVE in that PR alone, as designed.
- A pinned-Trivy scan of main's image reported 10 findings and #188's reported 0, so the weekly job's tool can
  disagree.

### 2026-12-15 — improver pass: a check holds only under the lock of the write it decides

- **Signal:** the session-start report (22 signals since 2026-11-21: 18 fix PRs and 4 ledger entries).
- **Window:** the fix-branch PRs the 2026-11-21 pass didn't read (#142, #147, #148, #149, #155, #161, #162, #163,
  #182, #183, #184, #187), the ledger from 2026-12-10, failed CI runs since 2026-11-21, and guards that fired.
- **New failure mode, changed in this PR:** principle 12, rule 68. #161, #162, #163 and #148 each fixed a read that
  decided a write but was made before the write's lock. Replayed at each pre-fix commit, the guard was one shared
  function on every path, so rule 42 held, and the read still came before the lock. New code repeats it: #136,
  under these rules, judged a password change in one statement and wrote it in another, and three days later #148
  locked the member's row and judged under the lock. #187 shipped Add Item through a line number read outside its
  transaction, deferred. Enforcement is persuasive (pre-pr item 16); a source scan can't tell a read that decides
  a write from any other read.
- **Ledger candidates:**
  - **403 tests that need an active admin (2026-12-12): not as proposed.** With no admin, the first-run pass lets
    everyone in, so a 403 assertion fails loudly; that is how c11c4532 was found. The silent direction is an allow
    assertion: a role that lost its key still gets 200. No incident shows it. Measure first: count "Bootstrap
    safeguard triggered" in one integration run.
  - **`--match-head-commit` at merge (2026-12-15): wrong layer; the next candidate.** The hardening #163's body
    describes (587fb6cf) is not on main. A hook on `gh pr merge` could refuse while the local branch is ahead of
    the PR's head.
  - **Repository-only advisories in `dependency-sweep` (2026-12-15): wrong layer**, one near miss. A skill step.
  - **Postgres client major (2026-12-15)** and **a CodeQL fix only CI can judge (2026-12-15):** not rules
    problems; the first is in ROADMAP.
  - **2026-12-11's four (a stated home gets a tripwire, a periodic whole-tree review, runbook gaps point at
    ROADMAP, owner decisions go in DECISIONS the same session):** one incident each. The whole-tree review has
    come up twice; it is a cadence for the owner to set, not a rule.
- **Not rules problems:** #142 (the planned move to permission keys), #147 (next-auth links an OAuth account onto
  the signed-in session), #149 (caller found by email; now held by a ratchet), #155 (upstream image missing),
  #182 and #183 (rule 67 and the rounding home, handled in their own PRs), #184.
- **CodeQL, again:** alert 74 (high) opened on main at #187's merge while #187's check was green. It sits on
  `[lineItemId].ts:542`, unchanged since the first commit; #187 changed the lines below it. The PR's analyses
  report 0 results on a tree where main's report 14, so a PR's check shows only alerts on lines it changed. That
  explains #68 in the 2026-11-05 entry. The session-start report raised it within hours, so rule 65's third part
  held. Alert 74 still needs a state (rule 48).
- **Guards that fired:** `signInFactWriters` failed #147 in CI on the writer #148's manifest hadn't listed;
  `commentDrift` failed #182 on a dated comment it added; the CVE gates on main (2026-12-01, 12-07, 12-14) led to
  #172, #179 and #188; Scorecard red on main led to #155. Flakes on main (`idleLogoff`, 2026-11-25) were fixed
  where they start in #159 and #160.
- **Still open from 2026-11-21:** removing `GIT_*` in `jest.no-database.setup.ts`, an owner-aware test-database
  lock, a coverage headroom check, a `pinnedTo` and review-date check in `audit-overrides.mjs`, and failing on
  unused osv ignores.
