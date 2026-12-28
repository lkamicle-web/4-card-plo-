// variant.test.mjs — the dual-build seam's rules, held to by a test.
//
// scripts/lib/variant.mjs decides which markup, CSS and JavaScript reaches which shipped artifact.
// Every rule in it can silently drop or silently keep a block, and both failure modes ship a page
// nobody diffed. So each rule gets a test that fails when it changes — the same reason
// shell-compile.mjs was lifted out of build.mjs and given test/shell-compile.test.mjs.
//
// The load-bearing one is INERTNESS (first test below): a source with no markers must compile
// identically under every variant. That is the v3 identity constraint (V3-PLAN §0.4a) applied to
// the build, and it is what lets `--variant=lite` over today's shell reproduce today's index-lite.html.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VARIANTS, VARIANT_NAMES, stripOnlyBlocks, stripMarkedBlocks, regionManifest, regionOwners,
  danglingSymbols, VariantError,
} from '../scripts/lib/variant.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const strip = (src, v) => stripOnlyBlocks(src, v).text;
const throwsWith = (fn, re) => assert.throws(fn, (e) => e instanceof VariantError && re.test(e.message),
  `expected a VariantError matching ${re}`);

// ---------------------------------------------------------------------------
test('INERTNESS — a source with no markers is identical under every variant', () => {
  /* THE SHELL NOW CARRIES MARKERS, so the inertness claim is made where it can still be made: over
     the shell with its two `@only:full` blocks REMOVED. Until P3 this test read the shipped shell
     directly and asserted it had none — a fine precondition while the seam was unused, and a
     precondition that had to expire the moment the seam was used for the thing it was built for
     (V3-PLAN §5.3's `@inject:eq` region). What inertness actually claims is a property of the
     STRIPPER — a source with no markers survives it untouched under every variant — and that is
     what is asserted here, over the largest real source available. The shell's own two blocks are
     covered by the census test below, which pins how many there are and what they are for. */
  const shipped = readFileSync(resolve(ROOT, 'src/shell.html'), 'utf8');
  const src = stripOnlyBlocks(shipped, 'lite').text;
  assert.ok(!/@only:/.test(src), 'the stripper left a marker behind in its own output');
  const outs = VARIANT_NAMES.map((v) => strip(src, v));
  for (const o of outs) assert.equal(o, src, 'an unmarked source must survive stripping untouched');
  const census = stripOnlyBlocks(src, 'lite');
  assert.deepEqual([census.kept, census.dropped, census.blocks.length], [0, 0, 0]);
});

test("the shell's own @only blocks are the equilibrium seam and the per-variant claim (§5.3, §5.2)", () => {
  /* THE CENSUS, pinned. P3 is the first phase to use the `@only:` seam in the shipped shell, and a
     count is how "only the blocks this repository decided on" stays true: a block appearing here
     that nobody diffed is exactly what this test is for.

     P5 TAKES IT FROM TWO TO FOUR, deliberately and once. The two new ones are the per-variant
     honesty sentence (§5.2's "each artifact carries only its own claim", METHODOLOGY §0): one
     `@only:lite` block and one `@only:full` block declaring `ARTIFACT`, which is the FIRST use of
     the seam in the lite direction and the reason the census now checks both variants' block lists
     rather than one. It has to ride the seam because `model.json` is shared byte-for-byte between
     the artifacts and therefore cannot carry a per-variant string. */
  const shipped = readFileSync(resolve(ROOT, 'src/shell.html'), 'utf8');
  const lite = stripOnlyBlocks(shipped, 'lite');
  const full = stripOnlyBlocks(shipped, 'full');
  assert.equal(lite.blocks.length, 4, 'the shell carries exactly four @only blocks');
  /* Source order, which is the shell's own: the full-only equilibrium region and its window bridge
     come first (they sit with the injected script blocks near the top), then the two claim blocks
     where the page's capability flags are declared. */
  assert.deepEqual(lite.blocks.map((b) => b.variant), ['full', 'full', 'lite', 'full']);
  assert.deepEqual([lite.kept, lite.dropped], [1, 3], 'lite keeps only its own claim block');
  assert.deepEqual([full.kept, full.dropped], [3, 1], 'full keeps its claim block and the eq seam');
  /* ...and what they contain: each variant's claim sentence, then the injected region and the
     window bridge that makes it reachable from the page. The last two are refused in lite by D10's
     negative manifest, from the other side. */
  const byVariant = (bs, v) => bs.filter((b) => b.variant === v);
  assert.match(byVariant(lite.blocks, 'lite')[0].body, /ARTIFACT/);
  assert.ok(byVariant(lite.blocks, 'lite')[0].body.includes(VARIANTS.lite.claim),
    'the lite block must carry the lite claim VERBATIM — D11(b)/(f) grep the built page for it');
  const fullBlocks = byVariant(full.blocks, 'full');
  assert.match(fullBlocks[0].body, /@inject:eq/);
  assert.match(fullBlocks[1].body, /window\.EQUILIBRIUM = EQUILIBRIUM/);
  assert.ok(fullBlocks[2].body.includes(VARIANTS.full.claim),
    'the full block must carry the full claim verbatim');
  assert.ok(!/@inject:eq/.test(lite.text), 'the lite source must not even see the region marker');
  /* THE ONE-DIRECTION-EACH RULE, which is what makes D11's "and none of the others'" achievable in
     the source rather than only in the artifact: neither variant's kept text may contain the other
     variant's claim. */
  assert.ok(!lite.text.includes(VARIANTS.full.claim));
  assert.ok(!full.text.includes(VARIANTS.lite.claim));
});

