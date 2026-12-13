---- MODULE BeamDecision ----
\* Decision-dispatch safety model for Beam's pool scan cycle.
\*
\* Mirrors the gate order in engine/risk-service.ts (evaluateRisk:213-229),
\* engine/entry-gates.ts (evaluateEntryGates:225), the wallet safety pause
\* (engine/autonomous-runtime.ts:28-37) and paper validation
\* (engine/risk-service.ts:863), as applied by the dispatch tail in
\* engine/program.ts (risk rejection :10936, paper validation :11058,
\* dispatch :11230). Docs: docs/state-machines.md.
\*
\* Mutation testing: scripts/check-verification.mjs copies this spec and
\* deletes one GATE-marked conjunct per mutant, asserting the named
\* invariant breaks (verification/expectations.json). (Cfg-constant
\* switches were tried first; everystate 0.4.11 fails successor
\* generation when a guarding constant is FALSE.)
EXTENDS Naturals
CONSTANTS
  Pools,                  \* {p1, p2}
  MaxPerPool              \* 2 (program.ts maxPositionsPerPool default)
VARIABLES
  openCount,              \* [Pools -> 0..4] (4 = hard model bound, cap is 2)
  enteredThisCycle,       \* SUBSET Pools
  exitedThisCycle,        \* SUBSET Pools
  cycleEnters,            \* [Pools -> 0..2]
  mode,                   \* {"paper", "live", "shadow"}
  paused,                 \* wallet safety pause armed
  paperDaysOk,            \* paper-validation satisfied
  confOk, sizeOk, allocOk, entryInputsOk, \* entry-gate inputs for the next ENTER (environment-set)
  \* History latches: once TRUE, an invariant is violated. Reset never.
  \* (IF-form assignments in Enter: everystate 0.4.11 fails successor
  \* generation for `x' = x \/ e` when `e` would flip x to TRUE.)
  riskDeniedSeen,         \* ENTER dispatched while risk denied
  pausedEnterSeen,        \* ENTER dispatched while paused (non-shadow)
  entryGateSeen,          \* ENTER dispatched while entry gates fail
  liveNoPaperSeen,        \* live ENTER dispatched without paper validation
  enterAfterExitSeen      \* ENTER dispatched after EXIT in same cycle

ASSUME /\ Pools = {"p1", "p2"}
       /\ MaxPerPool \in 1..2

\* risk-service.ts:27: EXIT is always approved; ENTER/REBALANCE need
\* confOk /\ sizeOk /\ allocOk. Entry gates (entry-gates.ts:225: fee/IL,
\* gas, score) are the separate entryInputsOk input. (Inlined in Enter below
\* rather than operator calls: everystate 0.4.11 successor generation
\* mishandles them in primed assignments.)

Init ==
  /\ openCount = [p \in Pools |-> 0]
  /\ enteredThisCycle = {}
  /\ exitedThisCycle = {}
  /\ cycleEnters = [p \in Pools |-> 0]
  /\ mode \in {"paper", "live", "shadow"}
  /\ paused \in {TRUE, FALSE}
  /\ paperDaysOk \in {TRUE, FALSE}
  /\ confOk \in BOOLEAN
  /\ sizeOk \in BOOLEAN
  /\ allocOk \in BOOLEAN
  /\ entryInputsOk \in BOOLEAN
  /\ riskDeniedSeen = FALSE
  /\ pausedEnterSeen = FALSE
  /\ entryGateSeen = FALSE
  /\ liveNoPaperSeen = FALSE
  /\ enterAfterExitSeen = FALSE

CycleTick ==
  /\ enteredThisCycle' = {}
  /\ exitedThisCycle' = {}
  /\ cycleEnters' = [p \in Pools |-> 0]
  /\ UNCHANGED <<openCount, mode, paused, paperDaysOk, confOk, sizeOk, allocOk, entryInputsOk,
                 riskDeniedSeen, pausedEnterSeen, entryGateSeen,
                 liveNoPaperSeen, enterAfterExitSeen>>

\* Environment: the next ENTER's gate inputs are arbitrary (adversarial).
Inputs ==
  /\ confOk' \in BOOLEAN
  /\ sizeOk' \in BOOLEAN
  /\ allocOk' \in BOOLEAN
  /\ entryInputsOk' \in BOOLEAN
  /\ UNCHANGED <<openCount, enteredThisCycle, exitedThisCycle, cycleEnters,
                 mode, paused, paperDaysOk, riskDeniedSeen, pausedEnterSeen,
                 entryGateSeen, liveNoPaperSeen, enterAfterExitSeen>>

