# Testing Strategy

The testing strategy follows an Antithesis-style mindset: prefer a small number of semantic system laws over brittle snapshot trivia.

## System Laws

1. Lesson plans preserve pedagogical order.
   - orientation comes before formal core
   - practice appears before final reflection
   - no phase is empty

2. Policy mutation stays inside valid bounds.
   - every scalar remains within `[0, 1]`
   - `exerciseCount` remains an integer within `[1, 5]`

3. Benchmark scores stay bounded and interpretable.
   - each per-topic score stays within `[0, 100]`
   - confusion stays within `[0, 1]`
   - whatever was not measured is unknown, never 0

4. Only the two gates change teaching.
   - a candidate is activated only when validation and holdout both pass, and both are verified again before it teaches
   - a holdout is recorded as used before it is run
   - `--force` skips the cooldown and nothing else
   - `bench`, `evolve`, `prompt-evolve` and `improve` leave the active policy and the source prompts as they are

5. The end-to-end artifact pipeline is durable.
   - scaffold -> plan -> map -> benchmark -> evolve -> prompt-evolve creates readable artifacts and persisted state
   - a state file that cannot be read is kept, and two writers never lose each other's change

6. Prompt evolution accepts only a higher score.
   - revisions are scored on voice, diagnosis, verification, retrieval, transfer, and structure, all by the same scorer
   - the winner must beat the alternatives under the pairwise preference rule and the prompt it started from
   - prompt evolution writes both a report and an evolved prompt snapshot

7. Only the learner's own words describe the learner.
   - attached files, quoted passages, quiz reports and imported context are never recalled, remembered or read as a reaction

## Test Forms

### Property Tests

- randomized policies and topic inputs should always produce coherent lesson plans
- repeated benchmark runs on fixed seeds should remain deterministic

### Fuzz Tests

- random topic strings, random policies, and repeated map generation should not crash
- outputs should remain non-empty and bounded

### Acceptance Tests

- run the full local artifact pipeline in a temporary directory
- verify that plans, maps, benchmark reports, evolution reports, prompt-evolution artifacts, trace files, and policy state are all created

### Prompt-Evolution Tests

- assert that prompt scoring rewards explicit learner voice, diagnosis, retrieval, verification, and transfer instructions
- assert that the PROSPER-style selector prefers balanced multi-objective candidates over narrow ones
- assert that `prompt-evolve` writes a report and evolved prompt snapshot without mutating the checked-in source prompt
- assert that later runs repeat no instruction a prompt already has

## Future Antithesis Workload

The next step is a stateful workload that mutates topics and policies over long sequences:

- create scaffold
- benchmark
- evolve
- prompt-evolve
- benchmark again
- generate maps for multiple topics
- switch focus topic
- restore prior policy
- assert no artifact corruption and no out-of-range policy fields

That workload should pair `always` invariants with explicit reachability evidence so a green run cannot simply mean "the interesting path never happened."
