/**
 * SPREAD V14.0 — Ultra-Fast Master-Detail Strategy Intelligence Studio
 *
 * Performance + UX Architecture:
 *  - Uploads catalog ONCE per market sync (`v14_set_catalog`) — zero 6,000-item cloning per click!
 *  - Currency / language toggles re-render from cached `currentSuite` in <3ms (zero worker compute).
 *  - Master-Detail layout on desktop (305px Strategy Rail + 1fr Live Blueprint) eliminates vertical sprawl
 *    and lets users switch across all 12 strategies in place with zero layout shift.
 *  - Honors ALL visible workspace filters (Max Items, Sell Speed, Clean Pool, Verified Only,
 *    Multi-Item Split Mode & exact Step 1 / Step 2 item counts).
 *  - Zero innerHTML, strict CSP, bilingual TR / EN, monotonic sequence-ID cancellation.
 */

import { MARKETPLACES, buildImageUrl } from '../core/config.js';
import { clearNode, el } from '../core/security.js';
import { fmtMoneyFromUsd, fmtPct } from '../core/formatters.js';
import { isTr } from '../core/i18n.js';
import { marketLink, marketMark, STEAM_MARKET } from './market-link.js';
import { runV14StrategySuite, scanAlternativeMarketRoutes } from '../core/strategy-profiles.js';

const CORE_IDS = ['SPREAD_AI', 'MAX_NET_PROFIT', 'SAFE_HAVEN', 'FAST_CASH'];

const SHORT_NAMES = {
  SPREAD_AI: { en: 'SPREAD AI', tr: 'SPREAD AI', hintEn: 'Recommended', hintTr: 'Önerilen' },
  MAX_NET_PROFIT: { en: 'Max Profit', tr: 'Maks. Kâr', hintEn: 'Highest $', hintTr: 'En Yüksek $' },
  SAFE_HAVEN: { en: 'Safe Haven', tr: 'Güvenli Liman', hintEn: 'Low Risk', hintTr: 'Düşük Risk' },
  FAST_CASH: { en: 'Fast Cash', tr: 'Hızlı Nakit', hintEn: '14–15d', hintTr: '14–15g' },
  HIGH_YIELD: { en: 'High Yield %', tr: 'Yüksek Getiri %' },
  CASE_ARBITRAGE: { en: 'Cases Loop', tr: 'Kasa Arbitrajı' },
  CASE_TO_SKIN: { en: 'Case → Skin', tr: 'Kasa → Skin' },
  SKIN_TO_CASE: { en: 'Skin → Case', tr: 'Skin → Kasa' },
  PATIENT_HIGH_PROFIT: { en: 'Patient High $', tr: 'Sabırlı Yüksek Kâr' },
  LOW_FRICTION: { en: 'Few Trades', tr: 'Az İşlem' },
  OPPORTUNITY_HUNTER: { en: 'Hunter (Verify)', tr: 'Fırsat Avcısı' },
  DYNAMIC_MULTI_BASKET: { en: 'Multi-Basket', tr: 'Çoklu Sepet' }
};

function verifyPill(status, tr) {
  if (status === 'DUAL_VERIFIED') {
    return { cls: 'is-ok', text: tr ? '✓ Steam + Çıkış Doğrulandı' : '✓ Dual Sales Verified' };
  }
  if (status === 'STEAM_VERIFIED') {
    return { cls: 'is-ok', text: tr ? '✓ Steam Satış Doğrulandı' : '✓ Steam Sales Verified' };
  }
  if (status === 'CROSS_CHECKED') {
    return { cls: 'is-info', text: tr ? '● Çoklu Kaynak Doğrulamalı' : '● Cross-Checked Quotes' };
  }
  return { cls: 'is-warn', text: tr ? '⚠ Alımdan Önce İlanı Kontrol Et' : '⚠ Verify Listings Before Buying' };
}

function formatAgeMinutes(isoStr, tr) {
  const ts = Date.parse(isoStr || '');
  if (!Number.isFinite(ts)) return tr ? 'Canlı' : 'Live';
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return tr ? 'az önce' : 'just now';
  if (min < 60) return tr ? `${min} dk önce` : `${min}m ago`;
  return tr ? `${Math.round(min / 60)} sa önce` : `${Math.round(min / 60)}h ago`;
}

