const DAY = 86400;
const round2 = (value) => Math.round(value * 100) / 100;

export function extractSteamPriceHistory(html, exactName, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof html !== 'string' || !exactName) return null;
  const key = ['market', 'pricehistory', 730, exactName];
  const marker = '"queryKey":' + JSON.stringify(key);
  let rows;
  for (const escaped of [true, false]) {
    const encode = (value) => escaped ? JSON.stringify(value).slice(1, -1) : value;
    const boundary = encode('{"state":');
    const token = encode(marker);
    const index = html.indexOf(token);
    if (index < 0) continue;
    const start = html.lastIndexOf(boundary, index);
    if (start < 0) continue;
    try {
      const fragment = html.slice(start, index + token.length);
      const query = JSON.parse((escaped ? JSON.parse('"' + fragment + '"') : fragment) + '}');
      const data = query.state?.data;
      if (data?.ecurrency === 1 && Array.isArray(data.prices)) {
        rows = data.prices;
        break;
      }
    } catch {
      // A changed hydration format must not fall back to another wear's rows.
    }
  }
  if (!rows) return null;

  const sales = rows
    .map((row) => ({ t: Number(row?.time), p: Number(row?.price_median), q: Number(row?.purchases) }))
    .filter(({ t, p, q }) => Number.isFinite(t) && t > 0 && t <= nowSec && Number.isFinite(p) && p > 0 && Number.isSafeInteger(q) && q > 0)
    .sort((a, b) => a.t - b.t);
  const last = sales.at(-1);
  if (!last) return null;

  const windows = [1, 7, 30].map((days) => sales.reduce((acc, { t, p, q }) => {
    if (t > nowSec - days * DAY) {
      acc.qty += q;
      acc.value += p * q;
    }
    return acc;
  }, { qty: 0, value: 0 }));

  const [daily, weekly, monthly] = windows;
  const monthSales = sales.filter(({ t }) => t > nowSec - 30 * DAY);
  const dayVolumes = new Map();
  for (const { t, q } of monthSales) {
    const day = Math.floor((nowSec - t) / DAY);
    dayVolumes.set(day, (dayVolumes.get(day) || 0) + q);
  }
  const peakDay30 = Math.max(0, ...dayVolumes.values());
  const peakDay7 = Math.max(0, ...Array.from(dayVolumes, ([day, qty]) => day < 7 ? qty : 0));
  const byPrice = monthSales.sort((a, b) => a.p - b.p);
  let seenUnits = 0;
  const median30 = byPrice.find(({ q }) => (seenUnits += q) >= monthly.qty / 2)?.p || 0;

  return {
    sold24h: daily.qty,
    sold7d: weekly.qty,
    sold30d: monthly.qty,
    peakDay7,
    peakDay30,
    median30Usd: round2(median30),
    lastSaleUsd: round2(last.p),
    lastSaleAgeH: Math.round((nowSec - last.t) / 3600),
    avg7Usd: weekly.qty ? round2(weekly.value / weekly.qty) : 0,
    avg30Usd: monthly.qty ? round2(monthly.value / monthly.qty) : 0,
    recentSales: sales.slice(-4).map(({ t, p, q }) => ({ t, p: round2(p), q }))
  };
}

export function calcRealisticSteamSell({ lastSaleUsd, avg7Usd, avg30Usd, sold7d, lowestAskUsd }) {
  const references = [lastSaleUsd, sold7d >= 2 ? avg7Usd : avg30Usd].filter((value) => value > 0);
  if (!references.length) return 0;
  if (lowestAskUsd > 0) references.push(lowestAskUsd);
  return round2(Math.min(...references));
}
