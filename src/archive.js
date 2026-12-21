import {summarizeSales} from './steam-history.js';
const day=86400000;
export async function archiveBatch(token,names,state,previous,now,graph) {
  const prev=previous.stats?.archive||{};
  const status=state.stats.archive={...prev,updated:0};
  if (prev.retryAt>now) return;
  const cursor=prev.cursor||0;
  const items=Array.from({length:Math.min(100,names.length)},(_,i)=>names[(cursor+i)%names.length]);
  async function get(path,body) {
    const r=await fetch('https://api.cs2.sh/v1/'+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000),redirect:'error'});
    if (!r.ok) {
      status.status=r.status;
      const delay=r.headers.get('retry-after');
      status.retryAt=Math.max(now+1800000,Number(delay)>0?now+Number(delay)*1000:Date.parse(delay)||0);
      await r.body?.cancel();
      throw new Error('Archive unavailable');
    }
    const data=await r.json();
    if(data.currency!=='USD'||!data.items) throw new Error('Invalid archive');
    return data.items;
  }
  const stamp=new Date(now-30*day).toISOString();
  try {
    const steam=await get('archive/steam',{items,currency:'USD',interval:'1h',start:stamp});
    for(const name of items) {
      const series=steam[name]?.data;
      if (!Array.isArray(series)) continue;
      const times=new Set();
      const rows=[];
      for (const row of series) {
        const t=Date.parse(row.bucket);
        if (!(t>now-30*day && t<=now) || times.has(t)) continue;
        times.add(t);
        rows.push({time:t/1000,price_median:row.price,purchases:row.volume});
      }
      const history=summarizeSales(rows,Math.floor(now/1000));
      if (!history?.sold30d || state.steam[name]?.observed>=now) continue;
      state.steam[name]={observed:now,history,source:'cs2.sh'};
      status.updated++;
    }
    const cash=await get('archive/csfloat',{items,currency:'USD',start:stamp.slice(0,10)});
    for (const name of items) {
      const rows=cash[name]?.data;
      if (!Array.isArray(rows)||state.cash[name]?.at>=now) continue;
      const parsed=graph(rows.map(x=>({day:x.date,count:x.volume,avg_price:x.price*100})),now);
      if (parsed?.sold30d) {state.cash[name]={...parsed,at:now,source:'cs2.sh'}; status.updated++;}
    }
    status.cursor=(cursor+items.length)%names.length;
    const books=await get('market/steam/latest');
    for(const [name,row] of Object.entries(state.steam)) {
      const book=books[name];
      const at=Math.min(Date.parse(book?.updated_at),Date.parse(book?.collected_at));
      const asks=book?.depth?.asks;
      if (!(at<=now && now-at<900000) || !(asks?.prices?.[0]>0) || !Array.isArray(asks.volumes)) continue;
      const levels=asks.prices.slice(0,10).map((v,i)=>[Math.round(v*100),asks.volumes[i]]);
      if (!levels.every(([p,q])=>Number.isSafeInteger(p)&&p>0&&Number.isSafeInteger(q)&&q>0)) continue;
      Object.assign(row,{askAt:at,ask:levels[0][0]/100,levels,bid:book.top?.bid||0});
    }
    status.status=200;status.retryAt=0;
    if(status.updated) status.lastSuccess=now;
  } catch {if(!status.retryAt || status.retryAt<=now){status.status=0;status.retryAt=now+600000;}}
}