test('INERTNESS holds for the degenerate inputs too', () => {
  for (const v of VARIANT_NAMES) {
    assert.equal(strip('', v), '');
    assert.equal(strip('no markers here\n', v), 'no markers here\n');
  }
});

// ---------------------------------------------------------------------------
test('a block survives in its own variant and nowhere else, in both comment syntaxes', () => {
  const html = 'a\n<!-- @only:full -->\nFULL\n<!-- @end:only -->\nb\n';
  assert.equal(strip(html, 'full'), 'a\nFULL\nb\n');
  assert.equal(strip(html, 'lite'), 'a\nb\n');

  const js = 'a\n/* @only:lite */\nLITE\n/* @end:only */\nb\n';
  assert.equal(strip(js, 'lite'), 'a\nLITE\nb\n');
  assert.equal(strip(js, 'full'), 'a\nb\n');
});

test('the markers themselves never reach the artifact, in either direction', () => {
  const html = 'x<!-- @only:full -->y<!-- @end:only -->z';
  for (const v of VARIANT_NAMES) assert.ok(!/@only:|@end:only/.test(strip(html, v)));
});

test('sibling blocks let two variants disagree about the same sentence', () => {
  // The D11 case: not one variant omitting a line, but each carrying its own.
  const html = '<p>\n<!-- @only:lite -->\nLITE CLAIM\n<!-- @end:only -->\n'
    + '<!-- @only:full -->\nFULL CLAIM\n<!-- @end:only -->\n</p>\n';
  assert.equal(strip(html, 'lite'), '<p>\nLITE CLAIM\n</p>\n');
  assert.equal(strip(html, 'full'), '<p>\nFULL CLAIM\n</p>\n');
});

test('a marker alone on its line takes the whole line, including its indentation', () => {
  const html = 'a\n    <!-- @only:full -->\n    keep\n    <!-- @end:only -->\nb\n';
  assert.equal(strip(html, 'full'), 'a\n    keep\nb\n', 'no ghost blank lines where a marker was');
  assert.equal(strip(html, 'lite'), 'a\nb\n');
});

test('a marker used inline does not eat the line it sits on', () => {
  const html = '<div><!-- @only:full -->F<!-- @end:only --></div>\n';
  assert.equal(strip(html, 'full'), '<div>F</div>\n');
  assert.equal(strip(html, 'lite'), '<div></div>\n');
});

test('several blocks in one file are each resolved independently', () => {
  const html = '1\n/* @only:full */A/* @end:only */\n2\n/* @only:lite */B/* @end:only */\n3\n'
    + '/* @only:full */C/* @end:only */\n4\n';
  assert.equal(strip(html, 'full'), '1\nA\n2\n\n3\nC\n4\n');
  assert.equal(strip(html, 'lite'), '1\n\n2\nB\n3\n\n4\n');
  const c = stripOnlyBlocks(html, 'full');
  assert.deepEqual([c.kept, c.dropped], [2, 1]);
  assert.deepEqual(c.blocks.map((b) => b.variant), ['full', 'lite', 'full']);
});

test('the census reports the bytes each side of the split costs', () => {
  const c = stripOnlyBlocks('x<!-- @only:full -->12345<!-- @end:only --><!-- @only:lite -->12<!-- @end:only -->', 'lite');
  assert.equal(c.keptBytes, 2);
  assert.equal(c.droppedBytes, 5);
});

// --- the loud failures ------------------------------------------------------
test('a mistyped variant name is fatal, with a line number', () => {
  throwsWith(() => strip('a\nb\n<!-- @only:light -->x<!-- @end:only -->', 'lite'),
    /@only:light at line 3 names no variant/);
});

test('an unclosed block is fatal, and names the line it was opened on', () => {
  throwsWith(() => strip('a\n<!-- @only:full -->\nx\n', 'lite'),
    /@only:full opened at line 2 is never closed/);
});

test('a stray close is fatal', () => {
  throwsWith(() => strip('a\n<!-- @end:only -->\n', 'lite'), /@end:only at line 2 closes nothing/);
});

