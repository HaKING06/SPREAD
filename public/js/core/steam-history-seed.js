/**
 * Last-known exact Steam USD history captured from the item's market chart.
 * Use only while the latest trade is within seven days. Live history supersedes it.
 */
const VICE_MINIMAL_WEAR = '★ Sport Gloves | Vice (Minimal Wear)';

export function applySteamHistorySeed(priceMap, now = Date.now()) {
  const price = priceMap[VICE_MINIMAL_WEAR];
  if (!price || price.stHistoryScope === 'exact-usd') return;

  const recentSales = [
    { t: 1795276800, p: 996.70, q: 1 },
    { t: 1795370400, p: 1195.01, q: 1 },
    { t: 1795510800, p: 1200, q: 1 },
    { t: 1795852800, p: 1050, q: 1 }
  ];
  const last = recentSales.at(-1);
  const ageMs = now - last.t * 1000;
  if (ageMs < 0 || ageMs > 7 * 86400000) return;
  Object.assign(price, {
    stHist: true,
    stHistoryScope: 'exact-usd',
    st24Checked: true,
    st24: ageMs <= 86400000 ? last.q : 0,
    st7: recentSales.filter(({ t }) => now - t * 1000 <= 7 * 86400000).reduce((sum, { q }) => sum + q, 0),
    st30: 12,
    stAvg30: 1220.15,
    stLast: last.p,
    stLastH: Math.round(ageMs / 3600000),
    stReal: last.p,
    stSales: recentSales
  });
}
