import { DeploymentInProgressError } from "../coordinator/deployment-lock.js";
import { DefaultImageUnavailableError, ImageNotReadyError } from "../images/service.js";
import {
  AgentStartingError,
  AgentTokenReconcileError,
  AgentTransitioningError,
  RestartInProgressError,
} from "../opencode/manager.js";
import type { HttpResponse } from "./handler.js";

export interface MappedHttpError {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

/**
 * Map a typed deployment/lifecycle error to its exact HTTP contract.
 *
 * Returns `undefined` for errors the caller should handle itself. Every route that can reach a
 * deployment guard, a restart claim, or token reconciliation uses this helper so the bodies and
 * `Retry-After` header stay identical across JSON and browser form posts.
 */
export function mapLifecycleHttpError(error: unknown): MappedHttpError | undefined {
  if (error instanceof DeploymentInProgressError) {
    return {
      status: 409,
      body: {
        error: "deployment_in_progress",
        message: `deployment in progress: ${error.phase ?? error.operation}`,
        retryAfter: 30,
      },
      headers: { "retry-after": "30" },
    };
  }
  if (error instanceof AgentTransitioningError) {
    return {
      status: 409,
      body: {
        error: "agent is transitioning; retry shortly",
        code: "agent_transitioning",
      },
      headers: { "retry-after": "5" },
    };
  }
  if (error instanceof RestartInProgressError) {
    return { status: 409, body: { error: "restart_in_progress" } };
  }
  if (error instanceof AgentStartingError) {
    return {
      status: 503,
      body: { error: "agent is starting; retry shortly", code: "agent_starting" },
      headers: { "retry-after": "5" },
    };
  }
  if (error instanceof AgentTokenReconcileError) {
    return { status: 500, body: { error: "agent_token_reconcile_failed" } };
  }
  if (error instanceof ImageNotReadyError) {
    return {
      status: 409,
      body: {
        error: "image_not_ready",
        code: "image_not_ready",
        message: error.message,
        appId: error.appId,
        state: error.state,
        imageStatus: error.imageStatus,
        buildConfigured: error.buildConfigured,
      },
    };
  }
  if (error instanceof DefaultImageUnavailableError) {
    return {
      status: 503,
      body: {
        error: "default_image_unavailable",
        code: "default_image_unavailable",
        message: error.message,
        appId: error.appId,
        state: error.state,
      },
    };
  }
  return undefined;
}

/** Convert a typed lifecycle error to a ready HTTP response, or `undefined` when unmapped. */
export function lifecycleErrorResponse(error: unknown): HttpResponse | undefined {
  const mapped = mapLifecycleHttpError(error);
  if (mapped === undefined) {
    return undefined;
  }
  return {
    status: mapped.status,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(mapped.body),
    ...(mapped.headers === undefined ? {} : { headers: mapped.headers }),
  };
}