test('nesting is refused, and the message says to write siblings', () => {
  throwsWith(() => strip('<!-- @only:full -->\n<!-- @only:lite -->x<!-- @end:only -->\n<!-- @end:only -->', 'lite'),
    /do not nest \(write two siblings\)/);
});

test('a marker-SHAPED token that is not a marker is fatal — the silent-no-op case', () => {
  // The dangerous typo: it looks right, it does nothing, and the block ships to both artifacts.
  throwsWith(() => strip('a\n// @only:full\nx\n// @end:only\n', 'lite'), /@only-shaped tokens but only 0 well-formed/);
  throwsWith(() => strip('a\n<!-- @only: full -->x<!-- @end:only -->', 'lite'), /@only-shaped tokens but only 1/);
});

test('an unknown variant is refused rather than defaulted', () => {
  throwsWith(() => strip('x', 'medium'), /unknown variant "medium"/);
});

// --- the region manifest, gate D10's build-time half ------------------------
test('the manifest requires every region the variant owns', () => {
  const src = '/* @inject:data */\n/* @inject:policy */\n/* @inject:taxonomy */\n';
  throwsWith(() => regionManifest(src, 'lite'), /needs @inject:engine/);
});

test('the manifest refuses a region the variant does not own, and names its owner', () => {
  const lite = VARIANTS.lite.regions.map((r) => `/* @inject:${r} */`).join('\n');
  assert.deepEqual(regionManifest(lite, 'lite'), VARIANTS.lite.regions);
  throwsWith(() => regionManifest(`${lite}\n/* @inject:eq */`, 'lite'),
    /must not contain @inject:eq — eq \(full\)/);
});

test('the full manifest accepts the eq region and lite does not own it', () => {
  const full = VARIANTS.full.regions.map((r) => `/* @inject:${r} */`).join('\n');
  assert.deepEqual(regionManifest(full, 'full'), VARIANTS.full.regions);
  assert.deepEqual(regionOwners('eq'), ['full']);
  assert.deepEqual(regionOwners('data'), ['lite', 'full']);
  assert.deepEqual(regionOwners('nonsense'), []);
});

// --- the variant table itself ----------------------------------------------
test('Full is the homepage and Lite has its own offline file', () => {
  assert.equal(VARIANTS.lite.out, 'index-lite.html');
  assert.equal(VARIANTS.full.out, 'index.html');
});

test('lite is a subset of full, region for region — full = lite + its own payload (§5.2)', () => {
  for (const r of VARIANTS.lite.regions) assert.ok(VARIANTS.full.regions.includes(r), r);
  assert.deepEqual(VARIANTS.full.regions.filter((r) => !VARIANTS.lite.regions.includes(r)), ['eq']);
});

