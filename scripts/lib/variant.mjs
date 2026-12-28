// variant.mjs — the dual-build seam: variant specs and the `@only:` markup markers.
//
// S-D PROTOTYPE (docs/V3-PLAN.md §1, §5.2, §5.3, §9). Landed on the spike branch so P1 lane I has
// working machinery to merge rather than a description of one.
//
// WHY A SEPARATE MODULE. build.mjs is a script; this is the part of the dual build that has to be
// held to rules by a test (test/variant.test.mjs), exactly as shell-compile.mjs was lifted out for
// the same reason. The stripper below decides which markup, CSS and JavaScript reaches which
// artifact; every rule in it deserves a test that fails when it changes.
//
// THE TWO SEAMS, and the difference between them:
//
//   1. `@inject:<region>`  — already existed. A region the build FILLS with generated code. Under
//      the dual build a region is owned by a set of variants: `eq` is full-only, and a lite build
//      that finds an `@inject:eq` marker in its (already stripped) source FAILS rather than
//      quietly emitting an empty region. That refusal is the build-time half of gate D10.
//
//   2. `@only:<variant>` … `@end:only`  — new. A block of SOURCE that survives only in the named
//      variant. Written in whichever comment syntax the surrounding language has:
//
//          <!-- @only:full -->   …markup…      <!-- @end:only -->
//          /* @only:lite */      …CSS or JS…   /* @end:only */
//
// FOUR PROPERTIES THIS FILE IS RESPONSIBLE FOR:
//
//   INERTNESS. A source containing no `@only:` marker at all compiles to the same bytes under
//   every variant. That is the v3 identity constraint (§0.4a) applied to the build itself: the
//   variant axis must be inert at legacy settings, so `--variant=lite` over today's src/shell.html
//   reproduces today's index-lite.html. Markers are removed in BOTH directions — the kept variant does
//   not carry its own `@only:` comments into the artifact — which is what makes that true.
//
//   ORDER. Stripping runs BEFORE the shell's <script> blocks are compiled. A full-only <script>
//   must never be minified, parse-gated and measured for a lite build it is not in.
//
//   LOUDNESS. Every `@only:`-shaped token in the file must parse as a real marker, name a real
//   variant, and balance. A typo (`@only:light`), a nested block, or an unclosed one is a build
//   failure with a line number — never a silently dropped or silently kept block. The failure mode
//   this guards against is the expensive one: a block that vanishes from an artifact nobody
//   diffed.
//
//   NO NESTING. Deliberate, not an omission. Nested `@only:` blocks make "which lines survive"
//   depend on an evaluation order a reader has to reconstruct, and no shipped case needs it. Two
//   sibling blocks say the same thing legibly.
//
// KNOWN LIMITATION, recorded rather than papered over: the stripper is a text scan, so a JavaScript
// *string literal* whose contents spell a marker would be read as one. The same hazard the
// `@inject:` seam has carried since v2. It is bounded by the balance check — a stray open with no
// close fails the build — and by the rule that the artifact carries no markers, so a leaked one is
// visible to a grep gate. If a shipped string ever needs those characters, it can be spelled by
// concatenation.

/** The comment forms a marker may be written in, in either language. */
const MARKER = /([ \t]*)(?:<!--\s*@(only:[A-Za-z0-9_-]+|end:only)\s*-->|\/\*\s*@(only:[A-Za-z0-9_-]+|end:only)\s*\*\/)([ \t]*\r?\n)?/g;

/** Anything marker-SHAPED, so a malformed one is reported rather than ignored. */
const LOOSE = /@(?:only:|end:only)/g;

export class VariantError extends Error {
  constructor(message) { super(message); this.name = 'VariantError'; }
}

