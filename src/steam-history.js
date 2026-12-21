const DAY = 86400;
const round2 = (value) => Math.round(value * 100) / 100;

function steamQuery(html, exactName, kind) {
  if (typeof html !== 'string' || !exactName) return null;
  const key = ['market', kind, 730, exactName];
  const marker = '"queryKey":' + JSON.stringify(key);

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
      if (data) return data;
    } catch {
      // A changed hydration format must not fall back to another wear's rows.
    }
  }
  return null;
}

export function steamBuckets(html) {
  const buckets = new Map();
  if (!html.includes('\\"eCurrency\\":1,')) return buckets;
  const start = html.indexOf('{\\"success\\":true,\\"appid\\":730,\\"buckets\\":[');
  if (start < 0) return buckets;
  const end = html.indexOf('}"', start);
  if (end < 0) return buckets;
  try {
    const list = JSON.parse(JSON.parse('"' + html.slice(start,end+1) + '"')).buckets;
    for (const row of list) {
      const ask = Number(row.min_price);
      if (typeof row.bucket_id === 'string' && Number.isSafeInteger(ask) && ask >= 0 &&
          (!ask || (row.strPrice?.startsWith('$') && Math.round(Number(row.strPrice.slice(1).replaceAll(',',''))*100) === ask)))
        buckets.set(row.bucket_id,ask/100);
    }
  } catch { /* Reject unrecognized listing pages. */ }
  return buckets;
}

export function steamRecord(html, name, observed = Date.now(), buckets = steamBuckets(html)) {
  const history = extractSteamPriceHistory(html,name,Math.floor(observed/1000));
  const order = steamQuery(html,name,'orderbook');
  const book = order?.eCurrency === 1 ? order : null;
  const ask = buckets.get(name) ?? (book?.amtMinSellOrder || 0)/100;
  if (!history && !ask) return null;
  const levels = [];
  const pairs = book?.rgCompactSellOrders || [];
  for (let i=0; i<pairs.length && i<100; i+=2) {
    const price = pairs[i], count = pairs[i+1];
    if (!Number.isSafeInteger(price) || !Number.isSafeInteger(count) || count<=0 ||
        (!i ? price !== Math.round(ask*100) : price < pairs[i-2])) break;
    levels.push([price,count]);
  }
  return {observed, ask, levels, bid:(book?.amtMaxBuyOrder || 0)/100, history};
}

export function steamFields(record, now = Date.now()) {
  if (!record || !Number.isSafeInteger(record.observed)) return {};
  const {observed, ask, levels, bid, history:h} = record;
  const age = now - observed;
  if (age < -120000 || age >= 6*3600000) return {};
  const askTime=record.askAt??observed;
  const freshAsk = now-askTime>=-120000 && now-askTime<900000 && ask>0;
  return {
    ...(freshAsk ? {stSellOrd:ask, stAskVerifiedAt:askTime, stBuyOrd:bid,
      stSellCnt: levels?.[0]?.[1] || 1, stAskLevels:levels || []} : {}),
    ...(h ? {stVerifiedAt:observed, stHistoryVerifiedAt:observed, stHistoryScope:'exact-usd', stHist:true,
      st24:h.sold24h, st24Checked:true, st24VerifiedAt:observed, st7:h.sold7d, st30:h.sold30d,
      stPeakDay7:h.peakDay7, stPeakDay30:h.peakDay30, stLast:h.lastSaleUsd, stSales:h.recentSales,
      stAvg7:h.avg7Usd, stAvg30:h.avg30Usd, stMedian30:h.median30Usd,
      stReal:calcRealisticSteamSell({...h,lowestAskUsd:freshAsk ? ask : 0})} : {})
  };
}

export function extractSteamPriceHistory(html, exactName, nowSec = Math.floor(Date.now() / 1000)) {
  const data = steamQuery(html,exactName,'pricehistory');
  if (data?.ecurrency !== 1 || !Array.isArray(data.prices)) return null;
  return summarizeSales(data.prices,nowSec);
}

export function summarizeSales(rows,nowSec) {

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
