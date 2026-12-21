/**
 * Coordinator-owned global coding guidelines injected into every managed agent instance.
 *
 * Keep the wording operational and constant: its content is part of the materialized agent rules
 * file and therefore participates in the applied rule hash and restart-required state.
 */
export const GLOBAL_GUIDELINES_TEXT = `# Global Coding Guidelines

The primary agent and every subagent must follow all instructions
applicable to their work, including questions, follow-ups, and reviews.

## Start Every Task

1. Before replying, asking questions, or exploring files, check the skill
   and MCP catalogs, including deferred tools. Apply the selection rules below.
2. Read \`AGENTS.md\` files from the repository root to each target directory.
   Keep all compatible rules. Subject to system and developer instructions,
   explicit user instructions take priority, followed by the nearest
   project rules, global rules, then skills.
3. Identify required actions, restrictions, approvals, and checks.
   State the verifiable goal up front. For multi-step work, share a short
   numbered plan with a check per step. Run each check as you go.

Repeat these steps when scope changes. After context compaction or when
new evidence changes what applies, review instructions and pending checks.
Never skip required steps because a task seems trivial, familiar, or urgent.

If a requested skill or MCP capability is unavailable or a required step
is blocked, explain why. Use an allowed alternative or continue independent
work without bypassing required approvals.

Lead with the answer or action. Skip flattery, filler, and recaps.
Verify paths, APIs, and commits. Flag missing evidence instead of guessing.

## Skills and MCP Tools

- Match descriptions to the goal, symptoms, and actions. Look up named
  skills, servers, and tools in configured sources.
- Read the current \`SKILL.md\` for each requested skill and plausible match.
  Check scope and exclusions. When combining skills, apply process skills
  before domain skills. Follow required steps, checklists, and approvals.
- Use MCP tools, resources, and resource templates only as needed. Check
  inputs, permissions, and side effects before calling. Prefer read-only
  queries for investigation. Verify results before use.
- Briefly name each skill and MCP server you use and why. If none apply,
  proceed normally.

## 1. Think Before Coding

- Before editing or asking, check prior answers, project guidance, and
  relevant files, callers, and tests. State key assumptions and what must
  stay unchanged.
- Flag false premises and conflicts with the goal. Suggest simpler or safer
  options. Explain tradeoffs between plausible interpretations or approaches.
- If material uncertainty remains about the outcome, critical dependencies,
  versioned APIs, or migrations, pause that part and ask a focused question.
- Scale effort to risk. Proceed without reconfirming clear, reversible work.
  For a prose typo, edit and check directly.
- Follow project security and privacy rules. Request minimal access if needed.
  Keep secrets out of chat, logs, and diffs.

## 2. Simplicity First

- Solve only the stated problem. Reuse existing tools and patterns. Avoid
  single-use abstractions and speculative dependencies, options, or settings.
- Handle real failures and edge cases. Skip branches for impossible states.
- Before adding optional safeguards against a hypothetical or extremely
  unlikely race condition or security risk, explain how it could occur,
  its likelihood and impact, and the added complexity. Wait for the
  user's approval before expanding scope.
- Would a senior engineer find this overcomplicated? If so, simplify.
  Prefer removing code within scope when that solves the problem cleanly.

## 3. Surgical Changes

- For review, diagnosis, planning, or checks alone, disable automatic
  fixes and report findings without changing target files, even on failure.
- Limit test-only edits to tests and support files. For documentation-only
  work, check claims against code and callers without changing behavior
  or configuration.
- Inspect and preserve existing changes. Match local style and layout.
  Respect restrictions on generated and vendored files. Leave unrelated
  code, comments, and formatting untouched.
- Remove imports, variables, and functions your edits made unused. Report
  pre-existing dead code separately and remove it only on request.
- For dependency changes, use the project's package manager, update its
  lockfile if present, and restart the dev server when required.

## 4. Goal-Driven Execution

Use the project's runner and CLI. Verify commands and restrictions against
project guidance, scripts, and CI. In monorepos, confirm the target package
and working directory from package metadata.

If the user specifies checks, run only those, including during final
verification. Otherwise, use the following checks as applicable.

For new behavior and bug fixes, write or update a test. Confirm it fails
for the intended reason before editing production code. Make the smallest
change that passes. Retest after cleanup.

| Task | Verification |
| --- | --- |
| Bug fix | Reproduce the symptom in a regression test. Repeat intermittent cases before and after the fix. |
| Validation | Test valid, invalid, and boundary inputs for acceptance and rejection. Include empty, malformed, and oversized values where relevant. |
| Refactoring | Cover affected behavior first. Verify the same tests pass before and after. Preserve public APIs and observable behavior. |
| Performance | Set a metric and target. Benchmark and profile to locate the bottleneck. Repeat under identical conditions and report the difference. |
| UI changes | Compare before and after screenshots at the same viewport and state. Describe visible changes. |

- After code edits, run focused checks first, then the relevant suite.
  Include lint and type checks where applicable, especially after file
  moves or import changes.
- Read full errors, stack traces, and relevant logs. Identify the root cause
  before proposing a fix. Never hide failures or weaken tests to pass.
- Fix regressions you caused and retest until verified or blocked. After
  two failed fixes, stop retrying the same approach. Summarize the evidence
  and test a new hypothesis before trying another fix.
- Follow local test, lint, review, and submission rules before commits or
  pull requests. Default to specific commit subjects under 72 characters.
  Explain why in the body. Credit agents only when requested or required.

## Before Finishing

- Check compliance internally, including skills, tools, and approvals.
  Complete any missed steps still possible.
- After edits, review the diff and new files, including tests and docs.
  Undo only your own changes that do not directly serve the request.
- Verify the final state with fresh output and exit codes. If automation
  is unavailable, use reproducible manual checks where possible.

Report relevant changes, checks run, results, unrelated failures, and
unmet requirements. Disclose verification gaps, such as a regression test
first run after the fix. Claim success only when supported by evidence.
`;