Enter(p) ==
  /\ openCount[p] < 4
  /\ (confOk /\ sizeOk /\ allocOk)                    \* GATE:risk
  /\ (~paused \/ mode = "shadow")                    \* GATE:pause
  /\ openCount[p] < MaxPerPool                       \* GATE:per-pool-cap
  /\ cycleEnters[p] = 0                              \* GATE:one-enter
  /\ p \notin exitedThisCycle                        \* GATE:no-reenter
  \* Live dispatch requires paper validation; paper/shadow never broadcast.
  /\ (mode /= "live" \/ paperDaysOk)                 \* GATE:paper
  /\ entryInputsOk                                   \* GATE:entry-gates
  /\ openCount' = [openCount EXCEPT ![p] = @ + 1]
  /\ enteredThisCycle' = enteredThisCycle \cup {p}
  /\ cycleEnters' = [cycleEnters EXCEPT ![p] = @ + 1]
  /\ riskDeniedSeen' = IF ~(confOk /\ sizeOk /\ allocOk) THEN TRUE ELSE riskDeniedSeen
  /\ pausedEnterSeen' = IF (paused /\ mode /= "shadow") THEN TRUE ELSE pausedEnterSeen
  /\ entryGateSeen' = IF ~entryInputsOk THEN TRUE ELSE entryGateSeen
  /\ liveNoPaperSeen' = IF (mode = "live" /\ ~paperDaysOk) THEN TRUE ELSE liveNoPaperSeen
  /\ enterAfterExitSeen' = IF (p \in exitedThisCycle) THEN TRUE ELSE enterAfterExitSeen
  /\ UNCHANGED <<exitedThisCycle, mode, paused, paperDaysOk,
                 confOk, sizeOk, allocOk, entryInputsOk>>

Exit(p) ==
  /\ openCount[p] > 0
  /\ openCount' = [openCount EXCEPT ![p] = @ - 1]
  /\ exitedThisCycle' = exitedThisCycle \cup {p}
  /\ UNCHANGED <<enteredThisCycle, cycleEnters, mode, paused, paperDaysOk,
                 confOk, sizeOk, allocOk, entryInputsOk,
                 riskDeniedSeen, pausedEnterSeen, entryGateSeen,
                 liveNoPaperSeen, enterAfterExitSeen>>

Pause ==
  /\ paused' = TRUE
  /\ UNCHANGED <<openCount, enteredThisCycle, exitedThisCycle, cycleEnters,
                 mode, paperDaysOk, confOk, sizeOk, allocOk, entryInputsOk,
                 riskDeniedSeen, pausedEnterSeen,
                 entryGateSeen, liveNoPaperSeen, enterAfterExitSeen>>

Resume ==
  /\ paused' = FALSE
  /\ UNCHANGED <<openCount, enteredThisCycle, exitedThisCycle, cycleEnters,
                 mode, paperDaysOk, confOk, sizeOk, allocOk, entryInputsOk,
                 riskDeniedSeen, pausedEnterSeen,
                 entryGateSeen, liveNoPaperSeen, enterAfterExitSeen>>

Next ==
    CycleTick
    \/ Inputs
    \/ (\E p \in Pools: Enter(p) \/ Exit(p))
    \/ Pause
    \/ Resume

vars == <<openCount, enteredThisCycle, exitedThisCycle, cycleEnters, mode,
           paused, paperDaysOk, confOk, sizeOk, allocOk, entryInputsOk, riskDeniedSeen,
           pausedEnterSeen, entryGateSeen, liveNoPaperSeen,
           enterAfterExitSeen>>

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ openCount \in [Pools -> 0..4]
  /\ enteredThisCycle \subseteq Pools
  /\ exitedThisCycle \subseteq Pools
  /\ cycleEnters \in [Pools -> 0..2]
  /\ mode \in {"paper", "live", "shadow"}
  /\ confOk \in BOOLEAN /\ sizeOk \in BOOLEAN /\ allocOk \in BOOLEAN
  /\ entryInputsOk \in BOOLEAN

\* --- Invariants (the deliverable) ---
NoEnterWhenRiskDenied == ~riskDeniedSeen
NoEnterWhilePaused    == ~pausedEnterSeen
NoEnterWhenEntryGatesFail == ~entryGateSeen
NoLiveEnterWithoutPaperValidation == ~liveNoPaperSeen
NoReenterAfterExitThisCycle == ~enterAfterExitSeen
PerPoolCap            == \A p \in Pools: openCount[p] <= MaxPerPool
OneEnterPerPoolPerCycle == \A p \in Pools: cycleEnters[p] <= 1
====
