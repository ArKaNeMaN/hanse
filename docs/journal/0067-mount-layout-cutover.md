# 0067 - Mount layout cutover

Status: implemented and verified. Design review `oracle` PASS after three rounds (all findings
folded); plan review `momus` OKAY WITH FIXES (all findings folded). Owner decisions are recorded in
[`docs/open-questions.md`](../open-questions.md) (stage `0054-mount-layout-cutover`). Not deployed.

## What shipped

- **Mounts are authoritative.** The app container no longer nests either leaf under
  `<containerAgentsRoot>`. It now mounts the per-app `HANSE_HOST_MOUNTS` leaves read-only at fixed
  non-legacy targets: `<mounts>/<project>/<app>/attachments` -> `/run/hanse/attachments` and
  `<mounts>/<project>/<app>/git` -> `/run/hanse/git/app`. The one-shot git sandbox keeps the same
  `/run/hanse/git/app` target; both use the shared `src/shared/mounts.ts` constants.
- **Coordinator env and visible roots match the binds.** The coordinator materializes git
  credentials into the mounts git leaf with `visibleDir=/run/hanse/git/app`, so
  `GIT_CONFIG_GLOBAL`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, and `HANSE_CREDENTIALS_DIR` are the paths the
  app container actually sees. `attachmentVisibleRoot` returns `/run/hanse/attachments` in
  runner+mounts mode (gated on `mountsHome`) and keeps the old supervisor/no-mounts paths. The
  manifest, delivery, and chat send path thread `mountsHome` through the same helper.
- **Validation and security.** Runner validation allows the fixed `/run` git root only for
  `GIT_CONFIG_GLOBAL`, `GIT_ASKPASS`, `HANSE_CREDENTIALS_DIR`, and the parsed `GIT_SSH_COMMAND` path,
  and only when `hostMountsAppDir` is present. It also requires the final two `hostMountsAppDir`
  segments to equal the app's agents-root segments (`mount_source_unsafe` on mismatch).
  `hostPathForSpecEnv` maps the fixed path back to `<hostMountsAppDir>/git`. `credentialDenyPatterns`
  appends `/run/hanse/git/app/*` after the existing four deny patterns (deduped when it equals the
  legacy home dir). `ATTACHMENTS_POLICY_VERSION` is `4`, so the changed roots surface the existing
  restart-required marker.
- **Best-effort importer.** The legacy importer is no longer a startup gate. It fills only a
  missing/empty mounts leaf and keeps a populated destination on divergence, logging
  `runner_layout_conflict` once and recording the app as handled. Empty legacy leaves are absent. A
  corrupt marker logs `runner_layout_marker_invalid` and the pass continues; per-app errors are
  logged via `onError` and counted as `failed`; marker-write failures are logged and do not abort the
  pass. `serve` logs an unexpected top-level importer failure and continues instead of exiting `1`.
  The marker is written only when at least one app was recorded; `alreadyDone` is true only for a
  readable marker with no migration or failures.
- **Runner API 4.** `src/shared/runner-api.ts` and `src/runner/versions.ts` are `4`/`4`/`4` and `4`/`4`;
  the runner image labels are `org.hanse.api.min/max="4"`. A mixed coordinator/runner pair is refused
  at the handshake, enforcing the same-tag move and no runner-only rollback.

## Incident addressed

After an app created in the new mounts layout started once, Docker created empty root-owned legacy
directories under the agents root for the nested bind targets. On the next `hanse serve`, the
importer saw an empty legacy leaf beside a populated mounts leaf and exited `1` with
`runner_layout_conflict`, crash-looping before HTTP. The cutover removes the nested targets so
Docker cannot create those dirs, and the importer can no longer abort startup if a legacy/mounts
divergence is found.

## Owner decisions

Old operator attachments may be lost but new attachments must work; mounts is authoritative; keep a
best-effort non-aborting importer (deleting it is the fallback); `show_image`/`send_file` keep their
existing roots and do not accept `/run/hanse/attachments` in this stage; runner API 4 moves
coordinator and runner together with no runner-only rollback; the full delivery cycle was authorized;
no push and no deployment.

## Verification

- Focused suites: `test/runner-containers`, `runner-validate`, `manager`, `attachments`,
  `permission-policy`, `config`, `runner-handshake`, `cli`, `runner-git`, `agent-media`,
  `agent-file` - `371 passed` (11 files).
- `npm run lint` - green.
- `npm run typecheck` - green.
- `npm run typecheck:ui` - green.
- `npm test` (`vitest run --maxWorkers=2`, used to keep the host memory stable) - 311 files passed,
  4 skipped; 4615 tests passed, 4 skipped.
- `npm run build` - green; `npm run check:ui` - 97 SFCs, sentinel present.
- `npm run check:sensitive` - passed.
- `npm run test:e2e` - not required: no rendered route or client surface changed.
- The required Docker/runtime check that a real app container sees both `/run` binds was not run in
  this environment (no deployment; `srv1` untouched). It remains a named deploy-runbook step.

## Residuals and accepted limits

- `show_image`/`send_file` do not accept `/run/hanse/attachments`; operator attachments remain
  readable through normal file tools under the allow-root. This was already the effective behavior
  after the mounts split; a follow-up may map the mounts root into agent-media.
- Pre-existing legacy `agents/<p>/<a>/{attachments,home/.config/hanse/git}` dirs remain inside the
  rw agents-root bind. They are no longer created; depending on ownership they may be agent-writable.
  The importer reads them only, and a recovery copy can import agent-written files only when the
  mounts leaf is missing/empty. Operators may remove leftover root-owned dirs as host root after a
  backup; no destructive cleanup was added.
- A still-running pre-cutover container cannot read a new `/run/hanse/attachments` manifest path until
  it is restarted. Restart running apps before sending new attachments.
- The importer may delay listening while hashing a first/large legacy tree; the marker keeps later
  starts fast. The 300 s `start_period` is a grace, not a bound.
- Rollback is image-only for both coordinator and runner, to a revision that contains the
  empty-legacy hotfix; a pre-hotfix rollback can reintroduce the crash loop.

## Files

- Server/shared: `src/shared/mounts.ts`, `src/shared/runner-api.ts`, `src/runner/server.ts`,
  `src/runner/validate.ts`, `src/runner/versions.ts`, `src/agent/spec.ts` (comment only),
  `src/opencode/manager.ts`, `src/opencode/policy.ts`, `src/attachments/paths.ts`,
  `src/attachments/manifest.ts`, `src/attachments/delivery.ts`, `src/http/chat.ts`,
  `src/coordinator/runner-layout-migration.ts`, `src/cli/commands.ts`, `Dockerfile`.
- Tests: `test/runner-containers.test.ts`, `test/runner-validate.test.ts`, `test/manager.test.ts`,
  `test/attachments.test.ts`, `test/permission-policy.test.ts`, `test/config.test.ts`,
  `test/runner-handshake.test.ts`, `test/cli.test.ts`, `test/agent-media.test.ts`,
  `test/agent-file.test.ts`.
- Docs/record: `docs/design/mount-layout-cutover.md`, `docs/plans/0054-mount-layout-cutover.md`,
  `docs/open-questions.md`, `docs/current-state.md`, `docs/deployment.md`, `docs/conventions.md`,
  the design/plan/journal indexes, and this journal.
