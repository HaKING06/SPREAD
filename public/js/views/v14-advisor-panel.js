/**
 * SPREAD V14.0 — Calm, Focused Strategy Intelligence Studio
 *
 * Designed for 3-second comprehension:
 *  - Clean 4 Core Strategy Tabs (SPREAD AI, Max Profit, Safe Haven, Fast Cash)
 *  - 1-click expandable strip for all 8 Specialized Strategies (zero wall-of-12-cards fatigue!)
 *  - ONE airy, uncluttered Blueprint Card showing exactly what to buy, what to sell, net profit, days & risk
 *  - ONE unified Tabbed Deep-Analytics Drawer (5 Price Scenarios | 10 Stress Tests | Cross-Market Routes | Backtest)
 *  - Zero innerHTML, strict CSP, bilingual TR / EN, non-blocking Web Worker with sequence-ID cancellation.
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
  let reqSeq = 0;
  let lastRequestKey = '';
  let currentSuite = null;
  let currentRoutes = null;
  let activeProfileId = 'SPREAD_AI';
  let showExtraProfiles = false;
  let activeAnalyticsTab = 'stress'; // 'prices' | 'stress' | 'routes' | 'backtest'
  let analyticsOpen = false;
  let backtestCache = null;
  let backtestFetchedAt = 0;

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
      worker.onmessage = ({ data }) => {
        if (!data || data.seq !== reqSeq) return;
        if (data.type === 'v14_quick' && !currentSuite && data.quick?.recommended) {
          renderQuickPreview(data.quick);
        } else if (data.type === 'v14_full') {
          currentSuite = data.suite;
          currentRoutes = data.routes || [];
          renderStudio();
        } else if (data.type === 'v14_error') {
          renderError(data.error);
        }
      };
      worker.onerror = () => {
        worker?.terminate();
        worker = null;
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
          el('span', { className: isLeg1 ? 'txt-mint' : line.m.leg2LossPct <= 10 ? 'txt-mint' : 'txt-muted' }, pctTxt)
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

    // 1. Quiet Single-Line Live Freshness Status
    host.appendChild(
      el(
        'div',
        { className: 'v14-status-line num' },
        el(
          'div',
          { className: 'v14-status-left' },
          el('span', null, el('span', { className: 'v14-dot-live' }), tr ? `Canlı · ${formatAgeMinutes(app.market.updatedAt, true)}` : `Live · ${formatAgeMinutes(app.market.updatedAt, false)}`),
          el('span', null, `· ${currentSuite.universeSize.toLocaleString(tr ? 'tr-TR' : 'en-US')} ${tr ? 'skin' : 'items'}`),
          el('span', null, `· ${currentSuite.computedMs} ms`)
        ),
        el(
          'div',
          { className: 'v14-status-right' },
          el('span', null, tr ? `Steam 24s DB: ${steamTotal}` : `Steam 24h DB: ${steamTotal}`),
          el('span', null, `· ${tr ? 'CSFloat DB' : 'CSFloat DB'}: ${cfTotal}`)
        )
      )
    );

    // 2. Calm 2-Tier Strategy Picker (4 Primary Core Tabs + Collapsible 8 Specialized Profiles)
    const modeStrip = el('div', { className: 'v14-mode-strip' });
    const coreEntries = CORE_IDS.map((id) => profiles.find((pr) => pr.id === id)).filter(Boolean);
    const extraEntries = profiles.filter((pr) => !CORE_IDS.includes(pr.id));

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
              renderStudio();
            }
          },
          el(
            'div',
            { className: 'v14-mode-label' },
            el('span', null, tr ? meta.tr : meta.en),
            meta.hintTr ? el('span', { className: 'v14-mode-tag-dot' }, tr ? meta.hintTr : meta.hintEn) : null
          ),
          p
            ? el(
              'div',
              { className: 'v14-mode-profit num' },
              `${money(p.cashOnlyProfitUsd, true)} `,
              el('small', null, `(${fmtPct(p.cashOnlyRoiPct, true)})`)
            )
            : el('div', { className: 'v14-mode-sub' }, tr ? 'Uygun plan yok' : 'No route'),
          p
            ? el('div', { className: 'v14-mode-sub num' }, `~${p.minDays}–${p.maxDays}${tr ? 'g' : 'd'} · ${tr ? 'Risk' : 'Grade'} ${p.riskSuite?.riskGrade || '—'}`)
            : null
        )
      );
    }
    modeStrip.appendChild(coreGrid);

    // Toggle button for the 8 extra specialized strategies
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
      showExtraProfiles
        ? tr ? '− 8 Özel Stratejiyi Gizle' : '− Hide 8 Specialized Strategies'
        : tr ? '+ 8 Özel Strateji (Kasa, Sabırlı, Az İşlem, Fırsat Avcısı…)' : '+ 8 Specialized Strategies (Cases, Patient, Low Friction, Hunter…)'
    );
    modeStrip.appendChild(el('div', { className: 'v14-more-toggle-row' }, moreBtn));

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
    host.appendChild(modeStrip);

    // 3. ONE Calm, Airy Active Strategy Blueprint Card
    const p = selectedEntry?.plan || null;
    if (!p) {
      host.appendChild(
        el(
          'div',
          { className: 'strategy-caution' },
          tr
            ? 'Bu bütçe ve filtrelerle kârlı bir strateji bulunamadı. Bütçeyi artırmayı veya "Sadece Doğrulanmış" filtresini kapatmayı deneyin.'
            : 'No profitable strategy fits this budget and filter set. Try increasing the budget or disabling "Verified Only".'
        )
      );
      return;
    }

    const rs = p.riskSuite;
    const mc = rs?.monteCarlo;
    const vInfo = verifyPill(p.verifiedStatus, tr);
    const aiPlan = currentSuite.recommended;
    const deltaVsAi = aiPlan && aiPlan.profileId !== p.profileId ? p.cashOnlyProfitUsd - aiPlan.cashOnlyProfitUsd : null;

    const bp = el('div', { className: 'v14-blueprint-box' });

    // Clean Blueprint Header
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
            el('span', { className: `v14-verify-inline ${vInfo.cls}` }, vInfo.text)
          ),
          el('p', { className: 'v14-bp-subtitle' }, tr ? selectedEntry.titleTr : selectedEntry.titleEn),
          deltaVsAi !== null
            ? el(
              'div',
              { className: 'v14-delta-note num', style: { marginTop: '4px' } },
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

    // Caution banner ONLY when genuinely unverified / high risk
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

    // 4 Calm Executive KPIs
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

    // 2 Clean Side-by-Side Execution Columns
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

    // Clean Action Footer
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

    // 4. Single Unified Tabbed Deep Analytics Drawer
    bp.appendChild(renderAnalyticsDrawer(p, tr));
    host.appendChild(bp);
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

    const key = JSON.stringify([
      app.market.updatedAt,
      app.market.syncGeneration,
      budget,
      opts.marketplace,
      opts.buyFeePct,
      opts.sellFeePct,
      opts.withdrawFeePct,
      opts.steamFeeMode,
      opts.steamCustomFeePct,
      opts.useBuyOrderForLeg2,
      Boolean(filters.cleanOnly !== false),
      Boolean(filters.verifiedOnly),
      app.settings.currency,
      isTr()
    ]);

    if (key === lastRequestKey && currentSuite) {
      renderStudio();
      return;
    }
    lastRequestKey = key;
    reqSeq++;
    const w = ensureWorker();

    if (w) {
      if (!currentSuite) {
        renderLoading(isTr() ? 'Stratejiler hesaplanıyor…' : 'Optimizing strategies…');
      }
      w.postMessage({
        type: 'v14_suite',
        seq: reqSeq,
        items: app.items,
        opts,
        budget,
        filters: {
          cleanOnly: filters.cleanOnly !== false,
          verifiedOnly: Boolean(filters.verifiedOnly),
          now: Date.now()
        }
      });
    } else {
      currentSuite = runV14StrategySuite(app.items, opts, budget, filters);
      currentRoutes = scanAlternativeMarketRoutes(app.items, opts, budget);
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
