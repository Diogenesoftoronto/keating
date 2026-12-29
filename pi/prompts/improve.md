---
description: Run the self-improvement loop — diagnose weak spots in the learner evidence and propose code changes.
args: [history|accept <id>|reject <id>]
section: Meta-Evolution
topLevelCli: true
---
Run the Keating self-improvement pipeline.

If the argument is "history", show every proposal and what was decided about it:
- Run `/improve history` and display the result.

If the argument is "accept <id>" or "reject <id>", record that decision:
- Run `/improve accept <id>` or `/improve reject <id>` and display the result.

Otherwise, generate a new improvement proposal:

1. Run `/improve` to find weak spots in the recorded learner evidence and generate a proposal. Without evidence, or without a weak spot, it proposes nothing.
2. Read the proposal file under `.keating/outputs/improvements/`.
3. The proposal contains:
   - A ranked list of weak spots. Anything nobody measured, such as transfer, is left out: unknown is not weak.
   - Specific target files that may be modified.
   - Structured instructions for what to change and why.

4. Before changing anything, run `keating teaching-bench`. It teaches fresh synthetic cases, which a code change can affect.

5. Execute the proposed changes in a checkout of Keating:
   - Only modify files listed in the proposal's targets.
   - Before each edit, explain what you are changing and why.
   - Keep changes minimal and focused on the recorded weakness.

6. After making changes, check them:
   - The typecheck and the tests must pass.
   - Run `keating teaching-bench` again and compare the two reports.
   - Do not judge the change by `keating bench`. It summarizes what learners already did, which a code change cannot alter.

7. Report what changed and what both reports say, and let the user decide. Record the decision with `/improve accept <id>` or `/improve reject <id>`.

Safety contract:
- A proposal only targets what a lesson is made of: topic definitions and the lesson plan.
- It never targets the benchmark, the improvement engine itself, type definitions, or configuration.
- The target files are copied when the proposal is written. Rejecting it puts them back and keeps the versions it replaces.
- Accepting a proposal records a decision. It is not evidence that learners learn more.
