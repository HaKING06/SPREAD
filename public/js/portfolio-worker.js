/**
 * SPREAD V14.0 — Non-Blocking Portfolio & Strategy Intelligence Web Worker
 *
 * Handles both:
 *  - V14 two-phase streaming computation (`quickEstimateV14` in <150ms -> full 12-profile `runV14StrategySuite`
 *    + `scanAlternativeMarketRoutes` in ~0.6-1.6s) with monotonic sequence IDs (`seq`) so rapid budget edits
 *    NEVER mix stale results!
 *  - Legacy V13 `screenPortfolio` messages for full backward compatibility.
 */

import { screenPortfolio } from './core/portfolio.js';
import { quickEstimateV14, runV14StrategySuite, scanAlternativeMarketRoutes } from './core/strategy-profiles.js';

self.onmessage = ({ data }) => {
  if (!data) return;

  if (data.type === 'v14_suite') {
    const { seq, items, opts, budget, filters } = data;
    try {
      // Phase 1: Ultra-fast preliminary SPREAD_AI preview (<150ms)
      const quick = quickEstimateV14(items, opts, budget, filters);
      self.postMessage({ type: 'v14_quick', seq, quick });

      // Phase 2: Full 12 distinct strategy profiles + 4 cross-market routes
      const suite = runV14StrategySuite(items, opts, budget, filters);
      const routes = scanAlternativeMarketRoutes(items, opts, budget, filters?.now || Date.now());
      self.postMessage({ type: 'v14_full', seq, suite, routes });
    } catch (err) {
      self.postMessage({ type: 'v14_error', seq, error: String(err?.message || err) });
    }
    return;
  }

  // Legacy V13 worker contract preserved intact
  const { items, opts, budget, filters } = data;
  self.postMessage(screenPortfolio(items, opts, budget, filters));
};
