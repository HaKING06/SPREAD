import { logRecommendationBatch, logPriceSnapshotBatch } from './d1-store.js';

const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'https://spread.haking.tr/api/internal/backtest';
let keys;

export async function ingestBacktest(request, env) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\w.-]+)$/)?.[1];
  const denied = () => new Response(null, { status: 403 });
  if (!token) return denied();
  try {
    const { createRemoteJWKSet, jwtVerify } = await import('jose');
    keys ??= createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience, algorithms: ['RS256'], maxTokenAge: '5m', requiredClaims: ['exp']
    });
    if (payload.repository_id !== '1471824041' || payload.ref !== 'refs/heads/main' ||
        payload.workflow_ref !== 'HaKING06/SPREAD/.github/workflows/backtest.yml@refs/heads/main' ||
        !['push', 'schedule', 'workflow_dispatch'].includes(payload.event_name)) return denied();
  } catch {
    return denied();
  }

  const { recommendations, snapshots } = await request.json();
  if (!Array.isArray(recommendations) || !recommendations.length || recommendations.length > 8 ||
      !Array.isArray(snapshots) || !snapshots.length) return new Response(null, { status: 400 });
  const saved = await logPriceSnapshotBatch(env, snapshots);
  if (!saved) return new Response(null, { status: 503 });
  const plans = await logRecommendationBatch(env, recommendations);
  return Response.json({ plans, saved }, { status: plans ? 200 : 503 });
}