test('lite carries the METHODOLOGY §9.11 budgets, and full\'s are D9\'s — set from a measurement', () => {
  /* THE APP CEILING WAS RAISED AT P3, AND THE RAISE IS PINNED HERE BECAUSE IT MUST BE A DECISION.
     `app` 360 -> 388 KB pays for the vs-GTO colour mode: measured 377,993 B = 369.1 KB with the
     mode in, + 5%, rounded up to the whole KB, in the D6 idiom V3-PLAN §3.3's adjudication 12
     requires (stated, paid, visible to the gate). `appCore` is the other half of that requirement:
     the app payload MINUS the `@block:gto` region, still facing the 360 KB the app block faced
     before the raise, so the raise buys exactly one feature and no existing block gains a byte.
     Both numbers, and the relation between them, are pinned — a later phase that wants more app
     headroom has to come back to this line.

     AND `modelCode` 50 -> 54 KB AT P4, pinned here for the same reason and by the same rule. It
     pays for §3.4's absolute-EV cut landing in policy.mjs, which the build inlines verbatim into
     both artifacts: measured 53,353 B = 52.1 KB, held at +3.6% rather than at the +8% margin this
     particular gate was calibrated with (which would have given 56 KB), on the reading D9's own P3
     repair settled — a ceiling tighter than its own rule is the conservative direction. The
     DERIVATION of the EV band's `k` deliberately did NOT ship: it lives in scripts/lib/ev-band.mjs,
     which the page never loads, on the `constants.solver` / `solverBlock` precedent. Without that
     split the same feature measured 54.5 KB and the raise would have had to be 6 KB. */
  /* AND `blocks` AT THE P4 UI — the per-feature ceilings, which are the P3 red team's one
     structural finding turned into a gate. It found that `@block:gto` had no cap of its own: the
     app raise named a feature and then bounded nothing inside that name, so 12.4 KB of filler
     could be added to the marked region and every gate stayed green. A raise that bounds a NAME
     rather than a FEATURE is not a paid raise, and these three numbers are what fix that. Each is
     measured + 5%, rounded up to the whole KB, on the same rule as every other budget here.
     NOTE WHAT DID *NOT* MOVE. `app` is unchanged at 388 KB: the EV surface and the skill dial fit
     inside the ceiling P3 already paid for. `appCore` is unchanged at 360 KB and the reading under
     it FELL, 359.4 -> 357.9 KB, because deleting the page's own duplicate pot arithmetic returned
     more unmarked bytes than the shared edits added — a shrink-first that actually shrank. */
  /* AND `app` 388 -> 392 KB AT P5 ITEM 10, with `blocks.topn` at 5 KB. THE RAISE IS FORCED BY THE
     CAP RULE BELOW RATHER THAN BY THE ARTIFACT, which is the rule doing its job rather than a
     loophole in it: the page measures 387.6 KB and would have fitted under 388, but the four
     per-block caps must together fit inside `app - appCore`, and 11+12+4+5 = 32 KB needs a 32 KB
     raise. A feature that hides inside `core`'s leftover headroom is a feature nothing bounds.
     392 KB is measured + 1.1%, far under the +5% this rule would allow (407 KB). `appCore` is NOT
     raised: every byte of the FEATURE is inside `@block:topn`, and the 358.0 -> 358.3 KB the
     reading moved is the I47(d) repair — two per-hand surfaces that predate this phase finally
     carrying the word `estimate`. */
  /* AND `app` 392 -> 398 KB AT P5's CALIBRATION STEP, with `blocks.calib` at 6 KB — the third raise
     the cap rule has forced and the third time that is the rule working rather than a way round it.
     The Method view's calibration section measures 5,313 B compiled; 6 KB is measured+5% (5,579 B)
     rounded up to the whole KB, and 11+12+4+5+6 = 38 KB of caps needs `app - appCore` to be 38 KB.
     398 KB was measured + 1.3% against a page at 392.7 KB when this step landed, and is measured
     + 1.1% against the 393.7 KB the page reads NOW — the methodology rewrite below spent 1.0 KB of
     core after this note was written, and a comment quoting only its own moment beside a live
     ceiling is the defect the P3 red team caught in the manifest string (docs/refutations/P5.md,
     refuter 2). Either reading is far under the +5% the rule would allow (413 KB). `appCore` is NOT raised AND DID NOT MOVE — 358.3 KB before the section and 358.3 KB
     after it — which is the whole evidence that the raise bought this feature and nothing else. */
  /* AND `modelCode` 54 -> 56 KB AT v4 S1, for the seat-ladder generalisation of policy.mjs
     (V4-PLAN §2.1-2.4). The fourth raise, and the first this plan predicted would NOT be needed:
     §2.7 said "shrink-first (the tables and both offenders go)" would pay for the additions, and
     measured, it does not — deleting N_NB / N_BL / NEST_CHAIN, both seat-name offenders and the
     old two-literal positionDisabled returned 470 B against 3,364 B added, +2,894 B net, itself
     after 414 B of trimming. Measured 56,270 B = 55.0 KB; 56 KB is measured + 1.9%, tighter than
     the +3.6% P4 held this same ceiling at and far inside the +8% margin this gate is calibrated
     with (which would allow 58 KB). `appCore` is NOT raised and the reading moved 359.3 -> 359.5 KB:
     the shell's duplicate POSITIONS / NNB / NBL / legalPos tables went, and the structural
     functions that replaced them plus `nEffMax()` cost 209 B more than they returned. The full
     variant's `modelCode` moves with it because the two artifacts inline the SAME module. The
     byte-by-byte shrink-first record is in variant.mjs's own budgetSource, in the D6 idiom. */
  /* AND THE FOUR v4 S3 MOVES, when the ring landed (V4-PLAN §2.7, D12(d), D13). Two are NEW caps
     and two are raises, and each is measured on the artifact this tree builds:
       blocks.ring 11 KB   the page block, measured 10,846 B. TIGHTER than its own rule: +5% rounds
                           to 12 KB, and 11 KB is one whole-KB step under it and still above the
                           block. D6's from-above clause covers it with NO gate edit, because
                           `pageCeilingProblems` iterates `budgets.blocks`.
       ring 20 KB          the ARTIFACT budget — a top-level row, NOT a model.json sub-budget —
                           bounding data/ring.json's 18,620 B injected form at +5%, whole-KB.
                           D6's from-above clause explicitly excludes this shape, so the pin is
                           D12(d)'s and D12(d) prints exactly this line while the row is absent.
       appCore 360 -> 361  measured 369,147 B lite / 369,297 B full against 368,640: over by 507 B
                           and 657 B AFTER 1,257 B of measured shrink across four lanes. The
                           smallest whole-KB step that exists, at measured + 0.1% against a +5%
                           bound of 379 KB.
       app 398 -> 410      ARITHMETIC, by the equality below: 361 + (11+12+4+5+6+11 = 49).
       total 600 -> 625    §2.7 predicted lite would fit and it does not — 633,260 B = 618.4K with
                           the ring block and its payload. Measured + 1.10%, bound 650 KB.
     `modelCode` is NOT raised again: the five S3 policy deltas took it to 57,175 B, 169 B under the
     57,344 B S1 paid for. (S4's red team found these two figures disagreeing with `budgetSource`'s
     own — 633,013 B and 57,109 B here against 633,260 B and 57,175 B there, two records of one
     measurement 247 B and 66 B apart, neither gated: the pre-merge readings were left here when the
     S3 re-pin moved the others. Corrected to the readings `budgetSource` and the block census
     carry. The LIVE census after S4's badge and flag is 633,303 B and 57,198 B —
     `test/block-census.test.mjs`'s `TODAY`, which is asserted against the tree on every run.) `blocks.skill` is NOT raised — the twelve nine-seat skill exceptions are
     records in scripts/lib/skill.mjs, not page bytes. */
  /* STAGE S5's ONE RAISE, pinned here for the same reason every raise above it is: `modelCode`
     56 -> 57 KB, and what bought it is a DOCUMENT shipping as data. METHODOLOGY limitation 20 —
     the nine-seat early-seat constants are extrapolated, no nine-handed corpus has touched them —
     joins `constants.limitations`, so the Method view renders it from `model.constants` like
     limitations 16 and 17 rather than transcribing it into the shell. Measured: 267 B of minified
     policy.mjs, taking modelCode 57,198 -> 57,465 B against the 57,344 B cap, over by 121 B.
     57K = 58,368 B is measured + 1.57%, against this row's calibrated bound of 62K. Shrink-first,
     measured: joining the note's two chunks returns 3 B, trimming `of` 6 B, and dropping
     `flagsItExplains` 38 B of model payload and none of modelCode — 47 B against 121. */
  assert.deepEqual(VARIANTS.lite.budgets,
    { total: 625 * 1024, app: 410 * 1024, appCore: 361 * 1024, modelCode: 57 * 1024, ring: 20 * 1024,
      blocks: { gto: 11 * 1024, ev: 12 * 1024, skill: 4 * 1024, topn: 5 * 1024, calib: 6 * 1024, ring: 11 * 1024 } });
  assert.ok(VARIANTS.lite.budgets.app > VARIANTS.lite.budgets.appCore,
    'the raise is a raise: app must exceed the pre-raise ceiling core is still held to');
  assert.match(VARIANTS.lite.budgetSource, /vs-GTO/, 'the raise names what it bought');
  assert.match(VARIANTS.lite.budgetSource, /5%/, 'and the rule it was set by');
  /* R6, AND IT IS A D13 CLAUSE RATHER THAN A FORMATTING PREFERENCE: every raise carries its
     shrink-first attempt IN BYTES. A raise whose sentence has no measured shrink in it is a D13
     failure, so the sentence is asserted here too — in both variants, since both were raised. */
  for (const v of ['lite', 'full']) {
    assert.match(VARIANTS[v].budgetSource, /SHRINK-FIRST, MEASURED IN BYTES/, `${v} raise has no shrink sentence`);
    assert.match(VARIANTS[v].budgetSource, /1,257 B recovered/, `${v} shrink sentence has no byte total`);
    assert.match(VARIANTS[v].budgetSource, /DECLINED/, `${v} does not record the shrinks it did NOT take`);
  }
  /* THE PER-BLOCK CEILINGS MUST TOGETHER FIT INSIDE THE RAISE THEY EXPLAIN. `app - appCore` is what
     the marked features were collectively granted; the sum of their caps may not exceed it, or the
     caps would be decoration over a ceiling that had already been passed. */
  const caps = VARIANTS.lite.budgets.blocks;
  const capSum = Object.keys(caps).reduce((a, k) => a + caps[k], 0);
  assert.ok(capSum <= VARIANTS.lite.budgets.app - VARIANTS.lite.budgets.appCore,
    `the block caps sum to ${capSum} B but the app raise is only `
    + `${VARIANTS.lite.budgets.app - VARIANTS.lite.budgets.appCore} B`);
  /* AND THE RAISE IS EXACTLY THE CAPS — EQUALITY, NOT MERELY ROOM (v3 release consolidation; the
     second of the two repairs docs/refutations/P5.md §3 wrote down and did not take). `<=` above
     says the caps fit inside the raise; it does not say the raise is nothing BUT the caps, so
     `app` could sit a kilobyte above `appCore + capSum` with everything green, and that kilobyte
     would be headroom no block paid for — exactly the leftover the cap rule exists to forbid.
     METHODOLOGY §9.11 states the invariant outright for every raise since P4 ("11+12+4+5+6 = 38 KB
     of block caps must fit inside app − appCore", and the raise was forced BY that sum three
     times), so a test that only asserts `<=` is weaker than the document. The equality is the
     document's own arithmetic: 398 = 360 + (11 + 12 + 4 + 5 + 6). It is asserted for BOTH
     variants because both carry the table. */
  assert.equal(VARIANTS.lite.budgets.app, VARIANTS.lite.budgets.appCore + capSum,
    `lite: app (${VARIANTS.lite.budgets.app} B) must equal appCore + the block caps `
    + `(${VARIANTS.lite.budgets.appCore} + ${capSum} B) — a raise is the caps it pays for, no more`);
  const fullCaps = VARIANTS.full.budgets.blocks;
  const fullCapSum = Object.keys(fullCaps).reduce((a, k) => a + fullCaps[k], 0);
  assert.equal(VARIANTS.full.budgets.app, VARIANTS.full.budgets.appCore + fullCapSum,
    `full: app (${VARIANTS.full.budgets.app} B) must equal appCore + the block caps `
    + `(${VARIANTS.full.budgets.appCore} + ${fullCapSum} B)`);
  for (const k of Object.keys(caps)) assert.ok(caps[k] > 0 && caps[k] % 1024 === 0, `${k} cap is whole KB`);
  /* THE NULL PIN, FLIPPED — DELIBERATELY, WHICH IS WHY IT EXISTED.
     Until P3 this read `assert.equal(VARIANTS.full.budgets, null)` with the note "when D9 lands,
     this flips — and this test is where the flip has to be made deliberately rather than noticed
     later". D9 has landed (scripts/gates/baseline.mjs), on the first `data/equilibrium.json` that
     ever existed to measure, and this is that flip.
     What is pinned now is the shape of the decision rather than a number nobody can check here:
     `total` and `eq` are measured+5% and must EXCEED the artifacts they bound (a budget below its
     own measurement is not a budget), while `app` and `modelCode` must be LITE'S NUMBERS EXACTLY —
     V3-PLAN §3.3's adjudication 12 forbids the shared app block acquiring headroom as a side
     effect of a second variant existing, and equality is how that is said in a test. */
  const B = VARIANTS.full.budgets;
  assert.ok(B && typeof B === 'object', 'full\'s budgets are no longer null: D9 set them at P3');
  assert.equal(B.app, VARIANTS.lite.budgets.app, 'full must not get more app headroom than lite');
  assert.equal(B.appCore, VARIANTS.lite.budgets.appCore, 'nor a softer core ceiling');
  assert.equal(B.modelCode, VARIANTS.lite.budgets.modelCode);
  assert.ok(B.total > VARIANTS.lite.budgets.total, 'full carries a payload lite does not');
  assert.deepEqual(B.blocks, VARIANTS.lite.budgets.blocks,
    'the marked blocks are the same code in both artifacts, so they get the same ceilings');
  /* THE P4 `total` RAISE, 634 -> 646 KB, pinned here for the same reason the app raise is: it has
     to be a decision. 646 is not a new number — it is exactly what the P3 repair computed as a
     fresh measured+5% for the pre-P4 page and DECLINED to take, on the reading that a ceiling
     tighter than its own rule is the conservative direction. The P4 UI grew the full page into
     that declined headroom (623.2 -> 636.3 KB), so the raise is a figure this repository had
     already priced rather than one invented to fit, and it stays below the CURRENT measured+5%. */
  /* AND THE P5 `total` RAISE, 646 -> 660 KB — the first D9 total raise that had to be MEASURED
     rather than taken off a shelf, because there was no previously-priced number left to take. The
     calibration verdict costs the full page 11.4 KB in two separately-budgeted pieces: 6.4 KB of
     shared model payload (`model.calibration`, D6's fifth reserved sub-budget) and 5.2 KB of
     Method-view section (@block:calib). Measured 668,417 B = 652.8 KB; 660 KB = 675,840 B is 1.1%
     above it, deliberately far below the 686 KB a fresh measured+5% would give, on the reading this
     row settled at P3 and re-applied at P4 — a ceiling tighter than its own rule is the
     conservative direction. */
  /* AND THE v4 S3 `total` RAISE, 660 -> 695 KB — the raise §2.7 EXPECTED rather than feared, and
     the only one in this run that was predicted before it was measured. The full page carries the
     ring BLOCK and the 18,620 B injected ring payload on top of the equilibrium: measured
     704,433 B = 687.9 KB against 660 KB = 675,840 B, over by 28,593 B. 695 KB = 711,680 B is
     measured + 1.03%, against a +5% bound of 723 KB — held below its own rule for the fourth time
     on this row, the reading P3 settled and P4 and P5 re-applied. `eq` is untouched at 73 KB. */
  assert.equal(B.total, 695 * 1024, 'the v4 S3 total raise is measured+1.0%, not measured+5%');
  assert.equal(B.ring, VARIANTS.lite.budgets.ring, 'the ring artifact is the same file in both variants');
  assert.match(VARIANTS.full.budgetSource, /695/, 'and the raise says so in the source note');
  assert.match(VARIANTS.full.budgetSource, /660/, 'without losing the raise it replaces');
  assert.match(VARIANTS.full.budgetSource, /646/, 'nor the one before that');
  assert.ok(B.eq > 0, 'the equilibrium payload has its own tripwire (§5.3)');
  assert.ok(!/UNANCHORED/.test(VARIANTS.full.budgetSource), 'the unanchored note must go with the null');
  assert.match(VARIANTS.full.budgetSource, /measured/i);
  assert.match(VARIANTS.full.budgetSource, /5%/);
  // the measurements the numbers were taken from must still be under them
  const bytes = (f) => readFileSync(resolve(ROOT, f)).length;
  assert.ok(bytes('index.html') <= B.total, 'the artifact is over the budget set from it');
  assert.ok(bytes('data/equilibrium.json') <= B.eq, 'the payload is over the budget set from it');
});

