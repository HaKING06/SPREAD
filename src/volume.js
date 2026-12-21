export const historyUrl = 'https://api.skinport.com/v1/sales/history?app_id=730&currency=USD';
const price = n => Number.isFinite(n) && n > 0 ? n : 0;
// The full Skinport array exceeds 20 MB uncompressed. Decode batches of
// complete rows, retaining only the fields needed for the matching variant.
export async function readSkinport(response) {
  const rows = new Map();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const append = (chunk) => {
    for (const row of JSON.parse(chunk)) {
      if (!row?.market_hash_name || row.currency !== 'USD') continue;
      const key = row.version ? row.market_hash_name + ' - ' + row.version : row.market_hash_name;
      const v24 = row.last_24_hours?.volume;
      const v7 = row.last_7_days?.volume;
      const v30 = row.last_30_days?.volume;
      if (![v24, v7, v30].every(Number.isSafeInteger) || v24 < 0 || v24 > v7 || v7 > v30) continue;
      rows.set(key, { v24, v7, v30, vm: price(row.last_7_days.median) || price(row.last_30_days.median) });
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      if (done) {
        append(pending);
        return rows;
      }
      const end = pending.lastIndexOf('},{"market_hash_name":');
      if (end >= 0) {
        append(pending.slice(0, end + 1) + ']');
        pending = '[' + pending.slice(end + 2);
      }
      if (pending.length > 1024 * 1024) throw new Error('Unexpected sales history format');
    }
  } finally {
    reader.releaseLock();
  }
}

export function validateVolume(payload, now = Date.now()) {
  const { observed, rows } = payload;
  if (!Number.isSafeInteger(observed) || observed > now + 120000 || now - observed > 6 * 3600000)
    throw new Error('Stale feed');
  const valid = new Map();
  for (const [name, row] of Object.entries(rows)) {
    const { v24, v7, v30, vm } = row;
    if ([v24, v7, v30].every(Number.isSafeInteger) && v24 >= 0 && v24 <= v7 && v7 <= v30)
      valid.set(name, { v24, v7, v30, vm: price(vm) });
  }
  if (valid.size < 5000) throw new Error('Incomplete history');
  return valid;
}