/**
 * The variant table. One row per shipped artifact.
 *
 * `regions` is the manifest gate D10 reads: exactly these `@inject:` regions may appear in this
 * variant's stripped source, and all of them must.
 *
 * `budgets` WAS deliberately NULL for full, and P3 is the phase that fills it. The house rule is
 * that a constant without an anchor is not invented: lite's three numbers are the measured-plus-5%
 * figures METHODOLOGY §9.11 derives, and until `data/equilibrium.json` existed there was no
 * measurement of a full artifact to derive full's from, so the full build REPORTED its bytes and
 * asserted nothing, loudly. `test/variant.test.mjs` pinned the null so the flip would have to be a
 * decision rather than a drift, and this is that decision, taken on P3's first real payload.
 *
 * FULL'S FOUR NUMBERS, and the two that are NOT measured+5%:
 *
 *   total  634 KB   HELD BELOW measured+5%, deliberately, and this line is a REPAIR. It was set
 *                   from a measurement of 618,127 B taken before the vs-GTO block landed in the
 *                   same phase, and never re-taken: the P3 red team measured the artifact at
 *                   628,036 B and reconciled the 9,909 B gap to the byte against §9.11's own
 *                   reading of the mode (docs/refutations/P3.md), so D9 was printing a measurement
 *                   and a ceiling that could not both describe the same page. The number is NOT
 *                   raised — a fresh measured+5% would be 646 KB — because a ceiling tighter than
 *                   its own rule is the conservative direction and the artifact fits. What is
 *                   fixed is the sentence: the live reading is 629,312 B = 614.6 KB, 3.2% under
 *                   the 634 KB ceiling. The 600 KB page budget stays LITE's (§5.3) — this is a
 *                   second number for a second artifact, not a raise of the first.
 *   eq      73 KB   MEASURED 71,249 B = 69.6 KB; 73 KB = 74,752 B is 4.9% above it, one whole-KB
 *                   step below the 74 KB a fresh measured+5% would round up to, and kept there for
 *                   the same reason as `total`. (It WAS exactly measured+5% at 70,704 B; the P3
 *                   red-team resolution added the baselineQuant flag to the payload, +545 B.) This
 *                   is D9's own tripwire on the injected payload, and it is separate from `total`
 *                   on purpose: the equilibrium block is the full build's dataset, so a solver
 *                   payload that doubled would otherwise hide inside a page-sized ceiling.
 *   app    388 KB   NOT measured+5% OF FULL — LITE'S NUMBER, adopted deliberately, and raised in
 *                   lite's row rather than here. Full measures 0.2 KB over lite (one `<script>`
 *                   wrapper and one bridge line): it is THE SAME APPLICATION CODE, so a fresh
 *                   measured+5% here would hand the shared block ~18 KB of headroom the lite
 *                   artifact does not have — the side-effect raise V3-PLAN §3.3's adjudication 12
 *                   forbids. Full is held to lite's ceiling and whichever variant's app grows first
 *                   fails first. THE RAISE ITSELF (360 -> 388 at P3) is lite's, paid for the vs-GTO
 *                   colour mode at measured+5%, and it comes with `appCore`.
 *   appCore 360 KB  THE PAID-RAISE CLAUSE, and the reason the raise above is not a gift. It binds
 *                   the app payload MINUS the `@block:gto` region — the pre-raise ceiling, still
 *                   facing the same bytes it faced before P3 (359.3 KB, 682 B of headroom). Same
 *                   number in both variants, for the same reason `app` is.
 *   modelCode 54 KB NOT measured+5%, for the same reason and more strictly: it is byte-identical
 *                   between the variants — the same two inlined modules, the same minifier.
 *
 *                   RAISED 50 -> 54 AT P4, and stated rather than nudged (the P2 precedent, which
 *                   ratified +4 KB the same way). What bought it is §3.4's absolute-EV cut landing
 *                   in policy.mjs: `evCut` and its memo, the shared per-cell arithmetic both the
 *                   sibling accessor and the EV-primary branch come through, `evBadge`, `evStake`,
 *                   `evPrimary` and the request shape — 4.6 KB stripped, measured 53,353 B = 52.1K.
 *                   THE DERIVATION DID NOT SHIP: `k` is solved in scripts/lib/ev-band.mjs, which the
 *                   page never loads, because the page reads only the stamped `constants.evCut.mixK`
 *                   — the `constants.solver`/`solverBlock` split, applied again. Without that move
 *                   the same feature measured 54.5K.
 *                   54 is measured + 3.6%, DELIBERATELY BELOW the 8% margin this gate was calibrated
 *                   with (which would give 56): a ceiling tighter than its own rule is the
 *                   conservative direction, which is the reading D9's own P3 repair settled on.
 */
