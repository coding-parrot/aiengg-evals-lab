// Promotion requires both gates for this exact immutable snapshot. Failure never rolls back the running app.
export async function releaseCandidate(version, operations) {
  let candidate, promoted = false;
  try {
    await operations.build();
    await operations.test();
    candidate = await operations.start();
    const result = await operations.evaluate(candidate);
    if (result.version !== version || result.passed !== true || result.deterministic?.status !== 'passed' || result.judge?.status !== 'passed') {
      return { promoted: false, reason: 'evaluations_failed' };
    }
    if (await operations.currentVersion() !== version) return { promoted: false, reason: 'source_changed' };
    await operations.promote(candidate);
    promoted = true;
    return { promoted: true };
  } finally {
    if (candidate && !promoted) await operations.dispose(candidate);
  }
}
