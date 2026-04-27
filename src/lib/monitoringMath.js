import { MIN_INTERVAL_SEC } from '../config.js';

export function deriveCheckOutcome(site, probe) {
  const modules = new Set(site.modules ?? []);
  const referenceLatency = site.baselineMs ?? probe.totalMs ?? null;
  const referenceDeviation = site.deviationMs ?? (referenceLatency == null ? null : Math.max(25, referenceLatency * 0.08));

  let state = probe.state ?? 'up';
  let issue = probe.issue ?? null;
  let latencyState = 'normal';
  let anomalyScore = 0;
  let baselineMs = site.baselineMs ?? null;
  let deviationMs = site.deviationMs ?? null;

  if (probe.totalMs != null) {
    baselineMs = referenceLatency == null
      ? probe.totalMs
      : round(referenceLatency * 0.85 + probe.totalMs * 0.15, 2);

    deviationMs = referenceDeviation == null
      ? Math.max(25, Math.abs(probe.totalMs - (referenceLatency ?? probe.totalMs)))
      : round(referenceDeviation * 0.85 + Math.abs(probe.totalMs - referenceLatency) * 0.15, 2);

    if (referenceLatency != null && referenceDeviation != null) {
      anomalyScore = round(
        Math.max(0, (probe.totalMs - referenceLatency) / Math.max(referenceDeviation, referenceLatency * 0.12, 25)),
        2
      );
    }
  }

  if (state !== 'down' && modules.has('tls') && probe.certDaysLeft != null && probe.certDaysLeft < 14) {
    state = 'degraded';
    issue ??= `TLS certificate expires in ${probe.certDaysLeft} days`;
  }

  if (state !== 'down' && modules.has('latency') && probe.totalMs != null && referenceLatency != null) {
    if (anomalyScore >= 2.5) {
      state = 'degraded';
      latencyState = 'spike';
      issue ??= 'Latency anomaly detected';
    } else if (probe.totalMs > referenceLatency * 1.2) {
      state = 'degraded';
      latencyState = 'elevated';
      issue ??= 'Latency above dynamic baseline';
    }
  }

  const consecutiveFailures = state === 'down' ? (site.consecutiveFailures ?? 0) + 1 : 0;
  const adaptiveIntervalSec = state === 'down'
    ? Math.max(MIN_INTERVAL_SEC, Math.floor(site.intervalSec / 3))
    : state === 'degraded'
      ? Math.max(MIN_INTERVAL_SEC, Math.floor(site.intervalSec / 2))
      : site.intervalSec;

  return {
    ...probe,
    ok: state !== 'down',
    state,
    issue,
    anomalyScore,
    latencyState,
    baselineMs,
    deviationMs,
    adaptiveIntervalSec,
    consecutiveFailures,
    availability: state === 'down' ? 0 : 100
  };
}

export function getNextCheckAt(intervalSec) {
  return new Date(Date.now() + intervalSec * 1_000).toISOString();
}

function round(value, fractionDigits = 2) {
  if (value == null || !Number.isFinite(value)) {
    return null;
  }

  return Number(value.toFixed(fractionDigits));
}