test('each variant has its own claim sentence — no two artifacts make the same claim', () => {
  const claims = VARIANT_NAMES.map((v) => VARIANTS[v].claim);
  assert.equal(new Set(claims).size, claims.length);
  for (const c of claims) assert.ok(c.length > 20);
  /* P5: the sentences are final rather than placeholders, and three properties they now have to
     keep, because the banner line, the grep gate and the document quote all depend on them.
       - ONE LINE. D11 parses the banner with /^\s*VARIANT (\S+) — (.+?)\.$/m.
       - NO TRAILING PERIOD. build.mjs appends one; a second would end the line early.
       - NEITHER A SUBSTRING OF THE OTHER, or "its own and none of the other's" is unsatisfiable. */
  for (const c of claims) {
    assert.ok(!/[\r\n]/.test(c), 'a claim must be one line — the banner line is one line');
    assert.ok(!c.endsWith('.'), 'the build appends the full stop');
  }
  assert.ok(!VARIANTS.lite.claim.includes(VARIANTS.full.claim));
  assert.ok(!VARIANTS.full.claim.includes(VARIANTS.lite.claim));
});

// ---------------------------------------------------------------------------
// danglingSymbols — S-D §F's measured gap, and the tests that say it is closed.
//
// The spike recorded this as the boundary of what a text seam can prove: lite-visible code calling
// a function declared inside an `@only:full` block parses, minifies, passes every build gate, and
// throws in the browser. These tests are the record that the boundary moved — and, just as
// importantly, that it did not move so far that ordinary code trips over it.
// ---------------------------------------------------------------------------

