# Journal 0072 - On-demand shared IDE lifecycle

Status: implemented and verified, 2026-12-19. Design:
[`docs/design/0055-on-demand-ide.md`](../design/0055-on-demand-ide.md); plan:
[`docs/plans/0059-on-demand-ide.md`](../plans/0059-on-demand-ide.md).

- Compose: `ide` service moved to `profiles: ["ide"]` with label `hanse.ide=true`; docs quick
  starts pull with `--profile ide` and create the stopped container once; env
  `HANSE_IDE_IDLE_STOP_MS` (default 3600000, 0 disables) plus optional start timeout/poll.
- Runner: protocol `RuntimeIdeStatus`; `ideStatus/ideStart/ideStop` endpoints on fixed labelled
  container with serialized lock, idempotent start/stop, missing state / `409 ide_missing`;
  client optional methods with legacy 404/transport fallback.
- Coordinator: `IdeController` single-flight start with real phases, readiness probe
  (`checkIdeReady`), missing/locked/draining/timeout/start errors, legacy fallback, activity touch
  and WebSocket refcount, idle stop timer, bounded no-write stop latch; CLI construction/start/stop
  and HttpDeps injection.
- HTTP: cookie-only `GET /api/ide/status`, self-contained startup placeholder with real phase
  polling/elapsed/Retry/reload and CSP, 503 Retry-After for non-document `/ide/*` and WS while
  starting, WebSocket activity tracking, existing folder validation/proxy preserved.
- Evidence: controller tests (8), runner IDE tests (2), HTTP IDE gating test (1) pass; typecheck
  and typecheck:ui pass.

## Final gate evidence (2026-12-20)

- `npm run lint`, `npm run typecheck`, `npm run typecheck:ui`, `npm run build`, `npm run check:ui`,
  `npm run check:sensitive` passed.
- Server Vitest (`--maxWorkers=2`): 219 files passed, 4 skipped; 3,801 tests passed, 4 skipped;
  one known vitest-worker `onTaskUpdate` RPC timeout diagnostic under host load (journal 0068 note).
- UI Vitest (`--maxWorkers=2`): 101 files, 887 tests passed.
- E2E (`npm run test:e2e`): 159 passed, 1 skipped.
