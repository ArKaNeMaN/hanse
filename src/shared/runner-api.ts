export const RUNNER_API_VERSION = 5;
export const RUNNER_API_MIN = 4;
export const RUNNER_API_MAX = 5;

export interface RunnerHandshake {
  apiVersion: number;
  minApiVersion: number;
  maxApiVersion: number;
  hanseVersion?: string;
}

export function isRunnerCompatible(handshake: RunnerHandshake | undefined): boolean {
  if (handshake === undefined) return false;
  if (!Number.isFinite(handshake.apiVersion)) return false;
  if (handshake.apiVersion <= 0) return false;
  const runnerMax = Number.isFinite(handshake.maxApiVersion)
    ? handshake.maxApiVersion
    : handshake.apiVersion;
  const runnerMin = Number.isFinite(handshake.minApiVersion)
    ? handshake.minApiVersion
    : handshake.apiVersion;
  if (runnerMin <= 0 || runnerMax < runnerMin) return false;
  return Math.max(runnerMin, RUNNER_API_MIN) <= Math.min(runnerMax, RUNNER_API_MAX);
}