const dang = (src, v) => danglingSymbols(stripOnlyBlocks(src, v), src);

test('a lite call to a full-only function is a finding, with both line numbers', () => {
  const src = [
    '<script>',
    '/* @only:full */',
    'function evEstimate(c) { return c * 2; }',
    '/* @end:only */',
    'function render() { return evEstimate(3); }',
    '</script>',
  ].join('\n');
  assert.deepEqual(dang(src, 'full'), []);
  const found = dang(src, 'lite');
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'evEstimate');
  assert.equal(found[0].fromVariant, 'full');
  assert.equal(found[0].fromLine, 2);
  // 5, not 3: BOTH numbers are source lines. The call sits on line 3 of the *stripped* text, and
  // reporting that beside a source-line declaration would put two coordinate systems in one error.
  assert.equal(found[0].line, 5);
});

test('const- and class-declared full-only symbols count too', () => {
  for (const decl of ['const solve = (x) => x;', 'class Solver { }']) {
    const name = decl.startsWith('const') ? 'solve' : 'Solver';
    const src = `/* @only:full */\n${decl}\n/* @end:only */\nconst go = () => ${name}(1);`;
    assert.equal(dang(src, 'lite').length, 1, decl);
  }
});

test('THE FALSE-POSITIVE GUARD: a name the kept text also declares is not a finding', () => {
  // The realistic case — a full-only block with its own `render`, and lite having one too.
  const src = [
    '/* @only:full */',
    'function render() { return 1; }',
    '/* @end:only */',
    'function render() { return 2; }',
    'render();',
  ].join('\n');
  assert.deepEqual(dang(src, 'lite'), []);
});

