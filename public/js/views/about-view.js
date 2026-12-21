/**
 * SPREAD (spread.haking.tr) — About & Trust Live Telemetry View
 */

import { clearNode, el } from '../core/security.js';
import { isTr } from '../core/i18n.js';
import { fmtRelativeTime } from '../core/formatters.js';

export function initAboutView(app) {
  const host = document.getElementById('aboutLiveTelemetryGrid');

  function render() {
    if (!host) return;
    clearNode(host);
    const tr = isTr();
    const isLive = app.market.sourceMode === 'live-edge' || app.market.sourceMode === 'live-local';
    const feeds = app.market.feeds || {};
    const times = app.market.sourceTimes || {};
    const age = key => fmtRelativeTime(times[key]);
    const velCount = app.items.filter((i) => (i.v7 || 0) > 0 || (i.mv || 0) > 0).length;

    const nodes = [
      {
        title: tr ? 'CSFloat ilanları' : 'CSFloat listings',
        status: isLive ? (feeds.csfloatLive ? 'OK' : 'FALLBACK') : 'SNAPSHOT',
        sub: tr ? `İlan kaynağı · ${age('csfloatLive')}. Günlük satış grafiğinden son 24 saat tahmin edilir.`
          : `Listings · ${age('csfloatLive')}. The last 24 hours are estimated from daily sales.`
      },
      {
        title: tr ? 'Steam referans fiyatları' : 'Steam reference prices',
        status: isLive ? (feeds.steam ? 'OK' : 'FALLBACK') : 'SNAPSHOT',
        sub: tr ? `Kaynak · ${age('steam')}. Seçilen ürünlerde güncel ilanlar ve aynı aşınma sınıfının satışları ayrıca sorgulanır.`
          : `Source · ${age('steam')}. Asks and matching wear sales are queried separately for selected items.`
      },
      {
        title: tr ? 'Buff163 Küresel Nakit Referansı' : 'Buff163 Global Cash Anchor',
        status: isLive ? (feeds.buff163 !== false ? 'OK' : 'FALLBACK') : 'SNAPSHOT',
        sub: tr ? 'Küresel nakit referans fiyatı & ortalama dönüş (drift) sinyali' : 'Global cash benchmark & mean-reversion drift signal'
      },
      {
        title: tr ? 'Global 20.000+ Canlı Skin Arama' : 'Global 20,000+ Live Skin Lookup',
        status: 'OK',
        sub: tr
          ? `${app.items.length.toLocaleString('tr-TR')} paketli eşya + nadir bıçak/Doppler için anlık canlı sorgu`
          : `${app.items.length.toLocaleString('en-US')} bundled skins + on-demand live lookup for rare knives & Dopplers`
      },
      {
        title: tr ? 'SPREAD V14 • 12 Strateji ve Stres Motoru' : 'SPREAD V14 • 12-Profile & Stress Engine',
        status: 'OK',
        sub: tr
          ? `Joint Knapsack DP + Dinamik Çoklu Sepet + 5 senaryolu fiyat tahmini + 10 senaryolu dinamik çıkış stres testi. Steam 24s DB: ${(app.market.steamEvidence?.historyCount || 0) + (app.market.steamEvidence?.dailyHistoryCount || 0)} · CSFloat Grafiği: ${app.market.steamEvidence?.csfloatHistoryCount || 0}`
          : `Joint Knapsack DP + Dynamic Multi-Basket + 5-scenario clearing prices + 10-scenario re-optimized stress testing. Steam 24h DB: ${(app.market.steamEvidence?.historyCount || 0) + (app.market.steamEvidence?.dailyHistoryCount || 0)} · CSFloat Graphs: ${app.market.steamEvidence?.csfloatHistoryCount || 0}`
      },
      {
        title: tr ? 'Youpin898 referans fiyatları' : 'Youpin898 reference prices',
        status: isLive ? (feeds.youpin ? 'OK' : 'FALLBACK') : 'SNAPSHOT',
        sub: tr ? `İlan ve emir referansı · ${age('youpin')}` : `Ask and bid reference · ${age('youpin')}`
      },
      {
        title: tr ? 'Skinport hacim verisi' : 'Skinport sales volume',
        status: isLive ? (feeds.skinport ? 'OK' : 'FALLBACK') : 'SNAPSHOT',
        sub: tr ? `Kaynak · ${age('skinport')}. ${velCount} üründe en az bir hacim göstergesi var.`
          : `Source · ${age('skinport')}. ${velCount} items have at least one volume indicator.`
      }
    ];

    for (const n of nodes) {
      const ok = n.status === 'OK' || n.status === 'LIVE';
      host.appendChild(
        el(
          'div',
          { className: 'telemetry-node' },
          el(
            'div',
            { className: 'telemetry-node-top' },
            el('strong', null, n.title),
            el('span', { className: `pill ${ok ? 'pill-mint' : 'pill-amber'}` }, n.status)
          ),
          el('div', { className: 'txt-muted', style: { fontSize: '11.5px', marginTop: '4px' } }, n.sub)
        )
      );
    }
  }

  return { render };
}