export function createV14AdvisorController(app) {
  let worker = null;
  let uploadedCatalogKey = '';
  let reqSeq = 0;
  let lastComputeKey = '';
  let lastOptsRef = null;
  let lastFiltersRef = null;
  let currentSuite = null;
  let currentRoutes = null;
  let activeProfileId = 'SPREAD_AI';
  let showExtraProfiles = false;
  let activeAnalyticsTab = 'stress';
  let analyticsOpen = false;
  let backtestCache = null;
  let backtestFetchedAt = 0;
  let verifyingActiveAsks = false;
  let hydratePassCount = 0;
  let hydratePassKey = '';
  const askVerifyAttempts = new Map();

  async function hydrateActivePlanListings(suite) {
    if (typeof Worker === 'undefined' || !suite || !app.items?.length) return;
    const mkt = app.settings.marketplace || 'CSFLOAT';
    const now = Date.now();
    const passKey = `${app.market.updatedAt}:${app.settings.capitalUsd}:${mkt}:${activeProfileId}`;
    if (passKey !== hydratePassKey) {
      hydratePassKey = passKey;
      hydratePassCount = 0;
    }
    if (hydratePassCount >= 2) return;

    const targetPlans = [
      suite.recommended,
      suite.profiles?.find((pr) => pr.id === activeProfileId)?.plan
    ].filter(Boolean);

    const candidateNames = [];
    const seen = new Set();
    for (const pl of targetPlans) {
      for (const l of [...(pl.leg2Lines || []), ...(pl.leg1Lines || [])]) {
        const n = l?.item?.n;
        if (!n || seen.has(n)) continue;
        seen.add(n);
        const liveIt = app.findItemByName(n);
        const hasFreshAsk = liveIt?.stAskVerifiedAt && now - liveIt.stAskVerifiedAt < 10 * 60000;
        const lastTry = askVerifyAttempts.get(`${mkt}:${n}`) || 0;
        if (!hasFreshAsk && now - lastTry >= 10 * 60000) {
          candidateNames.push(n);
        }
      }
    }
    if (!candidateNames.length) return;

    const toFetch = candidateNames.slice(0, 12);
    const beforeAsk = new Map();
    for (const n of toFetch) {
      askVerifyAttempts.set(`${mkt}:${n}`, now);
      const it = app.findItemByName(n);
      beforeAsk.set(n, Number(it?.stSellOrd || it?.stRecentAsk || it?.s) || 0);
    }

    verifyingActiveAsks = true;
    renderStudio();

    let shifted = false;
    let updatedAny = false;
    const itemsRef = app.items;
    try {
      for (let i = 0; i < toFetch.length; i += 6) {
        if (app.items !== itemsRef || app.settings.marketplace !== mkt) return;
        const batch = toFetch.slice(i, i + 6);
        const res = await app.market.verifySteamLive(batch, itemsRef, mkt);
        for (const n of batch) {
          const rec = res?.[n];
          const newAsk = Number(rec?.steamSellOrderUsd || rec?.lowestUsd) || 0;
          if (newAsk > 0) {
            updatedAny = true;
            const prev = beforeAsk.get(n) || 0;
            if (prev > 0 && (Math.abs(newAsk - prev) >= 0.02 && Math.abs(newAsk - prev) / prev >= 0.015)) {
              shifted = true;
            }
          }
        }
      }
    } finally {
      verifyingActiveAsks = false;
    }

    if (app.items !== itemsRef || app.settings.marketplace !== mkt) return;
    if (shifted && lastOptsRef) {
      hydratePassCount++;
      app.market.syncGeneration = (app.market.syncGeneration || 0) + 1;
      refresh(lastOptsRef, lastFiltersRef || {});
    } else if (updatedAny) {
      renderStudio();
    }
  }

  function fetchBacktestOnce() {
    if (Date.now() - backtestFetchedAt < 5 * 60000) return;
    backtestFetchedAt = Date.now();
    fetch('/api/backtest')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.ok) {
          backtestCache = data;
          if (currentSuite && analyticsOpen && activeAnalyticsTab === 'backtest') renderStudio();
        }
      })
      .catch(() => {});
  }

  function ensureWorker() {
    if (typeof Worker === 'undefined') return null;
    if (!worker) {
      worker = new Worker('/js/portfolio-worker.js', { type: 'module' });
      uploadedCatalogKey = '';
      worker.onmessage = ({ data }) => {
        if (!data || data.seq !== reqSeq) return;
        if (data.type === 'v14_quick' && !currentSuite && data.quick?.recommended) {
          renderQuickPreview(data.quick);
        } else if (data.type === 'v14_full') {
          currentSuite = data.suite;
          currentRoutes = data.routes || [];
          syncDockBadges();
          renderStudio();
          hydrateActivePlanListings(data.suite);
        } else if (data.type === 'v14_error') {
          renderError(data.error);
        }
      };
      worker.onerror = () => {
        worker?.terminate();
        worker = null;
        uploadedCatalogKey = '';
      };
    }
    return worker;
  }

  function getHost() {
    return document.getElementById('v14IntelligenceStudio');
  }

  function money(usd, withSign = false, decimals = 2) {
    return fmtMoneyFromUsd(usd, app.settings.currency, app.market.fxRates, { withSign, decimals });
  }

  function syncDockBadges() {
    if (!currentSuite) return;
    const tr = isTr();
    const validCount = (currentSuite.profiles || []).filter((pr) => pr.plan).length;
    const statusEl = document.getElementById('advisorFilterStatus');
    if (statusEl) {
      statusEl.textContent = tr ? `${validCount}/12 strateji hazır` : `${validCount}/12 strategies ready`;
    }
    // In browser mode when classic comparison isn't running, keep #splitModeAgentPill useful & clickable!
    if (typeof Worker !== 'undefined') {
      const pill = document.getElementById('splitModeAgentPill');
      const multiPlan = currentSuite.profiles?.find((pr) => pr.id === 'DYNAMIC_MULTI_BASKET')?.plan;
      const aiPlan = currentSuite.recommended;
      if (pill && (multiPlan || aiPlan)) {
        const activePlan = getActivePlan() || aiPlan;
        const k1 = activePlan?.leg1Lines?.length || 1;
        const k2 = activePlan?.leg2Lines?.length || 1;
        pill.className = 'mode-agent-pill';
        pill.textContent =
          k1 > 1 || k2 > 1
            ? tr
              ? `⚡ Çoklu Sepet (${k1} Al → ${k2} Çıkış)`
              : `⚡ Multi-Basket (${k1} Buy → ${k2} Exit)`
            : tr
              ? `⚡ Tekli Çift (1 Al → 1 Çıkış)`
              : `⚡ Single Pair (1 Buy → 1 Exit)`;
        pill.onclick = () => {
          if (multiPlan && activeProfileId !== 'DYNAMIC_MULTI_BASKET') {
            activeProfileId = 'DYNAMIC_MULTI_BASKET';
            showExtraProfiles = true;
            renderStudio();
          } else {
            const classicBtn = document.querySelector('[data-bottom-tab="classic"]');
            classicBtn?.click();
          }
        };
      }
    }
  }

  function renderLoading(msg) {
    const host = getHost();
    if (!host) return;
    clearNode(host);
    host.appendChild(
      el('div', { className: 'v14-loading-strip', role: 'status' }, el('span', { className: 'agent-pulse' }), el('span', null, msg))
    );
  }

  function renderError(msg) {
    const host = getHost();
    if (!host) return;
    clearNode(host);
    host.appendChild(el('div', { className: 'strategy-caution' }, msg || (isTr() ? 'Hesaplama tamamlanamadı.' : 'Calculation failed.')));
  }

  function renderQuickPreview(quick) {
    const host = getHost();
    if (!host || !quick?.recommended) return;
    const tr = isTr();
    const p = quick.recommended;
    clearNode(host);
    host.appendChild(
      el(
        'div',
        { className: 'v14-quick-bar' },
        el('span', { className: 'pill pill-mint' }, `${quick.computedMs} ms`),
        el(
          'span',
          { className: 'num' },
          tr
            ? `Ön hesap: ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) — tüm stratejiler ve stres senaryoları hazırlanıyor…`
            : `Quick preview: ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) — preparing all strategies & stress scenarios…`
        )
      )
    );
  }

  function renderCleanItemRow(line, isLeg1, mkt, tr) {
    const it = line.item;
    const liveIt = app.findItemByName(it.n) || it;
    const liveAskVerified = Boolean(liveIt?.stAskVerifiedAt && Date.now() - liveIt.stAskVerifiedAt < 15 * 60000);
    const pctTxt = isLeg1
      ? fmtPct(line.m.leg1ProfitPct, true)
      : `${fmtPct(line.m.leg2LossPct, false)} ${tr ? 'kayıp' : 'loss'}`;

    return el(
      'div',
      { className: 'v14-clean-row' },
      el(
        'div',
        { className: 'v14-clean-thumb', style: { '--rarity-color': it.rc || '#9ba3b4' } },
        el('img', { src: buildImageUrl(it.img), alt: it.n, loading: 'lazy' })
      ),
      el(
        'div',
        { className: 'v14-clean-info' },
        el('div', { className: 'v14-clean-name', title: it.n }, `${line.qty}× ${it.n}`),
        el(
          'div',
          { className: 'v14-clean-price num' },
          el(
            'span',
            null,
            isLeg1
              ? `${money(line.unitBuyUsd)} → Steam ${money(line.unitSteamUsd)}`
              : `Steam ${money(line.unitSteamUsd)} → ${mkt.shortName} ${money(line.unitSellUsd)}`
          ),
          el('span', { className: isLeg1 ? 'txt-mint' : line.m.leg2LossPct <= 10 ? 'txt-mint' : 'txt-muted' }, pctTxt),
          liveAskVerified
            ? el('span', { className: 'v14-live-ask-tag', title: tr ? 'Steam en düşük aktif ilan anlık doğrulandı' : 'Live Steam lowest active listing verified' }, tr ? '✓ Aktif İlan' : '✓ Live Ask')
            : null
        )
      ),
      el(
        'div',
        { className: 'v14-clean-links' },
        marketLink(isLeg1 ? mkt : STEAM_MARKET, it.n, it, { tr }),
        marketLink(isLeg1 ? STEAM_MARKET : mkt, it.n, it, { tr })
      )
    );
  }

  function renderAnalyticsDrawer(p, tr) {
    const rs = p.riskSuite;
    const mc = rs?.monteCarlo;
    const drawer = el('details', { className: 'v14-analytics-drawer' });
    if (analyticsOpen) drawer.open = true;
    drawer.addEventListener('toggle', () => {
      analyticsOpen = drawer.open;
    });

    drawer.appendChild(
      el(
        'summary',
        null,
        el(
          'span',
          null,
          tr
            ? '📊 Detaylı Analiz: 5 Fiyat Senaryosu · 10 Stres Testi · Pazar Rotaları · Backtest'
            : '📊 Deep Analytics: 5 Price Scenarios · 10 Stress Tests · Cross-Market Routes · Backtest'
        ),
        el('span', { className: 'v14-chevron' }, '▾')
      )
    );

    const tabDefs = [
      { id: 'stress', label: tr ? 'Stres Testi (10)' : 'Stress Test (10)' },
      { id: 'prices', label: tr ? 'Fiyat & Manipülasyon (5)' : 'Prices & Guard (5)' },
      { id: 'routes', label: tr ? 'Pazar Rotaları (4)' : 'Market Routes (4)' },
      { id: 'backtest', label: tr ? 'Backtest & Veri' : 'Backtest & Data' }
    ];

    const body = el('div', { className: 'v14-analytics-body' });
    const tabBar = el(
      'div',
      { className: 'v14-analytics-tabs', role: 'tablist' },
      ...tabDefs.map((tb) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(activeAnalyticsTab === tb.id),
            className: `v14-atab ${activeAnalyticsTab === tb.id ? 'is-active' : ''}`,
            onClick: () => {
              activeAnalyticsTab = tb.id;
              analyticsOpen = true;
              renderStudio();
            }
          },
          tb.label
        )
      )
    );
    body.appendChild(tabBar);

    if (activeAnalyticsTab === 'stress' && rs?.scenarioList?.length) {
      if (mc) {
        body.appendChild(
          el(
            'div',
            { className: 'v14-mc-summary num' },
            el('span', null, `${tr ? '500 Sim. Ort. (EV)' : '500-Sim EV'}: ${money(mc.evProfitUsd, true)}`),
            el('span', null, `${tr ? 'Kâr İhtimali' : 'Profit Prob.'}: ${tr ? '%' : ''}${mc.popPct.toFixed(1)}${tr ? '' : '%'}`),
            el('span', null, `P10 ${money(mc.p10Usd, true)} · P50 ${money(mc.p50Usd, true)} · P90 ${money(mc.p90Usd, true)}`),
            el('span', null, `CVaR 5% ${money(mc.cvar5Usd, true)}`)
          )
        );
      }
      body.appendChild(
        el(
          'div',
          { className: 'v14-table-scroll' },
          el(
            'table',
            { className: 'v14-mini-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, tr ? 'Senaryo' : 'Scenario'),
                el('th', { className: 'ta-right' }, tr ? 'Nakit Sonuç' : 'Realized Cash'),
                el('th', { className: 'ta-right' }, tr ? 'Kalan Steam' : 'Steam Left'),
                el('th', { className: 'ta-right' }, tr ? 'Likidasyon' : 'Liquidation'),
                el('th', { className: 'ta-right' }, tr ? 'Net Portföy' : 'Net Outcome'),
                el('th', { className: 'ta-right' }, tr ? 'Süre' : 'Days'),
                el('th', null, tr ? 'Yedek Çıkış' : 'Re-Opt')
              )
            ),
            el(
              'tbody',
              null,
              ...rs.scenarioList.map((sc) =>
                el(
                  'tr',
                  null,
                  el('td', null, tr ? sc.labelTr : sc.labelEn),
                  el('td', { className: `ta-right num ${sc.realizedCashProfitUsd >= 0 ? 'txt-mint' : 'txt-amber'}` }, money(sc.realizedCashProfitUsd, true)),
                  el('td', { className: 'ta-right num txt-gold' }, money(sc.remainingSteamWalletUsd)),
                  el('td', { className: 'ta-right num' }, money(sc.estimatedLiquidationValueUsd ?? 0)),
                  el('td', { className: `ta-right num ${sc.netPortfolioOutcomeUsd >= 0 ? 'txt-mint' : 'txt-crimson'}`, style: { fontWeight: '700' } }, money(sc.netPortfolioOutcomeUsd, true)),
                  el('td', { className: 'ta-right num' }, `~${sc.estimatedDays ?? p.maxDays}${tr ? 'g' : 'd'}`),
                  el('td', { className: 'txt-muted', style: { fontSize: '10.5px' } }, sc.reoptimizedUnits > 0 ? `+${sc.reoptimizedUnits} ${tr ? 'yedek' : 'alt'}` : '—')
                )
              )
            )
          )
        )
      );
    } else if (activeAnalyticsTab === 'prices') {
      body.appendChild(
        el(
          'div',
          { className: 'v14-table-scroll' },
          el(
            'table',
            { className: 'v14-mini-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, tr ? '1. Adım Ürünü' : 'Step 1 Item'),
                el('th', { className: 'ta-right' }, tr ? 'Anında' : 'Instant'),
                el('th', { className: 'ta-right' }, tr ? 'Hızlı' : 'Fast'),
                el('th', { className: 'ta-right' }, tr ? 'Gerçekçi' : 'Realistic'),
                el('th', { className: 'ta-right' }, tr ? 'Sabırlı' : 'Patient'),
                el('th', { className: 'ta-right' }, tr ? 'İyimser' : 'Optimistic'),
                el('th', { className: 'ta-right' }, tr ? 'Manip. Risk' : 'Manip Risk'),
                el('th', { className: 'ta-right' }, tr ? 'Güven' : 'Data Rel.')
              )
            ),
            el(
              'tbody',
              null,
              ...p.leg1Lines.map((l) =>
                el(
                  'tr',
                  null,
                  el('td', null, `${l.qty}× ${l.item.n}`),
                  el('td', { className: 'ta-right num' }, money(l.steamPrice?.instantUsd || 0)),
                  el('td', { className: 'ta-right num' }, money(l.steamPrice?.fastUsd || 0)),
                  el('td', { className: 'ta-right num txt-mint', style: { fontWeight: '700' } }, money(l.steamPrice?.realisticUsd || 0)),
                  el('td', { className: 'ta-right num' }, money(l.steamPrice?.patientUsd || 0)),
                  el('td', { className: 'ta-right num txt-muted' }, money(l.steamPrice?.optimisticUsd || 0)),
                  el('td', { className: 'ta-right num' }, `${l.quality?.manipulationRisk ?? 0}/100`),
                  el('td', { className: 'ta-right num' }, `${l.quality?.dataReliability ?? 0}/100`)
                )
              )
            )
          )
        )
      );
    } else if (activeAnalyticsTab === 'routes') {
      body.appendChild(
        el(
          'div',
          { className: 'v14-table-scroll' },
          el(
            'table',
            { className: 'v14-mini-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, tr ? 'Pazar Rotası' : 'Market Route'),
                el('th', { className: 'ta-right' }, tr ? 'Net Nakit Kârı' : 'Net Cash Profit'),
                el('th', { className: 'ta-right' }, tr ? 'Getiri' : 'ROI'),
                el('th', { className: 'ta-right' }, tr ? 'Yatırım' : 'Deployed'),
                el('th', { className: 'ta-right' }, tr ? 'Süre' : 'Cycle')
              )
            ),
            el(
              'tbody',
              null,
              ...(currentRoutes || []).map((r) =>
                el(
                  'tr',
                  null,
                  el('td', { style: { fontWeight: '600' } }, tr ? r.labelTr : r.labelEn),
                  el('td', { className: `ta-right num ${r.profitUsd > 0 ? 'txt-mint' : 'txt-muted'}`, style: { fontWeight: '700' } }, money(r.profitUsd, true)),
                  el('td', { className: 'ta-right num' }, fmtPct(r.roiPct, true)),
                  el('td', { className: 'ta-right num' }, money(r.deployedUsd)),
                  el('td', { className: 'ta-right num' }, r.days)
                )
              )
            )
          )
        )
      );
    } else {
      const ev = app.market.steamEvidence || {};
      const steamTotal = (ev.historyCount || 0) + (ev.dailyHistoryCount || 0);
      body.appendChild(
        el(
          'p',
          { className: 'strategy-data-note' },
          tr
            ? `Canlı Veri Kapsamı: ${steamTotal} ürünün son 24 saatlik gerçek Steam satış geçmişi, ${ev.csfloatHistoryCount || 0} ürünün gerçek CSFloat satış grafiği aktif. Bu planda Steam satış doğrulama oranı %${p.entrySteamSalesCoveragePct}, çıkış geçmişi kapsamı %${p.cashCoveragePct}.`
            : `Live Coverage: ${steamTotal} items with 24h Steam sales history, ${ev.csfloatHistoryCount || 0} items with CSFloat sales graphs. This plan has ${p.entrySteamSalesCoveragePct}% Steam sales coverage and ${p.cashCoveragePct}% exit history coverage.`
        )
      );
      if (backtestCache) {
        body.appendChild(
          el(
            'p',
            { className: 'strategy-data-note' },
            `${backtestCache.modelReadiness}: ${backtestCache.readinessNote} (${tr ? 'Kayıtlı öneri' : 'Logged'}: ${backtestCache.totalLoggedRecommendations}, ${tr ? 'Snapshot' : 'Snapshots'}: ${backtestCache.totalPriceSnapshots})`
          )
        );
      }
    }

    drawer.appendChild(body);
    return drawer;
  }

  function renderStudio() {
    const host = getHost();
    if (!host || !currentSuite) return;
    clearNode(host);

    const tr = isTr();
    const s = app.settings;
    const mkt = MARKETPLACES[s.marketplace] || MARKETPLACES.CSFLOAT;
    const profiles = currentSuite.profiles || [];
    const ev = app.market.steamEvidence || {};
    const steamTotal = (ev.historyCount || 0) + (ev.dailyHistoryCount || 0);
    const cfTotal = ev.csfloatHistoryCount || 0;

    let selectedEntry = profiles.find((p) => p.id === activeProfileId && p.plan);
    if (!selectedEntry) {
      selectedEntry = profiles.find((p) => p.id === 'SPREAD_AI' && p.plan) || profiles.find((p) => p.plan) || profiles[0];
      if (selectedEntry) activeProfileId = selectedEntry.id;
    }
    if (selectedEntry && !CORE_IDS.includes(selectedEntry.id)) {
      showExtraProfiles = true;
    }

    // 1. Quiet Single-Line Telemetry Bar (100% honest Live vs Snapshot indicator)
    const isLiveFeed = app.market.sourceMode === 'live-edge';
    host.appendChild(
      el(
        'div',
        { className: 'v14-status-line num' },
        el(
          'div',
          { className: 'v14-status-left' },
          el(
            'span',
            null,
            el('span', { className: `v14-dot-live ${isLiveFeed ? '' : 'is-snapshot'}` }),
            isLiveFeed
              ? (tr ? `Canlı · ${formatAgeMinutes(app.market.updatedAt, true)}` : `Live · ${formatAgeMinutes(app.market.updatedAt, false)}`)
              : (tr ? `Önbellek · ${formatAgeMinutes(app.market.updatedAt, true)}` : `Snapshot · ${formatAgeMinutes(app.market.updatedAt, false)}`)
          ),
          el('span', null, `· ${currentSuite.universeSize.toLocaleString(tr ? 'tr-TR' : 'en-US')} ${tr ? 'skin' : 'items'}`),
          el('span', null, `· ${currentSuite.computedMs} ms`)
        ),
        el(
          'div',
          { className: 'v14-status-right' },
          el('span', null, tr ? `Steam 24s DB: ${steamTotal}` : `Steam 24h DB: ${steamTotal}`),
          el('span', null, `· CSFloat DB: ${cfTotal}`)
        )
      )
    );

    // 2. Master-Detail Layout: Left Strategy Rail (305px) | Right Active Blueprint (1fr)
    const masterDetail = el('div', { className: 'v14-master-detail' });

    const modeStrip = el('aside', { className: 'v14-mode-strip', 'aria-label': tr ? 'Strateji Profilleri' : 'Strategy Profiles' });
    const coreEntries = CORE_IDS.map((id) => profiles.find((pr) => pr.id === id)).filter(Boolean);
    const extraEntries = profiles.filter((pr) => !CORE_IDS.includes(pr.id));

    modeStrip.appendChild(
      el('div', { className: 'v14-rail-heading' }, tr ? 'ANA STRATEJİLER' : 'CORE STRATEGIES')
    );

    const coreGrid = el('div', { className: 'v14-core-grid', role: 'listbox', 'aria-label': tr ? 'Ana Strateji Modları' : 'Core Strategy Modes' });
    for (const entry of coreEntries) {
      const p = entry.plan;
      const meta = SHORT_NAMES[entry.id] || { en: entry.tagEn, tr: entry.tagTr };
      const isSelected = entry.id === activeProfileId;
      coreGrid.appendChild(
        el(
          'button',
          {
            type: 'button',
            role: 'option',
            'aria-selected': String(isSelected),
            className: `v14-mode-tab ${isSelected ? 'is-selected' : ''} ${!p ? 'is-empty' : ''}`,
            onClick: () => {
              if (!p) return;
              activeProfileId = entry.id;
              syncDockBadges();
              renderStudio();
              hydrateActivePlanListings(currentSuite);
            }
          },
          el(
            'div',
            { className: 'v14-mode-top' },
            el('span', { className: 'v14-mode-name' }, tr ? meta.tr : meta.en),
            meta.hintTr ? el('span', { className: 'v14-mode-tag-dot' }, tr ? meta.hintTr : meta.hintEn) : null
          ),
          p
            ? el(
              'div',
              { className: 'v14-mode-bottom num' },
              el('span', { className: 'v14-mode-profit' }, `${money(p.cashOnlyProfitUsd, true)} `, el('small', null, `(${fmtPct(p.cashOnlyRoiPct, true)})`)),
              el('span', { className: 'v14-mode-sub' }, `~${p.minDays}–${p.maxDays}${tr ? 'g' : 'd'} · ${p.riskSuite?.riskGrade || '—'}`)
            )
            : el('div', { className: 'v14-mode-sub' }, tr ? 'Uygun plan yok' : 'No route')
        )
      );
    }
    modeStrip.appendChild(coreGrid);

    // Toggle button for the 8 specialized strategies right inside the rail
    const moreBtn = el(
      'button',
      {
        type: 'button',
        className: `v14-more-toggle-btn ${showExtraProfiles ? 'is-open' : ''}`,
        'aria-expanded': String(showExtraProfiles),
        onClick: () => {
          showExtraProfiles = !showExtraProfiles;
          renderStudio();
        }
      },
      el('span', null, showExtraProfiles ? (tr ? '− 8 Özel Stratejiyi Gizle' : '− Hide 8 Specialized') : (tr ? '+ 8 Özel Strateji (Kasa, Sabırlı, Avcı…)' : '+ 8 Specialized (Cases, Patient, Hunter…)')),
      el('span', { className: 'v14-chevron' }, showExtraProfiles ? '▴' : '▾')
    );
    modeStrip.appendChild(moreBtn);

    if (showExtraProfiles) {
      const extraGrid = el('div', { className: 'v14-extra-grid' });
      for (const entry of extraEntries) {
        const p = entry.plan;
        const meta = SHORT_NAMES[entry.id] || { en: entry.tagEn, tr: entry.tagTr };
        const isSelected = entry.id === activeProfileId;
        extraGrid.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `v14-extra-chip ${isSelected ? 'is-selected' : ''} ${!p ? 'is-empty' : ''}`,
              title: tr ? entry.titleTr : entry.titleEn,
              onClick: () => {
                if (!p) return;
                activeProfileId = entry.id;
                syncDockBadges();
                renderStudio();
              }
            },
            el('span', { className: 'v14-extra-chip-name' }, tr ? meta.tr : meta.en),
            el('span', { className: 'v14-extra-chip-val num' }, p ? money(p.cashOnlyProfitUsd, true) : '—')
          )
        );
      }
      modeStrip.appendChild(extraGrid);
    }

    masterDetail.appendChild(modeStrip);

    // 3. Right Stage: Active Strategy Blueprint Card
    const p = selectedEntry?.plan || null;
    if (!p) {
      masterDetail.appendChild(
        el(
          'div',
          { className: 'v14-blueprint-box' },
          el(
            'div',
            { className: 'strategy-caution' },
            tr
              ? 'Bu bütçe ve filtrelerle kârlı bir strateji bulunamadı. Bütçeyi artırmayı, "En Fazla Adet" / "Satış Hızı" filtresini genişletmeyi veya "Sadece Doğrulanmış" seçeneğini kapatmayı deneyin.'
              : 'No profitable strategy fits this budget and filter set. Try increasing the budget, relaxing Max Items / Sell Speed, or disabling Verified Only.'
          )
        )
      );
      host.appendChild(masterDetail);
      return;
    }

    const rs = p.riskSuite;
    const mc = rs?.monteCarlo;
    const vInfo = verifyPill(p.verifiedStatus, tr);
    const aiPlan = currentSuite.recommended;
    const deltaVsAi = aiPlan && aiPlan.profileId !== p.profileId ? p.cashOnlyProfitUsd - aiPlan.cashOnlyProfitUsd : null;

    const bp = el('div', { className: 'v14-blueprint-box' });

    bp.appendChild(
      el(
        'div',
        { className: 'v14-bp-header' },
        el(
          'div',
          { className: 'v14-bp-title-wrap' },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '5px' } },
            el('h4', { className: 'v14-bp-heading' }, tr ? selectedEntry.tagTr : selectedEntry.tagEn),
            el('span', { className: `v14-verify-inline ${vInfo.cls}` }, vInfo.text),
            verifyingActiveAsks
              ? el('span', { className: 'v14-verify-inline is-info' }, tr ? '⟳ Aktif Steam ilanları doğrulanıyor…' : '⟳ Verifying live Steam asks…')
              : null
          ),
          el('p', { className: 'v14-bp-subtitle' }, tr ? selectedEntry.titleTr : selectedEntry.titleEn),
          deltaVsAi !== null
            ? el(
              'div',
              { className: 'v14-delta-note num', style: { marginTop: '5px' } },
              tr
                ? `SPREAD AI ile fark: ${money(deltaVsAi, true)} · Bu planın toplam net kârı: ${money(p.cashOnlyProfitUsd, true)}`
                : `Delta vs SPREAD AI: ${money(deltaVsAi, true)} · This plan's total net profit: ${money(p.cashOnlyProfitUsd, true)}`
            )
            : null
        ),
        el(
          'div',
          { className: 'v14-bp-profit-col num' },
          el('span', { className: 'cash-label' }, tr ? 'TAHMİNİ NET NAKİT KÂRI' : 'EST. NET CASH PROFIT'),
          el(
            'div',
            { className: 'v14-bp-profit-big txt-mint' },
            `${money(p.cashOnlyProfitUsd, true)} `,
            el('small', null, `(${fmtPct(p.cashOnlyRoiPct, true)})`)
          ),
          el(
            'div',
            { className: 'txt-muted', style: { fontSize: '11.5px', marginTop: '2px' } },
            tr
              ? `~${p.minDays}–${p.maxDays} gün · Günlük ${fmtPct(p.roiPerDayPct, true)}`
              : `~${p.minDays}–${p.maxDays} days · ${fmtPct(p.roiPerDayPct, true)}/day`
          )
        )
      )
    );

    if (p.requiresManualVerification || p.verifiedStatus === 'NEEDS_VERIFICATION' || p.maxManipulationRisk >= 45) {
      bp.appendChild(
        el(
          'div',
          { className: 'strategy-caution' },
          tr
            ? '⚠ Bu strateji yüksek makaslı / tam doğrulanmamış ürün içeriyor. Alım yapmadan önce doğrudan Steam & CSFloat linklerinden son satışları kontrol edin.'
            : '⚠ Includes high-spread items pending full live verification. Check the direct Steam & CSFloat links before buying.'
        )
      );
    }

    bp.appendChild(
      el(
        'div',
        { className: 'v14-kpi-strip is-4col num' },
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Yatırım · Boşta' : 'Invested · Idle'),
          el('strong', null, money(p.entryCostUsd)),
          el('small', { className: 'txt-muted', style: { fontSize: '10.5px' } }, tr ? `Boşta: ${money(p.idleCashUsd)}` : `Idle: ${money(p.idleCashUsd)}`)
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Steam Artanı (Kâr Dışı)' : 'Steam Remainder (Excl.)'),
          el('strong', { className: 'txt-gold' }, money(p.leftoverSteamUsd))
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Orta Düşüş Stresi (-5,5%)' : 'Moderate Stress (-5.5%)'),
          el('strong', { className: (p.stressProfitUsd || 0) >= 0 ? 'txt-mint' : 'txt-amber' }, money(p.stressProfitUsd || 0, true))
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Risk Notu · Kâr İhtimali' : 'Risk Grade · Profit Prob.'),
          el('strong', { className: 'txt-ice' }, `${rs?.riskGrade || '—'} · ${mc ? `${tr ? '%' : ''}${mc.popPct.toFixed(0)}${tr ? '' : '%'}` : '—'}`)
        )
      )
    );

    bp.appendChild(
      el(
        'div',
        { className: 'basket-grid-2col' },
        el(
          'div',
          { className: 'basket-col-box' },
          el(
            'div',
            { className: 'basket-col-head' },
            el('span', { className: 'txt-mint' }, `${tr ? '1. Adım: Al & Steam’de Sat' : 'Step 1: Buy & Sell on Steam'} (${p.totalQ1})`),
            el('span', { className: 'num txt-sec' }, `${money(p.entryCostUsd)} → ${money(p.totalNetSteamUsd)} `, marketMark(STEAM_MARKET))
          ),
          ...p.leg1Lines.map((l) => renderCleanItemRow(l, true, mkt, tr))
        ),
        el(
          'div',
          { className: 'basket-col-box' },
          el(
            'div',
            { className: 'basket-col-head' },
            el('span', { className: 'txt-gold' }, `${tr ? '2. Adım: Steam’den Al & Nakde Dön' : 'Step 2: Buy on Steam & Cash Out'} (${p.totalQ2})`),
            el('span', { className: 'num txt-sec' }, `${money(p.totalSteamUsedUsd)} → ${money(p.exitProceedsUsd)}`)
          ),
          ...p.leg2Lines.map((l) => renderCleanItemRow(l, false, mkt, tr))
        )
      )
    );

    bp.appendChild(
      el(
        'div',
        { className: 'basket-footer-actions' },
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: () => {
                app.applyBasket(p);
                document.getElementById('tradeDeskSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            },
            tr ? 'Masaya Yükle →' : 'Load Plan to Desk →'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn',
              onClick: () => app.createTrackedBasketCycle(p)
            },
            tr ? '+ Döngüyü Takibe Al' : '+ Track Cycle'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost',
              onClick: () => {
                const lines = [
                  `SPREAD V14 · ${tr ? selectedEntry.tagTr : selectedEntry.tagEn} (${money(p.capitalUsd)})`,
                  `Net Cash Profit: ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) | Invested: ${money(p.entryCostUsd)} | Days: ${p.minDays}-${p.maxDays}d`,
                  '',
                  `[1] BUY (${mkt.name} -> Steam):`,
                  ...p.leg1Lines.map((l) => `- ${l.qty}x ${l.item.n} @ ${money(l.unitBuyUsd)} -> Steam ${money(l.unitSteamUsd)}`),
                  '',
                  `[2] CASHOUT (Steam -> ${mkt.name}):`,
                  ...p.leg2Lines.map((l) => `- ${l.qty}x ${l.item.n} @ ${money(l.unitSteamUsd)} -> ${mkt.shortName} ${money(l.unitSellUsd)}`),
                  '',
                  'https://spread.haking.tr'
                ].join('\n');
                navigator.clipboard?.writeText(lines).then(
                  () => app.toast(tr ? 'Plan kopyalandı.' : 'Plan copied.'),
                  () => app.toast(tr ? 'Kopyalama başarısız.' : 'Copy failed.', 'warn')
                );
              }
            },
            tr ? 'Kopyala' : 'Copy'
          )
        ),
        el(
          'span',
          { className: 'txt-muted num', style: { fontSize: '11.5px' } },
          tr
            ? `Tüm komisyonlar + ${money(p.totalSlipUsd)} kayma düşüldü`
            : `All fees + ${money(p.totalSlipUsd)} slippage deducted`
        )
      )
    );

    bp.appendChild(renderAnalyticsDrawer(p, tr));
    masterDetail.appendChild(bp);
    host.appendChild(masterDetail);
  }

  function refresh(opts, filters = {}) {
    const host = getHost();
    if (!host) return;
    fetchBacktestOnce();

    if (app.market.initialSyncPending || !app.items.length) {
      renderLoading(isTr() ? 'Canlı piyasa verileri yükleniyor…' : 'Syncing live market snapshot…');
      return;
    }

    const budget = Number(app.settings.capitalUsd) || 0;
    if (budget < 3) {
      renderError(isTr() ? 'Optimizasyon için en az $3 bütçe girin.' : 'Enter at least $3 budget to optimize.');
      return;
    }

    const catalogKey = `${app.market.updatedAt || ''}:${app.market.syncGeneration || 0}:${app.items.length}`;
    const normFilters = {
      cleanOnly: filters.cleanOnly !== false,
      verifiedOnly: Boolean(filters.verifiedOnly),
      maxQty: Number(filters.maxQty) || 0,
      minSpeed: filters.minSpeed || 'FAST',
      splitMode: Boolean(filters.splitMode),
      buyCount: Number(filters.buyCount) || 0,
      sellCount: Number(filters.sellCount) || 0
    };

    const computeKey = JSON.stringify([
      catalogKey,
      budget,
      opts.marketplace,
      opts.buyFeePct,
      opts.sellFeePct,
      opts.withdrawFeePct,
      opts.steamFeeMode,
      opts.steamCustomFeePct,
      opts.useBuyOrderForLeg2,
      normFilters
    ]);

    // Currency or language changed only -> instant <3ms UI re-render with ZERO worker work!
    if (computeKey === lastComputeKey && currentSuite) {
      syncDockBadges();
      renderStudio();
      return;
    }

    lastComputeKey = computeKey;
    lastOptsRef = opts;
    lastFiltersRef = normFilters;
    reqSeq++;
    const w = ensureWorker();

    if (w) {
      // Upload catalog ONCE per market sync so budget/filter clicks clone ZERO item arrays!
      if (uploadedCatalogKey !== catalogKey) {
        uploadedCatalogKey = catalogKey;
        w.postMessage({
          type: 'v14_set_catalog',
          catalogKey,
          items: app.items
        });
      }
      if (!currentSuite) {
        renderLoading(isTr() ? 'Stratejiler hesaplanıyor…' : 'Optimizing strategies…');
      }
      w.postMessage({
        type: 'v14_suite',
        seq: reqSeq,
        catalogKey,
        opts,
        budget,
        filters: { ...normFilters, now: Date.now() }
      });
    } else {
      currentSuite = runV14StrategySuite(app.items, opts, budget, normFilters);
      currentRoutes = scanAlternativeMarketRoutes(app.items, opts, budget);
      syncDockBadges();
      renderStudio();
    }
  }

  function getActivePlan() {
    if (!currentSuite) return null;
    return currentSuite.profiles?.find((p) => p.id === activeProfileId)?.plan || currentSuite.recommended || null;
  }

  function toggleExtraStrategies(force) {
    showExtraProfiles = typeof force === 'boolean' ? force : !showExtraProfiles;
    if (currentSuite) renderStudio();
  }

  return { refresh, getActivePlan, toggleExtraStrategies };
}