test('a bare reference is NOT a finding — the check is scoped to call sites', () => {
  // Deliberate: markup prose containing the word would otherwise fire. Dangling DATA is covered
  // from the artifact side by gate D10's negative manifest instead.
  const src = '/* @only:full */\nconst EQUILIBRIUM = {};\n/* @end:only */\n<p>EQUILIBRIUM</p>';
  assert.deepEqual(dang(src, 'lite'), []);
});

test('a source with no @only blocks produces no findings and does no work', () => {
  assert.deepEqual(dang('function a(){} a(); b();', 'lite'), []);
});

test('every dangling name is reported once, however many times it is called', () => {
  const src = '/* @only:full */\nfunction f(){}\n/* @end:only */\nf(); f(); f();';
  assert.equal(dang(src, 'lite').length, 1);
});

// --- @block: the measuring tape (P3, V3-PLAN §3.3 adjudication 12) ----------
//
// This seam ships nothing and strips nothing from an artifact. It exists so the build can compile
// the shell twice and REPORT what one named feature costs, which is what turns "the app budget was
// raised to pay for the vs-GTO mode" from a claim into two printed numbers.

test('a marked block is removed whole, in either comment syntax, and the rest is untouched', () => {
  const js = 'a\n/* @block:gto — prose after the name is allowed */\nB();\n/* @end:block */\nc\n';
  const r = stripMarkedBlocks(js, 'gto');
  assert.equal(r.blocks, 1);
  assert.equal(r.text, 'a\nc\n', 'a block alone on its lines takes its whole lines');
  assert.ok(r.bytes > 40 && r.bytes < Buffer.byteLength(js));
  const html = 'x<!-- @block:gto -->y<!-- @end:block -->z';
  assert.equal(stripMarkedBlocks(html, 'gto').text, 'xz');
});