export const VARIANTS = {
  lite: {
    name: 'lite',
    out: 'index-lite.html',
    regions: ['data', 'taxonomy', 'policy', 'engine', 'ring'],
    budgets: { total: 625 * 1024, app: 410 * 1024, appCore: 361 * 1024, modelCode: 57 * 1024, ring: 20 * 1024,
      blocks: { gto: 11 * 1024, ev: 12 * 1024, skill: 4 * 1024, topn: 5 * 1024, calib: 6 * 1024, ring: 11 * 1024 } },
    budgetSource: 'modelCode raised 54K -> 56K at v4 S1 to pay for the seat-ladder generalisation of policy.mjs (V4-PLAN §2.1-2.4): measured 56,270 B = 55.0K against 53,376 B before it, cap 56K = measured + 1.9%, tighter than the +3.6% P4 held this same ceiling at and far inside D6\'s +8% bound. SHRINK-FIRST, MEASURED IN BYTES, because §2.7 predicted the deletions would pay for the additions and measured they do not: deleting N_NB / N_BL / NEST_CHAIN, both seat-name offenders and the old two-literal positionDisabled returned 470 B; the structural functions that replace them cost 757 B, ladderConstants and the nine-seat tables 534 B, constants.ladder 291 B, its derived block 229 B, the ring accessors and their threading 629 B, and the seats axis through env / nEff / widthFor / width3For / solve3bet / whyLines 924 B - 3,364 B added against 470 B removed, +2,894 B net. Trimmed 414 B BEFORE the raise, each measured: the anchor and flag prose cut from 340 B to 145 B (-195), ladderConstants\' input-keyed memo replaced by a build-once at module init (-130), SEAT_DISPLAY dropped from the ladder block (-22), seatLabel not shipped (-67). The residue is irreducible: every remaining byte is an exported name the plan\'s §2.2 table or §4 constants table requires. METHODOLOGY §9.11, measured + ~5% at the v2 phase-4 end; app raised to 388K at '
      + 'P3 to pay for the vs-GTO colour mode (measured 377,993 B = 369.1K + 5% = 387.6K, rounded '
      + 'up to the whole KB, 4.9% headroom), with appCore holding everything else to the 360K the '
      + 'app block faced before the raise — the mode is bracketed @block:gto and build.mjs compiles '
      + 'the shell twice to measure it, so both readings are printed and both are gated; modelCode '
      + 'raised to 54K at P4 to pay for the absolute-EV cut in policy.mjs (measured 53,353 B = '
      + '52.1K, held at +3.6% rather than at this gate\'s calibrated +8%, which would give 56K). '
      + 'P4 UI: app is NOT raised again — the EV surface and the skill dial fit inside the 388K '
      + 'P3 already paid for, and appCore FELL to 357.9K (from 359.4K) because deleting the page\'s '
      + 'own duplicate pot arithmetic returned more unmarked bytes than the shared edits added. '
      + 'What is new is `blocks`: a per-block ceiling at measured+5%, gto 11K (10,198 B), ev 12K '
      + '(11,403 B), skill 4K (3,532 B) — the P3 red team\'s finding that @block:gto had no cap of '
      + 'its own, so an app raise bounded a NAME rather than a feature (docs/refutations/P3.md). '
      + 'P5 item 10: app RAISED 388 -> 392K and `blocks` gains topn 5K (4,844 B + 5% = 5,087 B, '
      + 'rounded up to the whole KB) for the sub-cell top-N. THE RAISE IS FORCED BY THE CAP RULE '
      + 'RATHER THAN BY THE ARTIFACT, and that is the rule working: the page measures 387.6K and '
      + 'would have fitted under 388K, but the block caps must together fit inside app - appCore, '
      + 'and 11+12+4+5 = 32K needs a 32K raise. So the four marked features are bounded by their '
      + 'own sum rather than by whatever `core` happens to leave lying about — which is exactly '
      + 'what the caps were added for. 392K is measured + 1.1%, far under the +5% this rule would '
      + 'allow (407K), on the standing reading that a ceiling tighter than its own rule is the '
      + 'conservative direction. appCore is NOT raised: every byte of the FEATURE is inside '
      + '@block:topn and its reading moved 358.0 -> 358.3K only for the I47(d) repair, which is '
      + 'two pre-existing per-hand surfaces finally saying `estimate`. '
      + 'P5 CALIBRATION: app RAISED 392 -> 398K and `blocks` gains calib 6K (measured 5,313 B + 5% '
      + '= 5,579 B, rounded up to the whole KB) for the Method view\'s calibration verdict section. '
      + 'THE RAISE IS FORCED BY THE CAP RULE AGAIN, and for the third time that is the rule working '
      + 'rather than a loophole in it: the page measures 392.7K and is over 392K by 0.7K, but what '
      + 'actually sets the number is that 11+12+4+5+6 = 38K of block caps must fit inside '
      + 'app - appCore. 398K is measured + 1.1%, far under the +5% this rule would allow (413K). '
      + 'appCore is NOT raised, and the calibration section did not move it at all: every '
      + 'byte of that section is inside @block:calib, which is what makes the raise a payment for '
      + 'a feature rather than a grant to whatever grows next. '
      + 'P5 FINAL, THE METHODOLOGY REWRITE — THE ONE P5 STEP THAT SPENT CORE, stated because the '
      + 'three readings above were taken before it, and a manifest quoting a superseded '
      + 'measurement is the exact defect the P3 red team caught in this same string. D11 clause '
      + '(f) requires each page to make its own claim ON SCREEN and not only in its banner, so '
      + '`ARTIFACT` and the Method view\'s "This artifact" paragraph are CORE code — outside all '
      + 'five @block regions, because both artifacts carry them. That cost 1.0K, and every '
      + 'reading above moves with it: appCore 358.3 -> 359.3K (0.7K under its 360K ceiling), app '
      + '392.7 -> 393.7K, total 596,861 -> 597,942 B = 583.9K against 600K, 2.7% of headroom '
      + 'left. NO CEILING IS RAISED FOR IT — least of all appCore, which is the whole point of '
      + 'the paid-raise clause: the claim block is a cost core absorbs out of its own headroom, '
      + 'or it does not ship. V4 S3, THE RING REGISTRATION AND ITS FOUR RAISES (V4-PLAN §2.7, D12(d), D13). blocks.ring 11K is NEW and is TIGHTER THAN ITS OWN RULE: measured 10,846 B, and ceil(10,846 x 1.05) to the whole KB is 12K, so 11K = 11,264 B is one whole-KB step under the bound and still above the block - the conservative direction this repository has now taken six times. ring 20K is NEW and is the ARTIFACT budget, a top-level row and not a model.json sub-budget: data/ring.json injects as 18,620 B (18.2K) and ceil(18,620 x 1.05) to the whole KB is 20K, which is D12(d)\'s pin from above and the exact line it prints while the row is absent. appCore RAISED 360K -> 361K, and it is the row §2.7 named as the tightest: measured 369,147 B = 360.5K lite / 369,297 B = 360.6K full against 360K = 368,640 B, over by 507 B and 657 B. 361K = 369,664 B is measured + 0.1%, against a +5% bound of 379K - the smallest whole-KB step that exists. app RAISED 398K -> 410K, and the number is ARITHMETIC rather than a judgement: the cap-sum equality (test/variant.test.mjs:280, :285) makes app = appCore + Σ(block caps), and 361 + (11+12+4+5+6+11 = 49) = 410. Measured app is 405.6K, so it would have fitted under 406K; the caps must together fit inside app - appCore, which is what the caps were added for. total RAISED 600K -> 625K, AND §2.7\'s PREDICTION THAT LITE WOULD FIT IS FALSIFIED, recorded not patched: the ring block plus an 18.2K injected payload takes lite to 633,260 B = 618.4K against 600K, over by 18,860 B. 625K = 640,000 B is measured + 1.10%, against a +5% bound of 650K. modelCode is NOT raised - five policy deltas took it to 57,175 B = 55.8K, 169 B under the 56K S1 paid for (S4\'s red-team dispositions added 23 B of flag prose naming baseRRule: 57,198 B, 146 B under, and the ceiling does not move for it). blocks.skill is NOT raised (the twelve nine-seat skill exception entries are records in scripts/lib/skill.mjs, not page bytes), core is NOT raised, and no pre-existing block cap gains one byte. SHRINK-FIRST, MEASURED IN BYTES BEFORE ANY OF IT WAS ASKED FOR (rule R6), 1,257 B recovered across three lanes and this one: S3 cut the ring region\'s shipped HTML comment from 950 B to 242 B (-708) by putting the reasoning in variant.mjs\'s ringInjectedForm docstring, which is build-time and never ships - the eq region\'s own one-line form, taken deliberately; lane U recovered 308 B in four measured steps (solveState through stateOf -83, the local POL in seatLabel/extrapReach -94, one env literal in the page instead of two -92, seatLabel moved out of shared code into @block:ring -39); lane R shrank its own SIM_NMAX / validEqArray / p.nMax cut from +614 B to +373 B (-241). S1\'s shell-range rewrite RETURNED NOTHING to spend: §2.7 predicted the duplicate POSITIONS / N_NB / N_BL / legalPos copies would pay ~0.4 KB and it measured +0.2 K NET (docs/spikes/V4-ladder.md §11) - the prediction is recorded falsified, not patched. Nothing further is available without moving pre-existing bytes into a marked block, which is laundering rather than shrinking. TWO SHRINKS ON THE ARTIFACT ITSELF WERE MEASURED AND DECLINED, with their reasons: rendering data/ring.json\'s vDelta as an array of five pairs indexed by meta.v saves a measured 3,075 B (16.5% of the artifact) but changes the payload shape docs/spikes/V4-ladder.md fixes as the accessor\'s contract, and re-cutting it costs a 1,255 s regeneration of a byte-identical measurement; dropping the note and agree fields (1,740 B) would take the per-cell agreement record D12(b)/(c) get their teeth from off the artifact. A ceiling is not worth either. V4 S5, ONE MORE RAISE AND IT IS THE DOCUMENTS\' OWN: modelCode RAISED 56K -> 57K to pay for METHODOLOGY limitation 20 shipping as DATA rather than as page prose. constants.limitations gains its third entry (the nine-seat early-seat constants are extrapolated from the six-seat ladder, no nine-handed corpus has touched them), which the Method view renders from model.constants like limitations 16 and 17 and which gates I41/I42\'s idiom byte-compares against docs/METHODOLOGY.md. Measured: the entry costs 267 B of minified policy.mjs and takes modelCode 57,198 B -> 57,465 B against 56K = 57,344 B, over by 121 B. 57K = 58,368 B is measured + 1.57%, against D6\'s calibrated bound of 62K. SHRINK-FIRST, MEASURED IN BYTES, and it did not pay: the entry is already the shortest form that carries the admission - joining the note\'s two source chunks into one literal returns 3 B, trimming `of` to a phrase returns 6 B, and dropping `flagsItExplains` (already dropped, for metaCore\'s sake) returns 38 B of model payload and 0 B of modelCode, so 47 B against a 121 B overrun. Deleting words from the admission to fit a ceiling is choosing the answer, which this repository has ruled on twice. The 263 B the same entry costs data/model.json are NOT a raise: they are spent out of metaCore\'s own headroom, which reads 13,300 B of 13,312 after it - 12 B, now the tightest number in the payload, and the next constant that wants a sentence needs the reserved sub-budget idiom rather than that gap. ',
    /* The per-variant honesty sentence D11 grep-gates. One artifact, one claim: the lite page must
       not carry the full page's, and vice versa.

       FINAL WORDING, WRITTEN AT P5 (§5.2, §10; METHODOLOGY §0, which quotes both sentences and is
       byte-compared against this manifest by D11 clause (e)). The placeholders these replace said
       "nothing that needed a solver", which was already false when they were written: lite ships
       `model.baselineTiers`, and those tiers ARE solver output — quantized, tier-level, and paid
       for as a named D6 sub-budget precisely so lite keeps a vs-GTO colour mode (§5.3). What lite
       does not carry is the strategies they were quantized from, which is the true difference and
       the one D10's negative manifest asserts. Each sentence therefore names what the artifact HAS
       and what it does NOT, so a reader can check it against the file in front of them rather than
       against a claim about a build they cannot see. Both are carried twice — in the provenance
       banner and again on screen in Method -> What this is — and D11 clause (f) requires the second
       copy, because a claim only a `head -6` reader ever sees is not a claim the page makes. */
    claim: 'a self-contained offline page: the measured model, the scored grid, and the equilibrium '
      + 'baseline as quantized tiers with none of the strategies they came from',
  },
  full: {
    name: 'full',
    out: 'index.html',
    regions: ['data', 'taxonomy', 'policy', 'engine', 'eq', 'ring'],
    budgets: { total: 695 * 1024, app: 410 * 1024, appCore: 361 * 1024, modelCode: 57 * 1024, eq: 73 * 1024, ring: 20 * 1024,
      blocks: { gto: 11 * 1024, ev: 12 * 1024, skill: 4 * 1024, topn: 5 * 1024, calib: 6 * 1024, ring: 11 * 1024 } },
    budgetSource: 'modelCode raised 54K -> 56K at v4 S1 to pay for the seat-ladder generalisation of policy.mjs (V4-PLAN §2.1-2.4): measured 56,270 B = 55.0K against 53,376 B before it, cap 56K = measured + 1.9%, tighter than the +3.6% P4 held this same ceiling at and far inside D6\'s +8% bound. SHRINK-FIRST, MEASURED IN BYTES, because §2.7 predicted the deletions would pay for the additions and measured they do not: deleting N_NB / N_BL / NEST_CHAIN, both seat-name offenders and the old two-literal positionDisabled returned 470 B; the structural functions that replace them cost 757 B, ladderConstants and the nine-seat tables 534 B, constants.ladder 291 B, its derived block 229 B, the ring accessors and their threading 629 B, and the seats axis through env / nEff / widthFor / width3For / solve3bet / whyLines 924 B - 3,364 B added against 470 B removed, +2,894 B net. Trimmed 414 B BEFORE the raise, each measured: the anchor and flag prose cut from 340 B to 145 B (-195), ladderConstants\' input-keyed memo replaced by a build-once at module init (-130), SEAT_DISPLAY dropped from the ladder block (-22), seatLabel not shipped (-67). The residue is irreducible: every remaining byte is an exported name the plan\'s §2.2 table or §4 constants table requires. D9, P3, both HELD BELOW measured+5% rather than re-derived up to it (the P3 red '
      + 'team found total quoting a measurement taken before the vs-GTO block landed — '
      + 'docs/refutations/P3.md): total 634K bounds a page measured at 629,312 B (614.6K), 3.2% of '
      + 'headroom where a fresh measured+5% would give 646K; eq 73K = 74,752 B bounds a payload '
      + 'measured at 71,249 B (69.6K), 4.9% above it, one whole-KB step under the 74K measured+5% '
      + 'would round to. A ceiling tighter than its own rule is the conservative direction; the '
      + 'stale figure it replaces was not. '
      + 'app and modelCode are LITE\'s numbers, not a fresh measurement — the application code is '
      + 'the same in both artifacts (full measures 359.7K against lite\'s 359.5K, the difference '
      + 'being one script wrapper and one bridge line), and a measured+5% here would hand the '
      + 'shared app block 17K of headroom lite does not have (V3-PLAN §3.3 adjudication 12). '
      + 'RAISED 634 -> 646K AT THE P4 UI, and the number is not a new one: 646K is exactly what the '
      + 'P3 repair computed as a fresh measured+5% for the pre-P4 page and DECLINED to take, on the '
      + 'reading that a ceiling tighter than its own rule is the conservative direction. The P4 UI '
      + 'grew the full page 13.1K (623.2 -> 636.3K, measured 651,528 B) and it grew INTO that '
      + 'declined headroom, so the raise is a number this repository had already priced rather than '
      + 'one invented to fit. It is still held below the CURRENT measured+5%, which would give 669K: '
      + '646K = 661,504 B is 1.5% above the artifact. `blocks` is shared with lite and is the same '
      + 'code in both artifacts. P5 item 10: `app` follows lite to 392K and `blocks` gains topn 5K '
      + 'for the same reason and by the same rule, and `total` is NOT raised — the sub-cell top-N '
      + 'grew the full page 636.2 -> 641.3K (656,682 B), inside the 646K the P4 UI already priced. '
      + 'P5 CALIBRATION: `app` follows lite to 398K with `blocks.calib` at 6K, and `total` IS raised '
      + '646 -> 660K, which is the first D9 total raise this repository has had to MEASURE rather '
      + 'than take off a shelf. The verdict block costs the full page 11.4K in two pieces that are '
      + 'budgeted separately and stated separately: 6.4K of shared model payload (`model.calibration`, '
      + 'D6\'s fifth reserved sub-budget, and lite pays it too) and 5.2K of Method-view section '
      + '(@block:calib, capped at 6K). Measured 668,417 B = 652.8K; 660K = 675,840 B is 1.1% above '
      + 'the artifact, DELIBERATELY far below the 686K a fresh measured+5% would give, on the '
      + 'standing reading this row settled at P3 and re-applied at P4 — a ceiling tighter than its '
      + 'own rule is the conservative direction. `eq` is untouched at 73K: data/equilibrium.json did '
      + 'not change this phase (69.6K, 4.9% under). '
      + 'RE-MEASURED AT THE P5 METHODOLOGY REWRITE, which spent 1.0K of CORE on the on-screen '
      + 'per-variant claim D11 clause (f) requires — see lite\'s note, and the cost is SHARED '
      + 'because the claim block is the same code in both artifacts: the full page now reads '
      + '669,362 B = 653.7K, so 660K = 675,840 B is 1.0% above the artifact and the ceiling '
      + 'STANDS UNRAISED. Lite\'s `total` is NOT raised either: 597,942 B = 583.9K against 600K, '
      + '2.7% of headroom left. V4 S3: total RAISED 660K -> 695K, the raise §2.7 EXPECTED rather than feared and the only one on this row that was predicted. The full page carries the ring block AND the 18,620 B injected payload on top of the equilibrium: measured 704,433 B = 687.9K against 660K = 675,840 B, over by 28,593 B. 695K = 711,680 B is measured + 1.03%, against a +5% bound of 723K - held below its own rule for the fourth time on this row, the reading P3 settled and P4 and P5 re-applied. eq is UNTOUCHED at 73K: data/equilibrium.json moved +22 B this run (lane K\'s MULTIWAY_DEFERRAL rename in two notes strings) and reads 69.6K, 4.9% under. appCore RAISED 360K -> 361K, app RAISED 398K -> 410K, blocks.ring 11K and ring 20K follow lite\'s numbers and lite\'s reasoning, because they are the same code and the same artifact in both variants - full measures 150 B over lite on appCore, one script wrapper and one bridge line, exactly as it always has. SHRINK-FIRST, MEASURED IN BYTES BEFORE ANY OF IT WAS ASKED FOR (rule R6), 1,257 B recovered across three lanes and this one: S3 cut the ring region\'s shipped HTML comment from 950 B to 242 B (-708) by putting the reasoning in variant.mjs\'s ringInjectedForm docstring, which is build-time and never ships - the eq region\'s own one-line form, taken deliberately; lane U recovered 308 B in four measured steps (solveState through stateOf -83, the local POL in seatLabel/extrapReach -94, one env literal in the page instead of two -92, seatLabel moved out of shared code into @block:ring -39); lane R shrank its own SIM_NMAX / validEqArray / p.nMax cut from +614 B to +373 B (-241). S1\'s shell-range rewrite RETURNED NOTHING to spend: §2.7 predicted the duplicate POSITIONS / N_NB / N_BL / legalPos copies would pay ~0.4 KB and it measured +0.2 K NET (docs/spikes/V4-ladder.md §11) - the prediction is recorded falsified, not patched. Nothing further is available without moving pre-existing bytes into a marked block, which is laundering rather than shrinking. TWO SHRINKS ON THE ARTIFACT ITSELF WERE MEASURED AND DECLINED, with their reasons: rendering data/ring.json\'s vDelta as an array of five pairs indexed by meta.v saves a measured 3,075 B (16.5% of the artifact) but changes the payload shape docs/spikes/V4-ladder.md fixes as the accessor\'s contract, and re-cutting it costs a 1,255 s regeneration of a byte-identical measurement; dropping the note and agree fields (1,740 B) would take the per-cell agreement record D12(b)/(c) get their teeth from off the artifact. A ceiling is not worth either. V4 S5, ONE MORE RAISE AND IT IS THE DOCUMENTS\' OWN: modelCode RAISED 56K -> 57K to pay for METHODOLOGY limitation 20 shipping as DATA rather than as page prose. constants.limitations gains its third entry (the nine-seat early-seat constants are extrapolated from the six-seat ladder, no nine-handed corpus has touched them), which the Method view renders from model.constants like limitations 16 and 17 and which gates I41/I42\'s idiom byte-compares against docs/METHODOLOGY.md. Measured: the entry costs 267 B of minified policy.mjs and takes modelCode 57,198 B -> 57,465 B against 56K = 57,344 B, over by 121 B. 57K = 58,368 B is measured + 1.57%, against D6\'s calibrated bound of 62K. SHRINK-FIRST, MEASURED IN BYTES, and it did not pay: the entry is already the shortest form that carries the admission - joining the note\'s two source chunks into one literal returns 3 B, trimming `of` to a phrase returns 6 B, and dropping `flagsItExplains` (already dropped, for metaCore\'s sake) returns 38 B of model payload and 0 B of modelCode, so 47 B against a 121 B overrun. Deleting words from the admission to fit a ceiling is choosing the answer, which this repository has ruled on twice. The 263 B the same entry costs data/model.json are NOT a raise: they are spent out of metaCore\'s own headroom, which reads 13,300 B of 13,312 after it - 12 B, now the tightest number in the payload, and the next constant that wants a sentence needs the reserved sub-budget idiom rather than that gap. ',
    /* Full's half of the pair (see lite's note above). It names the payload by PATH, because
       `data/equilibrium.json` is the whole of the difference between the two artifacts and a
       reader who wants to check the claim needs to know what to look for. */
    claim: 'a self-contained offline page: the measured model, the scored grid, the same quantized '
      + 'baseline tiers, and in data/equilibrium.json the solved strategies behind them',
  },
};