test('a source with no marked block is returned unchanged, byte for byte', () => {
  const src = 'nothing marked here /* @only:full */ or here /* @end:only */\n';
  const r = stripMarkedBlocks(src, 'gto');
  assert.equal(r.text, src);
  assert.equal(r.blocks, 0);
  assert.equal(r.bytes, 0);
});

test('an unclosed or nested marked block is a build failure with a line number', () => {
  throwsWith(() => stripMarkedBlocks('a\nb\n/* @block:gto */\nc\n', 'gto'), /never closed by @end:block/);
  throwsWith(() => stripMarkedBlocks('a\n/* @block:gto */\n/* @block:gto */\nx\n/* @end:block */\n', 'gto'),
    /do not nest/);
});

test('the names are independent: cutting one block leaves another alone', () => {
  const src = '/* @block:gto */g/* @end:block */\n/* @block:other */o/* @end:block */\n';
  assert.equal(stripMarkedBlocks(src, 'gto').text, '/* @block:other */o/* @end:block */\n');
  assert.equal(stripMarkedBlocks(src, 'other').text, '/* @block:gto */g/* @end:block */\n');
});

test('the shell carries five marked features, and each cut is the feature rather than a marker census', () => {
  const shell = readFileSync(resolve(ROOT, 'src', 'shell.html'), 'utf8');
  /* FIVE MARKED BLOCKS SINCE P5's CALIBRATION STEP: the vs-GTO colour mode (P3), the EV surface and
     its three presentations, the pool-skill dial, the sub-cell top-N, and the calibration verdict
     section in the Method view. Each is the subject of one line in
     `budgets.blocks`, so each has to be a real region rather than a name sprinkled over the file.
     THE MARKER ASSERTION IS SCOPED PER BLOCK, which it could not be while there was only one: a cut
     consumes ITS OWN markers, and the other two features' markers legitimately survive it. Asserting
     `!/@end:block/` over the whole remainder was true by accident of there being one block, and it
     is the assertion that failed the day a second one landed. */
  const MARKED = { gto: [10, 5000], ev: [8, 4000], skill: [5, 1500], topn: [3, 3000], calib: [3, 6000],
    /* SIX SINCE v4 S3: the seat ladder's own page block, which is where every 9-max-only byte
       lives — the Table control, the nine-seat rail branch, the Method view's Table size section
       and the census readout (§2.7's first row). Its comment predicted this list "will survive a
       sixth"; this is the sixth. */
    ring: [5, 4000] };
  for (const [name, [minBlocks, minBytes]] of Object.entries(MARKED)) {
    const r = stripMarkedBlocks(shell, name);
    assert.ok(r.blocks >= minBlocks,
      `@block:${name} is marked in ${r.blocks} places, expected at least ${minBlocks}; a drop means it was inlined somewhere`);
    assert.ok(r.bytes > minBytes, `the @block:${name} source is the feature, not a marker census (${r.bytes} B)`);
    assert.ok(!new RegExp(`@block:${name}`).test(r.text), `the @block:${name} cut consumes its own opening markers`);
    // both variants must cut identically: these are shared code, not full-only surfaces
    for (const v of VARIANT_NAMES) {
      const only = stripOnlyBlocks(shell, v).text;
      assert.ok(stripMarkedBlocks(only, name).blocks >= minBlocks, `${v} carries the whole of @block:${name}`);
    }
  }
  /* Cutting all of them consumes every marker in the file — which is the whole-remainder claim the
     old single-block assertion was really making, said in a way that survived a fourth block, then
     a fifth, and will survive a sixth. */
  let left = shell;
  for (const name of Object.keys(MARKED)) left = stripMarkedBlocks(left, name).text;
  assert.ok(!/@block:|@end:block/.test(left), 'between them the cuts consume every marked region');
});