export const VARIANT_NAMES = Object.keys(VARIANTS);

/** Which variants own a given `@inject:` region — the inverse of VARIANTS[*].regions. */
export function regionOwners(region) {
  return VARIANT_NAMES.filter((v) => VARIANTS[v].regions.includes(region));
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/**
 * Remove every `@only:` block that does not belong to `variant`, and the markers of the ones that
 * do. Returns the stripped text plus a census the build reports and a gate can assert on.
 *
 * @param {string} src
 * @param {string} variant one of VARIANT_NAMES
 * @param {object} [opts]
 * @param {string} [opts.label] what to call the file in error messages
 * @returns {{text:string, kept:number, dropped:number, keptBytes:number, droppedBytes:number,
 *            blocks:Array<{variant:string,line:number,bytes:number,kept:boolean,body:string,
 *                          at:number,end:number}>}}  `at`/`end` are offsets into `src`.
 */
export function stripOnlyBlocks(src, variant, opts = {}) {
  const label = opts.label || 'shell';
  const die = (m) => { throw new VariantError(`${label}: ${m}`); };
  if (!VARIANT_NAMES.includes(variant)) {
    die(`unknown variant ${JSON.stringify(variant)} — known variants are ${VARIANT_NAMES.join(', ')}`);
  }

  /* Pass 1: every marker-shaped token must be a real marker. A `//`-commented one, a stray space
     after the colon, an HTML marker inside a JS comment — all of them silently do nothing under a
     regex that only looks for the strict form, and "silently does nothing" is the failure this
     seam cannot afford. Count first, match second, compare. */
  const loose = [];
  for (let m; (m = LOOSE.exec(src));) loose.push(m.index);
  LOOSE.lastIndex = 0;

  const strict = [];
  for (let m; (m = MARKER.exec(src));) strict.push(m);
  MARKER.lastIndex = 0;

  if (loose.length !== strict.length) {
    const seen = new Set(strict.map((m) => src.indexOf('@', m.index)));
    const bad = loose.find((i) => !seen.has(i));
    const where = bad == null ? '' : ` (first at line ${lineOf(src, bad)}: `
      + `${JSON.stringify(src.slice(Math.max(0, bad - 12), bad + 24))})`;
    die(`found ${loose.length} @only-shaped tokens but only ${strict.length} well-formed markers`
      + `${where} — write them as \`<!-- @only:full -->\` or \`/* @only:lite */\`, closed by `
      + '`@end:only` in the same comment syntax');
  }

  let out = '';
  let at = 0;
  let open = null;
  const blocks = [];

  /* HOW MUCH OF THE LINE A MARKER TAKES WITH IT. Two cases, and the distinction is the difference
     between a clean artifact and one pocked with the blank lines and stray indentation of markers
     that used to be there:
       - a marker ALONE ON ITS LINE takes the whole line — its indentation and its newline — so a
         kept block comes out at the indentation it was authored at and a dropped one leaves no gap.
       - a marker sharing its line with content takes only itself, so `<div><!-- @only:full -->x
         <!-- @end:only --></div>` neither dedents the div nor swallows the line break after it.
     "Alone on its line" means: nothing but whitespace before it, and nothing but whitespace after
     it. Both halves are required — a marker that opens a line but is followed by content on the
     same line would otherwise have its content dedented. */
  const cut = (m) => {
    const startsLine = m.index === 0 || src[m.index - 1] === '\n';
    const endsLine = m[4] != null;
    if (startsLine && endsLine) return [m.index, m.index + m[0].length];
    return [m.index + m[1].length, m.index + m[0].length - (m[4] ? m[4].length : 0)];
  };

  for (const m of strict) {
    const token = m[2] ?? m[3];
    const [cutStart, cutEnd] = cut(m);

    if (token === 'end:only') {
      if (!open) die(`@end:only at line ${lineOf(src, m.index)} closes nothing`);
      const body = src.slice(open.bodyAt, cutStart);
      const kept = open.variant === variant;
      if (kept) out += body;
      /* `body` rides along because the build needs the text of the blocks it DROPPED, not just
         their sizes: S-D §F measured that lite-visible code calling a symbol declared inside a
         dropped block builds clean and ships the dangling call. Naming what was removed is what
         lets build.mjs refuse that (D10's build-time half). */
      blocks.push({
        variant: open.variant, line: open.line, bytes: Buffer.byteLength(body), kept, body,
        at: open.bodyAt, end: cutStart,
      });
      open = null;
      at = cutEnd;
      continue;
    }

    const name = token.slice('only:'.length);
    if (!VARIANT_NAMES.includes(name)) {
      die(`@only:${name} at line ${lineOf(src, m.index)} names no variant — `
        + `known variants are ${VARIANT_NAMES.join(', ')}`);
    }
    if (open) {
      die(`@only:${name} at line ${lineOf(src, m.index)} opens inside the @only:${open.variant} `
        + `block opened at line ${open.line} — @only blocks do not nest (write two siblings)`);
    }
    out += src.slice(at, cutStart);
    open = { variant: name, line: lineOf(src, m.index), bodyAt: cutEnd };
    at = cutEnd;
  }

  if (open) die(`@only:${open.variant} opened at line ${open.line} is never closed by @end:only`);
  out += src.slice(at);

  const keptB = blocks.filter((b) => b.kept);
  const dropB = blocks.filter((b) => !b.kept);
  return {
    text: out,
    kept: keptB.length,
    dropped: dropB.length,
    keptBytes: keptB.reduce((s, b) => s + b.bytes, 0),
    droppedBytes: dropB.reduce((s, b) => s + b.bytes, 0),
    blocks,
  };
}

/**
 * THE THIRD SEAM, and it is a MEASURING TAPE rather than a switch.
 *
 * `@block:<name>` … `@end:block` marks a region of source that ships in every variant — nothing is
 * stripped from any artifact by it — so that the build can compile the shell a SECOND time with
 * those regions removed and report what the named feature costs. V3-PLAN §3.3's adjudication 12
 * requires that a raise to the app budget be stated, paid, and visible to the gate: the vs-GTO
 * colour mode is marked `@block:gto`, the app ceiling was raised by its measured size + 5%, and a
 * `core` ceiling holds everything else to the number it faced before the raise. Without the second
 * compile the two readings would be an assertion; with it they are a measurement the build prints
 * on every run.
 *
 * WHY NOT REUSE `@only:`. Those blocks are variant-conditional and their bytes are a fact about the
 * artifact; these ship everywhere and their bytes are a fact about a FEATURE. Overloading one
 * marker with both meanings would make "which lines are in this file" depend on which question was
 * being asked, and D10's negative manifest reads the `@only:` census directly.
 *
 * The opening marker may carry prose after the name (the mode's block is a thirty-line comment),
 * so the scan is by delimiter rather than by regex: the marker opens at `/* @block:<name>` or
 * `<!-- @block:<name>` and the region ends at the matching `@end:block` in the same comment syntax.
 * Nesting is refused for the same reason `@only:` refuses it.
 *
 * @param {string} src
 * @param {string} name the block name, e.g. 'gto'
 * @param {object} [opts]
 * @returns {{text:string, blocks:number, bytes:number}} `bytes` is the SOURCE size removed; what
 *          the build reports is the difference between two COMPILED shells, which is smaller.
 */
export function stripMarkedBlocks(src, name, opts = {}) {
  const label = opts.label || 'shell';
  const die = (m) => { throw new VariantError(`${label}: ${m}`); };
  const opens = [`/* @block:${name}`, `<!-- @block:${name}`];
  const closes = ['/* @end:block */', '<!-- @end:block -->'];
  let out = '', at = 0, blocks = 0, bytes = 0;
  for (;;) {
    let i = -1, kind = -1;
    for (let k = 0; k < opens.length; k++) {
      const j = src.indexOf(opens[k], at);
      if (j >= 0 && (i < 0 || j < i)) { i = j; kind = k; }
    }
    if (i < 0) break;
    const close = closes[kind];
    const j = src.indexOf(close, i);
    if (j < 0) die(`@block:${name} opened at line ${lineOf(src, i)} is never closed by @end:block`);
    const body = src.slice(i, j + close.length);
    for (const o of opens) {
      if (body.indexOf(o, 1) > 0) die(`@block:${name} at line ${lineOf(src, i)} contains another one — marked blocks do not nest`);
    }
    /* a region alone on its lines takes its whole lines with it, so the second compile does not
       differ from the first by a trail of blank lines the first one never had */
    let a = i, b = j + close.length;
    while (a > 0 && (src[a - 1] === ' ' || src[a - 1] === '\t')) a--;
    if (a === 0 || src[a - 1] === '\n') { if (src[b] === '\r') b++; if (src[b] === '\n') b++; } else a = i;
    out += src.slice(at, a);
    bytes += Buffer.byteLength(src.slice(a, b));
    at = b;
    blocks++;
  }
  if (!blocks) return { text: src, blocks: 0, bytes: 0 };
  out += src.slice(at);
  return { text: out, blocks, bytes };
}

/**
 * The `@inject:` region manifest, read off the STRIPPED source. This is gate D10's build-time half:
 * a lite build that can still see an `@inject:eq` marker refuses, and a full build missing one
 * refuses too — so neither "the full-only payload leaked into lite" nor "the full artifact shipped
 * without its payload" can happen quietly.
 *
 * @param {string} strippedSrc
 * @param {string} variant
 * @param {object} [opts]
 * @returns {string[]} the regions to fill, in VARIANTS[variant].regions order
 */
export function regionManifest(strippedSrc, variant, opts = {}) {
  const label = opts.label || 'shell';
  const spec = VARIANTS[variant];
  const present = new Set();
  for (const m of strippedSrc.matchAll(/\/\*\s*@inject:([a-z0-9-]+)\s*\*\//g)) present.add(m[1]);

  const missing = spec.regions.filter((r) => !present.has(r));
  if (missing.length) {
    throw new VariantError(`${label}: the ${variant} build needs @inject:${missing.join(', @inject:')}`
      + ` — marker${missing.length === 1 ? '' : 's'} not found`);
  }
  const extra = [...present].filter((r) => !spec.regions.includes(r));
  if (extra.length) {
    const owners = extra.map((r) => `${r} (${regionOwners(r).join('/') || 'no variant'})`);
    throw new VariantError(`${label}: the ${variant} build must not contain @inject:${extra.join(', @inject:')}`
      + ` — ${owners.join(', ')}. Wrap the region in an \`@only:\` block for the variant that owns it.`);
  }
  return spec.regions;
}

/**
 * Declarations a text introduces at any nesting depth: `function f`, `const f =`, `let f =`,
 * `var f =`, and `class f`. Deliberately crude — this is a name census, not a scope analysis — and
 * crude in the safe direction: over-collecting a name only ever means the check below decides a
 * symbol IS declared in the kept text and stays quiet, which is the same answer it gives today.
 */
const DECL = /(?:^|[^\w$.])(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=)/g;

function declaredNames(text) {
  const names = new Set();
  for (const m of text.matchAll(DECL)) names.add(m[1] || m[2] || m[3]);
  return names;
}

/**
 * THE ONE GAP S-D MEASURED, closed at the seam that creates it.
 *
 * Stripping is textual and runs before parsing, so lite-visible code that calls a function declared
 * inside an `@only:full` block **builds clean**: the remainder parses, minifies, passes every size
 * and refusal gate, and then throws in the browser — in the artifact that is not allowed to break.
 * `--check` cannot see it (the artifact is exactly what the build produced), and only a per-variant
 * smoke run catches it afterwards. docs/spikes/S-D.md §F recorded that as the boundary of what a
 * text seam can prove.
 *
 * It is not, in fact, the boundary. The build knows two things a general free-identifier lint would
 * have to rediscover: exactly which names this variant REMOVED, and the full text it KEPT. That is
 * enough for the case that actually happens, without a scope analysis jsmin does not do:
 *
 *   a name declared only inside a block this variant dropped, and CALLED in the text it kept.
 *
 * Scoped to CALL sites (`name(`) rather than bare references on purpose. A call is unambiguous —
 * markup prose and CSS do not call functions — whereas a bare identifier match would fire on the
 * word appearing in a sentence. Bare references to dropped *data* (`EQUILIBRIUM`) are covered from
 * the other side, by gate D10's negative manifest over the built artifact; between the two, the
 * dangling call and the dangling datum are both refused.
 *
 * The false-positive guard is the `declaredNames(strip.text)` subtraction: a common name that a
 * full-only block happens to reuse (`render`, `fmt`) is only reported if the kept text does not
 * declare it too — i.e. only when the call really would resolve to nothing.
 *
 * BOTH LINE NUMBERS ARE SOURCE LINE NUMBERS, and that is why `src` is a parameter rather than the
 * function just reading `strip.text`. The declaration's line comes from the original file; if the
 * call site's line came from the STRIPPED text, one error message would carry two line numbers in
 * two different coordinate systems, several hundred lines apart in a 415 KB shell, with nothing
 * saying so. Cheap to get right: the call is located in the original, skipping any hit that falls
 * inside a block this variant dropped (those are the definition's own recursive calls, not
 * dangling ones).
 *
 * @param {{text:string, blocks:Array<{variant:string,line:number,kept:boolean,body:string,
 *          at:number,end:number}>}} strip  the return value of stripOnlyBlocks
 * @param {string} src the ORIGINAL source those blocks were stripped from
 * @returns {Array<{name:string, fromVariant:string, fromLine:number, line:number}>}
 */
export function danglingSymbols(strip, src) {
  const dropped = strip.blocks.filter((b) => !b.kept);
  if (!dropped.length) return [];
  const kept = declaredNames(strip.text);
  const inDropped = (i) => dropped.some((b) => i >= b.at && i < b.end);
  const out = [];
  const seen = new Set();
  for (const b of dropped) {
    for (const name of declaredNames(b.body)) {
      if (kept.has(name) || seen.has(name)) continue;
      if (!new RegExp(`(?:^|[^\\w$.])${name}\\s*\\(`).test(strip.text)) continue;
      const call = new RegExp(`(?:^|[^\\w$.])${name}\\s*\\(`, 'g');
      let at = null;
      for (let m; (m = call.exec(src));) {
        if (!inDropped(m.index)) { at = m.index + m[0].indexOf(name); break; }
      }
      seen.add(name);
      out.push({
        name,
        fromVariant: b.variant,
        fromLine: b.line,
        line: at === null ? b.line : src.slice(0, at).split('\n').length,
      });
    }
  }
  return out;
}

/**
 * THE RING'S INJECTED FORM — ONE definition, used by the build that emits it and by the gate that
 * budgets it (V4-PLAN §2.4, D12(d)). Two copies of this string is the defect the pin exists to
 * prevent: a build emitting `MODEL.ring = …` while D12(d) measures `const RING = …` would bound a
 * payload the artifact does not carry, and the ceiling would be honest about the wrong number.
 *
 * IT ASSIGNS, IT DOES NOT DECLARE, and that is not a style choice. `src/shell.html`'s main script
 * declares `var RING = null` at its own top level: a global `const RING` in the injected script is
 * a SyntaxError against that `var`, and a `window.RING = …` is nulled by the `var` before the page
 * reads it. `MODEL.ring` is the seam docs/spikes/V4-ladder.md specified and the one the shell
 * already reads. The region sits after `@inject:data`, which is what declares `MODEL`.
 *
 * It lives HERE and not in `scripts/lib/ring.mjs` because that file's bytes are hashed into
 * `data/ring.json`'s `meta.generatorHash`: a line added there reddens D12(a) and costs a 21-minute
 * regeneration of an artifact that has not changed. This module is not hashed by anything.
 *
 * @param {string} raw the bytes of data/ring.json
 * @returns {string} exactly what `scripts/build.mjs` splices between the ring markers
 */
export const ringInjectedForm = (raw) => `MODEL.ring = ${JSON.stringify(JSON.parse(raw))};`;
