/**
 * SPREAD V14.3 — Direct Steam Balance → Cashout View (Shared Step-2 Engine)
 *
 * Architecture:
 *  - Single Source of Truth with Trade Desk Step 2:
 *      • Optimizer: shared Web Worker (`v14_cashout`) + `runSteamCashoutSuiteV14`
 *        reusing `prepareV14Universe`, `baseExitOk`, `solveExactExitKnapsack`, `buildSteamCashoutPlan`.
 *      • Desk Rebalance & Replacements: shared `rebalanceBasketLeg(..., 2)` & `suggestDeskReplacementItems(..., 2)`
 *        with a 0%-fee synthetic Steam Wallet Leg 1.
 *      • Live Ask / Bid Verification: shared `app.market.verifySteamLive`.
 *      • Fees & Slippage: shared `calcNetSellUsd` & `slipCost` from `math-engine.js`.
 *  - Any future backend improvement to Leg 2 automatically upgrades this page too!
 *  - Zero innerHTML, strict CSP, bilingual EN/TR, mobile-responsive.
 */

import { DOPPLER_PHASE_META, MARKETPLACES, buildImageUrl } from '../core/config.js';
import { clearNode, el } from '../core/security.js';
import {
  calcNetSellUsd,
  computeVelocityProfile,
  evaluateItemMetrics,
  slipCost
} from '../core/math-engine.js';
import {
  rebalanceBasketLeg,
  suggestDeskReplacementItems
} from '../core/basket-optimizer.js';
import { runSteamCashoutSuiteV14 } from '../core/strategy-profiles.js';
import { hasCurrentSteamAsk } from '../core/execution-stress.js';
import { fmtMoneyFromUsd, fmtMult, fmtPct, fromUsd, getCurrencyMeta, toUsd } from '../core/formatters.js';
import { isTr, t } from '../core/i18n.js';
import { marketLink, STEAM_MARKET } from './market-link.js';

const CASHOUT_PRESETS_USD = [15, 28, 50, 100, 250, 500, 1000];

const PROFILE_SHORT = {
  CASHOUT_AI: { en: 'SPREAD AI', tr: 'SPREAD AI', hintEn: 'Balanced', hintTr: 'Önerilen' },
  CASHOUT_MAX_CASH: { en: 'Max Cash', tr: 'Maks. Nakit', hintEn: 'Lowest Loss', hintTr: 'En Az Kayıp' },
  CASHOUT_SINGLE: { en: 'Single Skin', tr: 'Tek Ürün', hintEn: '1 Skin', hintTr: '1 Çeşit' },
  CASHOUT_FAST: { en: 'Fastest Sell', tr: 'En Hızlı', hintEn: 'Tier A', hintTr: 'Tier A' },
  CASHOUT_INSTANT_BID: { en: 'Instant Bid', tr: 'Anında Sat', hintEn: 'Buy-Order', hintTr: 'Alım Emri' }
};

function expandSearchTokens(q) {
  return String(q || '')
    .toLowerCase()
    .replace(/[|()™★]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => {
      if (tok === 'fn') return 'factory';
      if (tok === 'mw') return 'minimal';
      if (tok === 'ft') return 'field';
      if (tok === 'ww') return 'well';
      if (tok === 'bs') return 'battle';
      return tok;
    });
}

export function initCashoutView(app) {
  const steamInput = document.getElementById('cashoutSteamInput');
  const presetsRow = document.getElementById('cashoutPresetsRow');
  const studioHost = document.getElementById('cashoutStudioHost');
  const deskHost = document.getElementById('cashoutDeskHost');
  const exitCountSel = document.getElementById('cashoutExitCountSelect');
  const maxQtySel = document.getElementById('cashoutMaxQtySelect');
  const speedSel = document.getElementById('cashoutSpeedSelect');
  const cleanToggle = document.getElementById('cashoutCleanToggle');
  const verifiedToggle = document.getElementById('cashoutVerifiedOnly');

  let worker = null;
  let uploadedCatalogKey = '';
  let reqSeq = 0;
  let lastComputeKey = '';
  let computeTimer = null;
  let currentSuite = null;
  let activeProfileId = 'CASHOUT_AI';
  let deskAutoManaged = true;
  let replaceTray = null; // { open, removedName, mode: 'add'|'swap', excludeNames: [] }
  let addSearchOpen = false;
  let addSearchQuery = '';
  let latestSummary = null;
  let verifyingAsks = false;
  let hydratePassKey = '';
  let hydratePassCount = 0;
  const askVerifyAttempts = new Map();

  const filters = {
    sellCount: 0,
    maxQty: 0,
    minSpeed: 'FAST',
    cleanOnly: true,
    verifiedOnly: false
  };

  function money(usd, withSign = false, decimals = 2) {
    return fmtMoneyFromUsd(usd, app.settings.currency, app.market.fxRates, { withSign, decimals });
  }

  function getEvalOpts() {
    const s = app.settings;
    return {
      marketplace: s.marketplace,
      buyFeePct: 0,
      sellFeePct: s.sellFeePct,
      withdrawFeePct: s.withdrawFeePct,
      steamFeeMode: s.steamFeeMode,
      steamCustomFeePct: s.steamCustomFeePct,
      useBuyOrderForLeg2: s.useBuyOrderForLeg2,
      conservativeSteamPrice: s.conservativeSteamPrice
    };
  }

  // Synthetic 0%-fee Leg 1 representing the exact Steam Wallet balance so shared Leg-2 utilities work natively!
  function synthWalletLeg1(steamUsd) {
    return [{ name: '__steam_wallet__', qty: 1, marketUsd: steamUsd, steamUsd }];
  }

  function sharedLeg2RebalanceOpts(extra = {}) {
    return {
      ...getEvalOpts(),
      steamFeeMode: 'CUSTOM',
      steamCustomFeePct: 0,
      buyFeePct: 0,
      fillRemainingBudget: true,
      ...extra
    };
  }

  function getSteamBalanceUsd() {
    return Math.max(1, Number(app.settings.cashoutSteamUsd) || 50);
  }

  function ensureWorker() {
    if (typeof Worker === 'undefined') return null;
    if (!worker) {
      worker = new Worker('/js/portfolio-worker.js', { type: 'module' });
      uploadedCatalogKey = '';
      worker.onmessage = ({ data }) => {
        if (!data || data.seq !== reqSeq) return;
        if (data.type === 'v14_cashout_full') {
          currentSuite = data.suite;
          onSuiteReady();
        } else if (data.type === 'v14_cashout_error') {
          renderStudioError(data.error);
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

  function getActivePlan() {
    if (!currentSuite?.profiles?.length) return null;
    return (
      currentSuite.profiles.find((p) => p.id === activeProfileId && p.plan)?.plan ||
      currentSuite.recommended ||
      currentSuite.profiles.find((p) => p.plan)?.plan ||
      null
    );
  }

  function planToBasketRows(plan) {
    if (!plan?.leg2Lines?.length) return [];
    return plan.leg2Lines.map((l) => ({
      name: l.item.n,
      qty: l.qty,
      steamUsd: Math.round((Number(l.unitSteamUsd) || 0) * 100) / 100,
      marketUsd: Math.round((Number(l.unitSellUsd) || 0) * 100) / 100
    }));
  }

  function loadPlanToDesk(plan, { userTriggered = false, scroll = false } = {}) {
    if (!plan?.leg2Lines?.length) return;
    const rows = planToBasketRows(plan);
    app.settings.cashoutBasket = rows;
    deskAutoManaged = !userTriggered;
    replaceTray = null;
    addSearchOpen = false;
    app.saveSettings();
    renderDesk(true);
    renderStudio();
    if (scroll) {
      document.getElementById('cashoutDeskSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (userTriggered) {
      const tr = isTr();
      app.toast(
        tr
          ? `Nakde dönüş planı masaya yüklendi: ${rows.length} çeşit • ${money(plan.exitProceedsUsd)} tahmini net nakit.`
          : `Cashout plan loaded to desk: ${rows.length} skin(s) • ${money(plan.exitProceedsUsd)} est. net cash.`
      );
    }
  }

  async function hydrateActiveCashoutAsks(suite) {
    if (typeof Worker === 'undefined' || !suite || !app.items?.length) return;
    const mkt = app.settings.marketplace || 'CSFLOAT';
    const now = Date.now();
    const passKey = `${app.market.updatedAt}:${getSteamBalanceUsd()}:${mkt}:${activeProfileId}`;
    if (passKey !== hydratePassKey) {
      hydratePassKey = passKey;
      hydratePassCount = 0;
    }
    if (hydratePassCount >= 2) return;

    const plans = [suite.recommended, getActivePlan()].filter(Boolean);
    const candidates = [];
    const seen = new Set();
    for (const pl of plans) {
      for (const l of pl.leg2Lines || []) {
        const n = l?.item?.n;
        if (!n || seen.has(n)) continue;
        seen.add(n);
        const liveIt = app.findItemByName(n);
        const fresh = liveIt?.stAskVerifiedAt && now - liveIt.stAskVerifiedAt < 10 * 60000;
        const lastTry = askVerifyAttempts.get(`${mkt}:${n}`) || 0;
        if (!fresh && now - lastTry >= 10 * 60000) candidates.push(n);
      }
    }
    if (!candidates.length) return;

    const toFetch = candidates.slice(0, 10);
    const beforeAsk = new Map();
    for (const n of toFetch) {
      askVerifyAttempts.set(`${mkt}:${n}`, now);
      const it = app.findItemByName(n);
      beforeAsk.set(n, Number(it?.stSellOrd || it?.stRecentAsk || it?.s) || 0);
    }

    verifyingAsks = true;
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
            if (prev > 0 && Math.abs(newAsk - prev) >= 0.02 && Math.abs(newAsk - prev) / prev >= 0.015) {
              shifted = true;
            }
          }
        }
      }
    } finally {
      verifyingAsks = false;
    }

    if (app.items !== itemsRef || app.settings.marketplace !== mkt) return;
    if (shifted) {
      hydratePassCount++;
      app.market.syncGeneration = (app.market.syncGeneration || 0) + 1;
      triggerOptimization(true);
    } else if (updatedAny) {
      renderStudio();
      renderDesk(true);
    }
  }

  function onSuiteReady() {
    const valid = (currentSuite?.profiles || []).filter((p) => p.plan);
    const statusEl = document.getElementById('cashoutFilterStatus');
    if (statusEl) {
      statusEl.textContent = isTr()
        ? `${valid.length}/${currentSuite?.profiles?.length || 5} profil hazır`
        : `${valid.length}/${currentSuite?.profiles?.length || 5} profiles ready`;
    }

    const bestPlan = getActivePlan();
    if (bestPlan && (!app.settings.cashoutBasket?.length || deskAutoManaged)) {
      app.settings.cashoutBasket = planToBasketRows(bestPlan);
      app.saveSettings();
    }
    renderStudio();
    renderDesk(true);
    hydrateActiveCashoutAsks(currentSuite);
  }

  function renderStudioError(msg) {
    if (!studioHost) return;
    clearNode(studioHost);
    studioHost.appendChild(
      el(
        'div',
        { className: 'v14-loading-box', style: { borderColor: 'var(--crimson-border)', color: 'var(--crimson)' } },
        msg || (isTr() ? 'Nakde dönüş hesaplanamadı.' : 'Cashout calculation failed.')
      )
    );
  }

  function renderStudioLoading() {
    if (!studioHost) return;
    clearNode(studioHost);
    studioHost.appendChild(
      el(
        'div',
        { className: 'v14-loading-box' },
        el('span', { className: 'v14-spinner' }),
        el(
          'span',
          null,
          isTr()
            ? 'Ortak V14 Adım 2 motoru en az kayıplı nakde dönüş rotalarını tarıyor...'
            : 'Shared V14 Step 2 engine scanning lowest-loss cashout routes...'
        )
      )
    );
  }

  function triggerOptimization(force = false) {
    if (!app.items?.length) return;
    const steamUsd = getSteamBalanceUsd();
    const opts = getEvalOpts();
    const catalogKey = `${app.market.updatedAt || 'init'}:${app.items.length}:${app.market.syncGeneration || 0}`;
    const key = JSON.stringify([catalogKey, steamUsd, opts, filters]);

    if (!force && key === lastComputeKey && currentSuite) {
      renderStudio();
      renderDesk(true);
      return;
    }
    lastComputeKey = key;

    const w = ensureWorker();
    if (!w) {
      // Synchronous fallback (used inside Node DOM tests or browsers without Workers)
      currentSuite = runSteamCashoutSuiteV14(app.items, opts, steamUsd, filters);
      onSuiteReady();
      return;
    }

    reqSeq += 1;
    if (!currentSuite) renderStudioLoading();

    const needsUpload = uploadedCatalogKey !== catalogKey;
    if (needsUpload) {
      uploadedCatalogKey = catalogKey;
      w.postMessage({ type: 'v14_set_catalog', catalogKey, items: app.items });
    }
    w.postMessage({
      type: 'v14_cashout',
      seq: reqSeq,
      catalogKey,
      opts,
      steamBalanceUsd: steamUsd,
      filters
    });
  }

  function scheduleOptimization() {
    if (computeTimer) clearTimeout(computeTimer);
    computeTimer = setTimeout(() => {
      computeTimer = null;
      triggerOptimization(false);
    }, 110);
  }

  function renderPresets() {
    if (!presetsRow) return;
    clearNode(presetsRow);
    const curUsd = getSteamBalanceUsd();
    for (const p of CASHOUT_PRESETS_USD) {
      const isAct = Math.abs(curUsd - p) < 0.01;
      presetsRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `preset-chip num ${isAct ? 'is-active' : ''}`,
            onClick: () => {
              app.settings.cashoutSteamUsd = p;
              deskAutoManaged = true;
              app.saveSettings();
              syncInputValue();
              renderPresets();
              triggerOptimization(false);
            }
          },
          money(p, false, 0)
        )
      );
    }
  }

  function syncInputValue() {
    if (!steamInput) return;
    const disp = fromUsd(getSteamBalanceUsd(), app.settings.currency, app.market.fxRates);
    const focused = document.activeElement === steamInput;
    if (!focused) {
      steamInput.value = disp.toFixed(2);
    }
  }

  function evaluateDeskState() {
    const s = app.settings;
    const steamUsd = getSteamBalanceUsd();
    const rawRows = Array.isArray(s.cashoutBasket) ? s.cashoutBasket : [];
    const isYoupin = s.marketplace === 'YOUPIN';

    let totalSteamUsedUsd = 0;
    let totalGrossCashUsd = 0;
    let totalSlipUsd = 0;
    let totalCashReturnUsd = 0;
    let totalQ2 = 0;
    let instantSumUsd = 0;
    let allHaveBids = rawRows.length > 0;

    const lines = rawRows.map((row, idx) => {
      const found = app.findItemByName(row.name);
      const qty = Math.max(0, Math.floor(Number(row.qty) || 0));
      const unitSteam = Math.max(0.01, Number(row.steamUsd) || Number(found?.s) || 0.01);
      const unitMarket = Math.max(0.01, Number(row.marketUsd) || Number(isYoupin ? found?.yp : found?.cf) || 0.01);
      const steamCostUsd = qty * unitSteam;
      const netSellUnit = calcNetSellUsd(unitMarket, s.sellFeePct, s.withdrawFeePct);
      const grossCash = qty * netSellUnit;
      const slipUsd = qty > 0 ? slipCost(grossCash, qty, found?.q || 0, s.useBuyOrderForLeg2 ? 0.5 : 1.0) : 0;
      const netCash = Math.max(0, grossCash - slipUsd);
      const m2 = steamCostUsd > 0 ? netCash / steamCostUsd : 0;
      const lossPct = steamCostUsd > 0 ? (1 - m2) * 100 : 0;
      const instantBid = isYoupin ? Number(found?.ypo) || 0 : Number(found?.cfo) || 0;
      const instantNet = instantBid > 0 ? qty * calcNetSellUsd(instantBid, s.sellFeePct, s.withdrawFeePct) : null;
      if (instantNet == null || qty === 0) {
        if (qty > 0 && instantNet == null) allHaveBids = false;
      } else {
        instantSumUsd += instantNet;
      }

      totalSteamUsedUsd += steamCostUsd;
      totalGrossCashUsd += grossCash;
      totalSlipUsd += slipUsd;
      totalCashReturnUsd += netCash;
      totalQ2 += qty;

      return {
        idx,
        name: row.name,
        qty,
        steamUsd: unitSteam,
        marketUsd: unitMarket,
        found,
        steamCostUsd,
        netSellUnit,
        grossCash,
        slipUsd,
        netCash,
        m2,
        lossPct,
        instantBid,
        instantNet
      };
    });

    const leftoverSteamUsd = Math.max(0, steamUsd - totalSteamUsedUsd);
    const overSteamUsd = Math.max(0, totalSteamUsedUsd - steamUsd);
    const totalM2 = totalSteamUsedUsd > 0 ? totalCashReturnUsd / totalSteamUsedUsd : 0;
    const effectiveM2 = steamUsd > 0 ? totalCashReturnUsd / steamUsd : 0;
    const conversionLossPct = totalSteamUsedUsd > 0 ? (1 - totalM2) * 100 : 0;
    const avgNetM2 = totalQ2 > 0 ? totalCashReturnUsd / totalQ2 : 0;

    return {
      steamBalanceUsd: steamUsd,
      lines,
      totalSteamUsedUsd: Math.round(totalSteamUsedUsd * 100) / 100,
      leftoverSteamUsd: Math.round(leftoverSteamUsd * 100) / 100,
      overSteamUsd: Math.round(overSteamUsd * 100) / 100,
      totalGrossCashUsd: Math.round(totalGrossCashUsd * 100) / 100,
      totalSlipUsd: Math.round(totalSlipUsd * 100) / 100,
      totalCashReturnUsd: Math.round(totalCashReturnUsd * 100) / 100,
      totalQ2,
      avgNetM2,
      m2: totalM2,
      effectiveM2,
      conversionLossPct: Math.round(conversionLossPct * 100) / 100,
      instantFloorUsd: allHaveBids && totalQ2 > 0 ? Math.round(instantSumUsd * 100) / 100 : null
    };
  }

  function updateHeroAndFooter(summary) {
    latestSummary = summary;
    const tr = isTr();
    const mkt = MARKETPLACES[app.settings.marketplace] || MARKETPLACES.CSFLOAT;

    const multEl = document.getElementById('cashoutHeroMult');
    const ratePillEl = document.getElementById('cashoutHeroRatePill');
    const netCashEl = document.getElementById('cashoutHeroNetCash');
    const netSubEl = document.getElementById('cashoutHeroNetSub');
    const lossEl = document.getElementById('cashoutHeroLoss');
    const lossSubEl = document.getElementById('cashoutHeroLossSub');
    const leftEl = document.getElementById('cashoutHeroLeftover');
    const leftSubEl = document.getElementById('cashoutHeroLeftSub');

    if (multEl) multEl.textContent = fmtMult(summary.m2);
    if (ratePillEl) {
      const ratePct = summary.m2 * 100;
      ratePillEl.textContent = tr ? `%${ratePct.toFixed(1)} Nakit` : `${ratePct.toFixed(1)}% Cash`;
      ratePillEl.className = `pill ${summary.conversionLossPct <= 10 ? 'pill-mint' : summary.conversionLossPct <= 14 ? 'pill-gold' : 'pill-amber'}`;
    }
    if (netCashEl) {
      netCashEl.textContent = money(summary.totalCashReturnUsd);
      netCashEl.className = `metric-cell-val ${summary.overSteamUsd > 0 ? 'txt-crimson' : 'txt-mint'}`;
    }
    if (netSubEl) {
      netSubEl.textContent =
        summary.totalSlipUsd > 0
          ? tr
            ? `Komisyon + ${money(summary.totalSlipUsd)} kayma düşüldü`
            : `After fees + ${money(summary.totalSlipUsd)} slippage`
          : t('cashout.netCashSub');
    }
    if (lossEl) {
      lossEl.textContent =
        summary.conversionLossPct < 0
          ? `+${fmtPct(Math.abs(summary.conversionLossPct), false)}`
          : `-${fmtPct(summary.conversionLossPct, false)}`;
      lossEl.className = `metric-cell-val ${summary.conversionLossPct <= 10 ? 'txt-mint' : summary.conversionLossPct <= 14 ? 'txt-gold' : 'txt-amber'}`;
    }
    if (lossSubEl) {
      const lossUsd = Math.max(0, summary.totalSteamUsedUsd - summary.totalCashReturnUsd);
      lossSubEl.textContent =
        summary.totalSteamUsedUsd > 0
          ? tr
            ? `${money(summary.totalSteamUsedUsd)} harcandı • -${money(lossUsd)} fark`
            : `${money(summary.totalSteamUsedUsd)} spent • -${money(lossUsd)} diff`
          : t('cashout.lossSub');
    }
    if (leftEl) {
      leftEl.textContent =
        summary.overSteamUsd > 0 ? `-${money(summary.overSteamUsd)}` : money(summary.leftoverSteamUsd);
      leftEl.className = `metric-cell-val ${summary.overSteamUsd > 0 ? 'txt-crimson' : 'txt-gold'}`;
    }
    if (leftSubEl) {
      leftSubEl.textContent =
        summary.overSteamUsd > 0
          ? tr
            ? `Steam bakiyeni ${money(summary.overSteamUsd)} aşıyor!`
            : `Exceeds Steam balance by ${money(summary.overSteamUsd)}!`
          : t('cashout.leftoverSub');
    }

    // Desk Card Badge & Breakdown Footer (Exact Visual Mirror of Step 2 Screenshot!)
    const badge = document.getElementById('cashoutMultBadge');
    if (badge) {
      badge.textContent = `M₂ = ${fmtMult(summary.m2)}`;
      badge.className = `pill ${summary.conversionLossPct <= 10 ? 'pill-mint' : 'pill-gold'}`;
    }
    const outNet = document.getElementById('cashoutOutNetM2');
    if (outNet) {
      outNet.textContent = `${money(summary.avgNetM2)} (${tr ? 'ort.' : 'avg.'})`;
    }
    const outQ2 = document.getElementById('cashoutOutQ2');
    if (outQ2) {
      const variety = summary.lines.length;
      outQ2.textContent =
        summary.overSteamUsd > 0
          ? tr
            ? `${summary.totalQ2} adet • ${variety} çeşit (⚠ Bakiye aşımı: ${money(summary.overSteamUsd)})`
            : `${summary.totalQ2} units • ${variety} skin(s) (⚠ Over balance: ${money(summary.overSteamUsd)})`
          : tr
            ? `${summary.totalQ2} adet • ${variety} çeşit (Steam Kalan: ${money(summary.leftoverSteamUsd)})`
            : `${summary.totalQ2} units • ${variety} skin(s) (Steam Left: ${money(summary.leftoverSteamUsd)})`;
    }
    const outRet = document.getElementById('cashoutOutCashReturn');
    if (outRet) {
      outRet.textContent = money(summary.totalCashReturnUsd);
    }
    const outInst = document.getElementById('cashoutOutInstantFloor');
    if (outInst) {
      outInst.textContent =
        summary.instantFloorUsd != null
          ? `${money(summary.instantFloorUsd)} (${mkt.shortName} Buy-Order)`
          : '—';
    }
    const outLoss = document.getElementById('cashoutOutLossPill');
    if (outLoss) {
      if (summary.conversionLossPct < 0) {
        outLoss.textContent = `${fmtPct(Math.abs(summary.conversionLossPct), true)} ${t('leg.extraGain')}`;
        outLoss.className = 'pill pill-mint';
      } else {
        outLoss.textContent = `${fmtPct(summary.conversionLossPct, false)} ${t('leg.lossWord')}`;
        outLoss.className = `pill ${summary.conversionLossPct <= 11 ? 'pill-mint' : summary.conversionLossPct <= 15 ? 'pill-gold' : 'pill-amber'}`;
      }
    }
  }

  function renderStudio() {
    if (!studioHost) return;
    clearNode(studioHost);
    if (!currentSuite) {
      if (app.items?.length) renderStudioLoading();
      return;
    }

    const tr = isTr();
    const mkt = MARKETPLACES[app.settings.marketplace] || MARKETPLACES.CSFLOAT;
    const profiles = currentSuite.profiles || [];
    const selectedProfile =
      profiles.find((p) => p.id === activeProfileId && p.plan) ||
      profiles.find((p) => p.plan) ||
      null;

    // Status bar
    const statusRow = el(
      'div',
      { className: 'v14-status-line' },
      el(
        'div',
        { className: 'v14-status-left' },
        el('span', { className: `v14-dot-live ${app.market.sourceMode === 'snapshot' ? 'is-snapshot' : ''}` }),
        el(
          'span',
          null,
          tr
            ? `Ortak Adım 2 Motoru • ${currentSuite.universeSize.toLocaleString('tr-TR')} skin tarandı • ${currentSuite.computedMs} ms`
            : `Shared Step-2 Engine • ${currentSuite.universeSize.toLocaleString('en-US')} skins scanned • ${currentSuite.computedMs} ms`
        ),
        verifyingAsks
          ? el('span', { className: 'pill pill-ice', style: { fontSize: '10px', padding: '1px 7px' } }, tr ? 'Steam aktif ilanları doğrulanıyor…' : 'Verifying live Steam asks…')
          : null
      ),
      el(
        'div',
        { className: 'v14-status-right num' },
        el(
          'span',
          null,
          tr
            ? `Hedef Çıkış: ${mkt.name} (Satış %${app.settings.sellFeePct}${app.settings.withdrawFeePct > 0 ? ` + Çekim %${app.settings.withdrawFeePct}` : ''})`
            : `Exit Market: ${mkt.name} (Sell ${app.settings.sellFeePct}%${app.settings.withdrawFeePct > 0 ? ` + Payout ${app.settings.withdrawFeePct}%` : ''})`
        )
      )
    );
    studioHost.appendChild(statusRow);

    if (!selectedProfile?.plan) {
      studioHost.appendChild(
        el(
          'div',
          { className: 'v14-loading-box' },
          tr
            ? 'Bu Steam bakiyesi ve filtrelerle uygun nakde dönüş eşyası bulunamadı. Bakiyeyi artırın veya "Satış Hızı / Doğrulama" filtresini genişletin.'
            : 'No eligible cashout skins matched this Steam balance & filter setup. Try a higher balance or relaxing Speed / Verified filters.'
        )
      );
      return;
    }

    const plan = selectedProfile.plan;
    const isLoaded =
      Array.isArray(app.settings.cashoutBasket) &&
      app.settings.cashoutBasket.length === plan.leg2Lines.length &&
      plan.leg2Lines.every(
        (l, i) =>
          app.settings.cashoutBasket[i]?.name === l.item.n &&
          app.settings.cashoutBasket[i]?.qty === l.qty
      );

    // Left Rail: 5 Cashout Strategy Profiles
    const rail = el(
      'div',
      { className: 'v14-mode-strip' },
      el('div', { className: 'v14-rail-heading' }, tr ? 'NAKDE DÖNÜŞ PROFİLLERİ (5)' : 'CASHOUT PROFILES (5)'),
      el(
        'div',
        { className: 'v14-core-grid' },
        profiles.map((prof) => {
          const pl = prof.plan;
          const meta = PROFILE_SHORT[prof.id] || { en: prof.tagEn, tr: prof.tagTr };
          const isSel = selectedProfile.id === prof.id;
          return el(
            'button',
            {
              type: 'button',
              className: `v14-mode-tab ${isSel ? 'is-selected' : ''} ${!pl ? 'is-empty' : ''}`,
              disabled: !pl,
              onClick: () => {
                if (!pl) return;
                activeProfileId = prof.id;
                renderStudio();
                hydrateActiveCashoutAsks(currentSuite);
              }
            },
            el(
              'div',
              { className: 'v14-mode-top' },
              el('span', { className: 'v14-mode-name' }, tr ? meta.tr : meta.en),
              el('span', { className: 'v14-mode-tag-dot' }, tr ? meta.hintTr : meta.hintEn)
            ),
            el(
              'div',
              { className: 'v14-mode-bottom num' },
              pl
                ? el(
                  'span',
                  { className: 'v14-mode-profit' },
                  money(pl.exitProceedsUsd),
                  ' ',
                  el('small', null, `(-${fmtPct(pl.conversionLossPct, false)})`)
                )
                : el('span', { className: 'txt-muted', style: { fontSize: '12px' } }, '—'),
              pl
                ? el(
                  'span',
                  { className: 'v14-mode-sub' },
                  tr ? `${pl.k2} çeşit • ~${pl.minDays}–${pl.maxDays}g` : `${pl.k2} skin • ~${pl.minDays}–${pl.maxDays}d`
                )
                : null
            )
          );
        })
      )
    );

    // Right Stage: Selected Cashout Blueprint
    const blueprint = el(
      'div',
      { className: 'v14-blueprint-box cashout-blueprint-box' },
      el(
        'div',
        { className: 'v14-bp-header' },
        el(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: '0', flex: '1' } },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } },
            el('span', { className: `pill ${selectedProfile.tagCls}` }, tr ? selectedProfile.tagTr : selectedProfile.tagEn),
            el(
              'span',
              { className: `v14-verify-inline ${plan.cashCoveragePct >= 90 ? 'is-ok' : 'is-info'}` },
              plan.cashCoveragePct >= 90
                ? tr
                  ? `✓ ${mkt.shortName} Satış Doğrulamalı (%${plan.cashCoveragePct})`
                  : `✓ ${mkt.shortName} Sales Verified (${plan.cashCoveragePct}%)`
                : tr
                  ? `● Çoklu Kaynak (%${plan.cashCoveragePct} satış verisi)`
                  : `● Cross-Checked (${plan.cashCoveragePct}% sales history)`
            )
          ),
          el('h4', { className: 'v14-bp-heading' }, tr ? selectedProfile.titleTr : selectedProfile.titleEn),
          el(
            'p',
            { className: 'v14-bp-subtitle num' },
            tr
              ? `${money(plan.totalSteamUsedUsd)} Steam → ${money(plan.exitProceedsUsd)} Net Nakit (${mkt.name}) • Kayıp: ${fmtPct(plan.conversionLossPct, false)} • Süre: ~${plan.minDays}–${plan.maxDays} gün`
              : `${money(plan.totalSteamUsedUsd)} Steam → ${money(plan.exitProceedsUsd)} Net Cash (${mkt.name}) • Loss: ${fmtPct(plan.conversionLossPct, false)} • Time: ~${plan.minDays}–${plan.maxDays} days`
          )
        ),
        el(
          'div',
          { className: 'v14-bp-profit-col' },
          el(
            'div',
            { className: 'v14-bp-profit-big num txt-mint' },
            money(plan.exitProceedsUsd),
            ' ',
            el('small', { className: 'txt-gold' }, `(M₂ ${fmtMult(plan.m2)})`)
          ),
          el(
            'div',
            { className: 'txt-muted num', style: { fontSize: '11px' } },
            tr
              ? `Anında Alım Emri Tabanı: ${plan.instantFloorCashUsd != null ? money(plan.instantFloorCashUsd) : '—'}`
              : `Instant Buy-Order Floor: ${plan.instantFloorCashUsd != null ? money(plan.instantFloorCashUsd) : '—'}`
          )
        )
      ),

      // 4-Cell KPI Strip
      el(
        'div',
        { className: 'v14-kpi-strip is-4col num' },
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Kullanılan Steam' : 'Steam Spent'),
          el('strong', null, `${money(plan.totalSteamUsedUsd)} (${tr ? '%' : ''}${plan.steamUsedPct.toFixed(0)}${tr ? '' : '%'})`)
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Nakit Dönüşüm Kaybı' : 'Conversion Loss'),
          el(
            'strong',
            { className: plan.conversionLossPct <= 10 ? 'txt-mint' : 'txt-gold' },
            `-${fmtPct(plan.conversionLossPct, false)}`
          )
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Steam’de Kalan' : 'Steam Leftover'),
          el('strong', null, money(plan.leftoverSteamUsd))
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Tahmini Süre (7G Hold Dahil)' : 'Est. Time (Incl. 7D Hold)'),
          el('strong', null, tr ? `~${plan.minDays}–${plan.maxDays} gün` : `~${plan.minDays}–${plan.maxDays} days`)
        )
      ),

      // Recommended Exit Skin Rows
      el(
        'div',
        { className: 'basket-col-box' },
        el(
          'div',
          { className: 'basket-col-head' },
          el('span', { className: 'txt-gold' }, tr ? `ÖNERİLEN NAKDE DÖNÜŞ SEPETİ (${plan.k2} ÇEŞİT • ${plan.totalQ2} ADET)` : `RECOMMENDED CASHOUT BASKET (${plan.k2} SKINS • ${plan.totalQ2} UNITS)`),
          el('span', { className: 'num txt-sec' }, `${money(plan.totalSteamUsedUsd)} → ${money(plan.exitProceedsUsd)}`)
        ),
        plan.leg2Lines.map((line) => {
          const it = line.item;
          const liveIt = app.findItemByName(it.n) || it;
          const liveAskOk = hasCurrentSteamAsk(liveIt);
          const lossLinePct = line.steamCostUsd > 0 ? (1 - line.netCashReturnUsd / line.steamCostUsd) * 100 : 0;
          const vel = computeVelocityProfile(liveIt, app.settings.marketplace, 2);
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
              el('div', { className: 'v14-clean-name', title: it.n }, `${line.qty}x ${it.n}`),
              el(
                'div',
                { className: 'v14-clean-price num' },
                el('span', null, `Steam ${money(line.unitSteamUsd)} → ${mkt.shortName} ${money(line.unitSellUsd)}`),
                el(
                  'span',
                  { className: lossLinePct <= 11 ? 'txt-mint' : 'txt-gold', style: { fontWeight: '700' } },
                  `-${fmtPct(lossLinePct, false)}`
                ),
                el('span', { className: `pill ${vel.pillCls}`, style: { fontSize: '9.5px', padding: '1px 6px' } }, `${vel.shortLabel} • ${vel.volText}`),
                liveAskOk
                  ? el('span', { className: 'v14-live-ask-tag' }, tr ? '✓ Aktif İlan' : '✓ Live Ask')
                  : null
              )
            ),
            el(
              'div',
              { className: 'v14-clean-links' },
              marketLink(STEAM_MARKET, it.n, liveIt, { tr }),
              marketLink(mkt, it.n, liveIt, { tr })
            )
          );
        })
      ),

      // Blueprint Action Footer
      el(
        'div',
        { className: 'basket-footer-actions' },
        el(
          'div',
          { style: { display: 'flex', gap: '7px', flexWrap: 'wrap' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => copyPlanText(plan)
            },
            t('cashout.copyBtn')
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => {
                loadPlanToDesk(plan, { userTriggered: false });
                if (latestSummary) {
                  app.createTrackedCashoutCycle?.(getSteamBalanceUsd(), app.settings.cashoutBasket, latestSummary);
                }
              }
            },
            t('cashout.trackBtn')
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className: `btn btn-sm ${isLoaded ? 'btn-mint' : 'btn-primary'}`,
            onClick: () => loadPlanToDesk(plan, { userTriggered: true, scroll: true })
          },
          isLoaded
            ? tr
              ? '✓ Masada Aktif'
              : '✓ Active on Desk'
            : tr
              ? 'Masaya Yükle →'
              : 'Load to Desk →'
        )
      )
    );

    studioHost.appendChild(el('div', { className: 'v14-master-detail' }, rail, blueprint));
  }

  function renderDesk(rebuildDom = true) {
    const summary = evaluateDeskState();
    updateHeroAndFooter(summary);

    if (!deskHost) return;
    const tr = isTr();
    const cur = app.settings.currency;
    const fx = app.market.fxRates;
    const sym = getCurrencyMeta(cur).symbol;
    const mkt = MARKETPLACES[app.settings.marketplace] || MARKETPLACES.CSFLOAT;
    const rawArr = app.settings.cashoutBasket || [];

    if (!rebuildDom) {
      summary.lines.forEach((line, idx) => {
        const subEl = document.getElementById(`cashoutDeskSub_${idx}`);
        if (subEl) {
          subEl.textContent = `${money(line.steamCostUsd)} Steam → ${money(line.netCash)} (${fmtPct(line.lossPct, false)} ${t('leg.lossWord').toLowerCase()})`;
        }
        const m2El = document.getElementById(`cashoutDeskM2_${idx}`);
        if (m2El) {
          m2El.textContent = `M₂ ${fmtMult(line.m2)}`;
        }
      });
      return;
    }

    clearNode(deskHost);

    if (summary.lines.length === 0) {
      deskHost.appendChild(
        el(
          'div',
          { className: 'v14-loading-box', style: { marginTop: '10px' } },
          tr
            ? 'Masada henüz çıkış eşyası yok. Yukarıdan bir profil yükleyin veya "+ Eşya Ekle" ile ekleyin.'
            : 'No exit skins on the desk yet. Load a profile above or click "+ Add Skin".'
        )
      );
    }

    const totalSteamBasis = Math.max(0.01, summary.totalSteamUsedUsd);

    summary.lines.forEach((line, idx) => {
      const found = line.found;
      const sharePct = (line.steamCostUsd / totalSteamBasis) * 100;
      const rarityColor = found?.rc || '#b0c3d9';
      const imgUrl = buildImageUrl(found?.img || '');
      const vel = found ? computeVelocityProfile(found, app.settings.marketplace, 2) : null;
      const stBuyOrd = Number(found?.stBuyOrd) || 0;
      const instantBid = line.instantBid;

      const qtyInput = el('input', {
        type: 'number',
        step: '1',
        min: '0',
        max: '10000',
        className: 'input num',
        value: String(line.qty),
        onInput: (e) => {
          rawArr[idx].qty = Math.max(0, Math.min(10000, Math.floor(Number(e.target.value) || 0)));
          deskAutoManaged = false;
          app.saveSettings();
          renderDesk(false);
        }
      });

      const steamPriceInput = el('input', {
        type: 'number',
        step: '0.01',
        min: '0.01',
        className: 'input num',
        value: fromUsd(line.steamUsd, cur, fx).toFixed(2),
        onInput: (e) => {
          rawArr[idx].steamUsd = Math.max(0.01, toUsd(parseFloat(e.target.value) || 0, cur, fx));
          deskAutoManaged = false;
          app.saveSettings();
          renderDesk(false);
        }
      });

      const sellPriceInput = el('input', {
        type: 'number',
        step: '0.01',
        min: '0.01',
        className: 'input num',
        value: fromUsd(line.marketUsd, cur, fx).toFixed(2),
        onInput: (e) => {
          rawArr[idx].marketUsd = Math.max(0.01, toUsd(parseFloat(e.target.value) || 0, cur, fx));
          deskAutoManaged = false;
          app.saveSettings();
          renderDesk(false);
        }
      });

      const itemCard = el(
        'div',
        { className: 'desk-basket-item' },
        el(
          'div',
          { className: 'desk-basket-item-head' },
          el(
            'div',
            { className: 'pair-mini-thumb', style: { '--rarity-color': rarityColor } },
            el('img', { src: imgUrl, alt: line.name, loading: 'lazy' })
          ),
          el(
            'div',
            { className: 'desk-basket-item-meta' },
            el(
              'div',
              { className: 'desk-basket-item-title' },
              el('span', { className: 'desk-basket-item-name', title: line.name }, line.name),
              el('span', { className: 'basket-line-share num' }, tr ? `%${sharePct.toFixed(0)}` : `${sharePct.toFixed(0)}%`)
            ),
            el(
              'div',
              { className: 'leg-preview-tags' },
              found?.w ? el('span', { className: `wear-tag wear-${found.w}` }, found.w) : null,
              found?.ph && DOPPLER_PHASE_META[found.ph]
                ? el('span', { className: `phase-tag ${DOPPLER_PHASE_META[found.ph].cls}` }, found.ph)
                : null,
              vel
                ? el(
                  'span',
                  { className: `pill ${vel.pillCls}`, style: { fontSize: '10px', padding: '1px 6px' } },
                  `${vel.shortLabel} • ${vel.volText}`
                )
                : null,
              stBuyOrd > 0 && stBuyOrd < line.steamUsd * 0.985
                ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'pill pill-ice',
                    style: { fontSize: '10px', cursor: 'pointer' },
                    title: tr ? 'Steam Buy-Order (alım emri) ile daha ucuza alma fiyatını uygula' : 'Apply cheaper Steam Buy-Order purchase price',
                    onClick: () => {
                      rawArr[idx].steamUsd = Math.round((stBuyOrd + 0.01) * 100) / 100;
                      deskAutoManaged = false;
                      app.saveSettings();
                      renderDesk(true);
                    }
                  },
                  `${tr ? 'Steam Emirle Al' : 'Steam Buy Order'}: ${money(stBuyOrd)}`
                )
                : null,
              instantBid > 0
                ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'pill pill-gold',
                    style: { fontSize: '10px', cursor: 'pointer' },
                    title: tr ? `${mkt.name} anında satış (buy-order) fiyatını uygula` : `Apply ${mkt.name} instant buy-order price`,
                    onClick: () => {
                      rawArr[idx].marketUsd = instantBid;
                      deskAutoManaged = false;
                      app.saveSettings();
                      renderDesk(true);
                    }
                  },
                  `${mkt.shortName} ${tr ? 'Anında Sat' : 'Instant Bid'}: ${money(instantBid)}`
                )
                : null
            )
          ),
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: '0' } },
            marketLink(STEAM_MARKET, line.name, found, { tr }),
            marketLink(mkt, line.name, found, { tr }),
            rawArr.length > 1
              ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm btn-ghost',
                  style: { padding: '2px 6px', fontSize: '11px', color: 'var(--crimson)' },
                  title: tr ? 'Bu eşyayı çıkar, kalanları orantılı artır ve yerine alternatif öner' : 'Remove item, proportionally scale remaining items & suggest replacements',
                  onClick: () => {
                    const removedName = rawArr[idx]?.name || '';
                    const beforeTotQ = rawArr.reduce((a, x) => a + (Number(x.qty) || 0), 0);
                    rawArr.splice(idx, 1);
                    const steamBal = getSteamBalanceUsd();
                    app.settings.cashoutBasket = rebalanceBasketLeg(
                      synthWalletLeg1(steamBal),
                      rawArr,
                      2,
                      steamBal,
                      sharedLeg2RebalanceOpts(),
                      (n) => app.findItemByName(n)
                    );
                    deskAutoManaged = false;
                    const prevEx = replaceTray?.excludeNames || [];
                    replaceTray = {
                      open: true,
                      removedName,
                      mode: 'add',
                      excludeNames: Array.from(new Set([...prevEx, removedName]))
                    };
                    app.saveSettings();
                    renderDesk(true);
                    renderStudio();
                    const afterTotQ = app.settings.cashoutBasket.reduce((a, x) => a + (Number(x.qty) || 0), 0);
                    app.toast(
                      tr
                        ? `"${removedName}" çıkarıldı → kalan ${app.settings.cashoutBasket.length} eşya orantılı artırıldı (${beforeTotQ} → ${afterTotQ} adet).`
                        : `Removed "${removedName}" → remaining ${app.settings.cashoutBasket.length} item(s) scaled proportionally (${beforeTotQ} → ${afterTotQ} units).`
                    );
                  }
                },
                '✕'
              )
              : el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm btn-ghost',
                  style: { padding: '2px 7px', fontSize: '10.5px', color: 'var(--mint)' },
                  title: tr ? 'Bu eşyanın yerine uygun yeni eşya öner' : 'Suggest a replacement skin for this slot',
                  onClick: () => {
                    const curName = rawArr[0]?.name || '';
                    replaceTray = {
                      open: true,
                      removedName: curName,
                      mode: 'swap',
                      excludeNames: [curName]
                    };
                    renderDesk(true);
                  }
                },
                tr ? '↻ Değiştir' : '↻ Swap'
              )
          )
        ),
        el(
          'div',
          { className: 'desk-basket-inputs-3col' },
          el('div', { className: 'desk-basket-field' }, el('label', null, t('split.qtyLbl')), qtyInput),
          el('div', { className: 'desk-basket-field' }, el('label', null, `${t('leg2.buy')} (${sym})`), steamPriceInput),
          el('div', { className: 'desk-basket-field' }, el('label', null, `${mkt.shortName} ${t('leg2.sell')} (${sym})`), sellPriceInput)
        ),
        el(
          'div',
          { className: 'desk-basket-item-foot num' },
          el(
            'span',
            { id: `cashoutDeskSub_${idx}` },
            `${money(line.steamCostUsd)} Steam → ${money(line.netCash)} (${fmtPct(line.lossPct, false)} ${t('leg.lossWord').toLowerCase()})`
          ),
          el(
            'span',
            {
              id: `cashoutDeskM2_${idx}`,
              className: line.lossPct <= 11 ? 'txt-mint' : 'txt-amber',
              style: { fontWeight: '700' }
            },
            `M₂ ${fmtMult(line.m2)}`
          )
        )
      );

      deskHost.appendChild(itemCard);
    });

    // Shared Smart Replacement Tray (reuses exact same suggestDeskReplacementItems(..., 2)!)
    if (replaceTray?.open) {
      const steamBal = getSteamBalanceUsd();
      const suggestions = suggestDeskReplacementItems(
        app.items,
        synthWalletLeg1(steamBal),
        app.settings.cashoutBasket || [],
        2,
        steamBal,
        sharedLeg2RebalanceOpts(),
        replaceTray.excludeNames || []
      );
      const isSwap = replaceTray.mode === 'swap';
      const trayTitle = isSwap
        ? tr
          ? `✨ "${replaceTray.removedName}" Yerine Değiştirme Önerileri`
          : `✨ Replacement Suggestions for "${replaceTray.removedName}"`
        : replaceTray.removedName
          ? tr
            ? `✨ "${replaceTray.removedName}" çıkarıldı — kalanlar orantılı artırıldı. Yerine eklemek istersen:`
            : `✨ Removed "${replaceTray.removedName}" — remaining scaled proportionally. Or add a replacement:`
          : tr
            ? '✨ Steam Bakiyen İçin En Uygun Nakde Dönüş Eşyaları'
            : '✨ Recommended Low-Loss Cashout Skins for Your Steam Balance';

      const trayBox = el(
        'div',
        { className: 'desk-replace-tray' },
        el(
          'div',
          { className: 'desk-replace-head' },
          el('span', { className: 'desk-replace-title' }, trayTitle),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              style: { padding: '2px 7px', fontSize: '11px' },
              onClick: () => {
                replaceTray = null;
                renderDesk(true);
              }
            },
            '✕'
          )
        )
      );

      if (!suggestions.length) {
        trayBox.appendChild(
          el(
            'div',
            { className: 'txt-muted', style: { fontSize: '11.5px', padding: '4px 2px' } },
            tr
              ? 'Bu Steam bakiyesi için ek uygun alternatif bulunamadı. "+ Eşya Ekle" ile manuel arama yapabilirsin.'
              : 'No additional liquid alternatives matched this Steam balance. Use "+ Add Skin" to search manually.'
          )
        );
      } else {
        const list = el('div', { className: 'desk-replace-list' });
        for (const cand of suggestions) {
          const it = cand.item;
          list.appendChild(
            el(
              'div',
              { className: 'desk-replace-row' },
              el(
                'div',
                { className: 'v14-clean-thumb', style: { '--rarity-color': it.rc || '#9ba3b4' } },
                el('img', { src: buildImageUrl(it.img), alt: it.n, loading: 'lazy' })
              ),
              el(
                'div',
                { className: 'desk-replace-info' },
                el('div', { className: 'desk-replace-name', title: it.n }, it.n),
                el(
                  'div',
                  { className: 'desk-replace-meta num' },
                  el('span', null, `Steam ${money(cand.unitSteamUsd)} → ${mkt.shortName} ${money(cand.unitSellUsd)}`),
                  el('span', { className: cand.spreadPct <= 10 ? 'txt-mint' : 'txt-amber' }, `${fmtPct(cand.spreadPct, false)} ${tr ? 'kayıp' : 'loss'}`),
                  el('span', { className: `pill ${cand.vel.pillCls}`, style: { fontSize: '9.5px', padding: '1px 5px' } }, cand.vel.shortLabel)
                )
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm btn-mint',
                  onClick: () => {
                    const entry = {
                      name: it.n,
                      qty: cand.suggestedQty,
                      steamUsd: cand.unitSteamUsd,
                      marketUsd: cand.unitSellUsd
                    };
                    const curList = Array.isArray(app.settings.cashoutBasket) ? [...app.settings.cashoutBasket] : [];
                    const nextList = isSwap ? [entry] : [...curList, entry];
                    app.settings.cashoutBasket = rebalanceBasketLeg(
                      synthWalletLeg1(steamBal),
                      nextList,
                      2,
                      steamBal,
                      sharedLeg2RebalanceOpts(),
                      (n) => app.findItemByName(n)
                    );
                    deskAutoManaged = false;
                    replaceTray = null;
                    app.saveSettings();
                    renderDesk(true);
                    renderStudio();
                    app.toast(
                      tr
                        ? `"${it.n}" nakde dönüş masasına eklendi ve adetler dengelendi.`
                        : `Added "${it.n}" to Cashout Desk and rebalanced quantities.`
                    );
                  }
                },
                isSwap ? (tr ? '↻ Değiştir' : '↻ Swap') : (tr ? '+ Ekle & Dengele' : '+ Add & Balance')
              )
            )
          );
        }
        trayBox.appendChild(list);
      }
      deskHost.appendChild(trayBox);
    }

    // Inline "+ Eşya Ekle" Live Catalog Search Box
    if (addSearchOpen) {
      const searchBox = el('div', { className: 'cashout-inline-search' });
      const resultsHost = el('div', { className: 'cycle-edit-search-results' });

      const renderSearchResults = (query) => {
        clearNode(resultsHost);
        const tokens = expandSearchTokens(query);
        const steamBal = getSteamBalanceUsd();
        const opts = getEvalOpts();
        const existingNames = new Set((app.settings.cashoutBasket || []).map((x) => x.name.toLowerCase()));
        const matches = [];
        for (const it of app.items || []) {
          if (existingNames.has(it.n.toLowerCase())) continue;
          if (tokens.length > 0) {
            const hay = it.n.toLowerCase();
            if (!tokens.every((tok) => hay.includes(tok))) continue;
          }
          const m = evaluateItemMetrics(it, opts);
          if (!m.hasValidMarket || m.steamUsd <= 0 || m.steamUsd > steamBal) continue;
          if (tokens.length === 0 && (m.leg2LossPct > 14 || it.st || it.sv)) continue;
          matches.push({ it, m });
          if (matches.length >= 60 && tokens.length > 0) break;
        }
        matches.sort((a, b) => a.m.leg2LossPct - b.m.leg2LossPct);
        const top = matches.slice(0, 6);
        if (!top.length) {
          resultsHost.appendChild(
            el(
              'div',
              { className: 'txt-muted', style: { fontSize: '11.5px', padding: '4px 2px' } },
              tr ? 'Bakiyene uygun eşya bulunamadı.' : 'No items matched your Steam balance.'
            )
          );
          return;
        }
        for (const { it, m } of top) {
          resultsHost.appendChild(
            el(
              'div',
              { className: 'cycle-edit-search-row' },
              el(
                'div',
                { className: 'v14-clean-thumb', style: { '--rarity-color': it.rc || '#9ba3b4' } },
                el('img', { src: buildImageUrl(it.img), alt: it.n, loading: 'lazy' })
              ),
              el(
                'div',
                { style: { flex: '1', minWidth: '0' } },
                el('div', { className: 'desk-replace-name', title: it.n }, it.n),
                el(
                  'div',
                  { className: 'desk-replace-meta num' },
                  el('span', null, `Steam ${money(m.steamUsd)} → ${mkt.shortName} ${money(m.marketSellUsd)}`),
                  el('span', { className: m.leg2LossPct <= 11 ? 'txt-mint' : 'txt-amber' }, `-${fmtPct(m.leg2LossPct, false)}`)
                )
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm btn-mint',
                  onClick: () => {
                    const curList = Array.isArray(app.settings.cashoutBasket) ? [...app.settings.cashoutBasket] : [];
                    curList.push({
                      name: it.n,
                      qty: 1,
                      steamUsd: Math.round(m.steamUsd * 100) / 100,
                      marketUsd: Math.round(m.marketSellUsd * 100) / 100
                    });
                    app.settings.cashoutBasket = rebalanceBasketLeg(
                      synthWalletLeg1(steamBal),
                      curList,
                      2,
                      steamBal,
                      sharedLeg2RebalanceOpts(),
                      (n) => app.findItemByName(n)
                    );
                    deskAutoManaged = false;
                    addSearchOpen = false;
                    addSearchQuery = '';
                    app.saveSettings();
                    renderDesk(true);
                    renderStudio();
                    app.toast(tr ? `"${it.n}" eklendi ve adetler dengelendi.` : `Added "${it.n}" and rebalanced quantities.`);
                  }
                },
                tr ? '+ Ekle' : '+ Add'
              )
            )
          );
        }
      };

      const inp = el('input', {
        type: 'text',
        className: 'input',
        value: addSearchQuery,
        placeholder: tr ? 'Skin veya kasa ara (örn: ak red ft, awp, glock)...' : 'Search skin or case (e.g. ak red ft, awp, glock)...',
        onInput: (e) => {
          addSearchQuery = e.target.value;
          renderSearchResults(addSearchQuery);
        }
      });

      searchBox.appendChild(
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          inp,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              onClick: () => {
                addSearchOpen = false;
                renderDesk(true);
              }
            },
            '✕'
          )
        )
      );
      searchBox.appendChild(resultsHost);
      renderSearchResults(addSearchQuery);
      deskHost.appendChild(searchBox);
    }

    // Desk Bottom Toolbar (Exact Mirror of Step 2: ✨ Yerine Eşya Öner · ⚖ Oto Dengele · + Eşya Ekle)
    deskHost.appendChild(
      el(
        'div',
        { className: 'desk-basket-add-row' },
        el(
          'span',
          { className: 'txt-muted num', style: { fontSize: '11px' } },
          tr
            ? `${summary.lines.length} eşya aktif • Çıkarınca kalanlar orantılı artar`
            : `${summary.lines.length} item(s) active • Remaining scale proportionally on remove`
        ),
        el(
          'div',
          { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-mint',
              onClick: () => {
                const isOpen = Boolean(replaceTray?.open && !replaceTray?.removedName);
                replaceTray = isOpen
                  ? null
                  : {
                    open: true,
                    removedName: '',
                    mode: 'add',
                    excludeNames: replaceTray?.excludeNames || []
                  };
                addSearchOpen = false;
                renderDesk(true);
              }
            },
            tr ? '✨ Yerine Eşya Öner' : '✨ Suggest Item'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              onClick: () => {
                const curList = app.settings.cashoutBasket || [];
                if (!curList.length) return;
                const beforeTotQ = curList.reduce((a, x) => a + (Number(x.qty) || 0), 0);
                const steamBal = getSteamBalanceUsd();
                app.settings.cashoutBasket = rebalanceBasketLeg(
                  synthWalletLeg1(steamBal),
                  curList,
                  2,
                  steamBal,
                  sharedLeg2RebalanceOpts(),
                  (n) => app.findItemByName(n)
                );
                deskAutoManaged = false;
                app.saveSettings();
                renderDesk(true);
                const afterTotQ = app.settings.cashoutBasket.reduce((a, x) => a + (Number(x.qty) || 0), 0);
                app.toast(
                  tr
                    ? `Steam bakiyesine göre adetler orantılı dengelendi (${beforeTotQ} → ${afterTotQ} adet).`
                    : `Quantities balanced proportionally to Steam balance (${beforeTotQ} → ${afterTotQ} units).`
                );
              }
            },
            t('split.rebalance')
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => {
                addSearchOpen = !addSearchOpen;
                if (addSearchOpen) replaceTray = null;
                renderDesk(true);
              }
            },
            t('split.addItem')
          )
        )
      )
    );
  }

  function copyPlanText(planOrNull = null) {
    const tr = isTr();
    const mkt = MARKETPLACES[app.settings.marketplace] || MARKETPLACES.CSFLOAT;
    const steamBal = getSteamBalanceUsd();
    const lines = planOrNull?.leg2Lines?.length
      ? planOrNull.leg2Lines.map((l) => `- ${l.qty}x ${l.item.n} @ Steam ${money(l.unitSteamUsd)} -> ${mkt.name} ${money(l.unitSellUsd)}`)
      : (latestSummary?.lines || []).map((l) => `- ${l.qty}x ${l.name} @ Steam ${money(l.steamUsd)} -> ${mkt.name} ${money(l.marketUsd)}`);
    const netOut = planOrNull ? planOrNull.exitProceedsUsd : latestSummary?.totalCashReturnUsd || 0;
    const lossPct = planOrNull ? planOrNull.conversionLossPct : latestSummary?.conversionLossPct || 0;
    const txt = [
      `SPREAD Steam Cashout Plan (${money(steamBal)} Steam -> ${mkt.name})`,
      `Est. Net Cash: ${money(netOut)} (-${fmtPct(lossPct, false)} conversion loss)`,
      '',
      ...lines,
      '',
      'Generated on https://spread.haking.tr/nakit'
    ].join('\n');
    navigator.clipboard?.writeText(txt).then(
      () => app.toast(tr ? 'Nakde dönüş listesi panoya kopyalandı.' : 'Cashout checklist copied to clipboard.'),
      () => app.toast(tr ? 'Panoya kopyalanamadı.' : 'Clipboard copy failed.', 'warn')
    );
  }

  // Wire Controls Once
  steamInput?.addEventListener('input', (e) => {
    const dispVal = parseFloat(e.target.value);
    if (!Number.isFinite(dispVal) || dispVal <= 0) return;
    const usdVal = Math.max(1, Math.min(1000000, toUsd(dispVal, app.settings.currency, app.market.fxRates)));
    app.settings.cashoutSteamUsd = Math.round(usdVal * 100) / 100;
    app.saveSettings();
    renderPresets();
    renderDesk(false);
    scheduleOptimization();
  });

  exitCountSel?.addEventListener('change', (e) => {
    filters.sellCount = Math.max(0, Math.min(10, parseInt(e.target.value, 10) || 0));
    triggerOptimization(false);
  });

  maxQtySel?.addEventListener('change', (e) => {
    filters.maxQty = Math.max(0, parseInt(e.target.value, 10) || 0);
    triggerOptimization(false);
  });

  speedSel?.addEventListener('change', (e) => {
    filters.minSpeed = e.target.value || 'FAST';
    triggerOptimization(false);
  });

  cleanToggle?.addEventListener('change', (e) => {
    filters.cleanOnly = Boolean(e.target.checked);
    triggerOptimization(false);
  });

  verifiedToggle?.addEventListener('change', (e) => {
    filters.verifiedOnly = Boolean(e.target.checked);
    triggerOptimization(false);
  });

  document.getElementById('cashoutApplyBestBtn')?.addEventListener('click', () => {
    const best = currentSuite?.profiles?.find((p) => p.id === 'CASHOUT_MAX_CASH')?.plan || currentSuite?.recommended || getActivePlan();
    if (!best) {
      app.toast(isTr() ? 'Önce geçerli bir Steam bakiyesi girin.' : 'Enter a valid Steam balance first.', 'warn');
      return;
    }
    activeProfileId = best.profileId || 'CASHOUT_MAX_CASH';
    loadPlanToDesk(best, { userTriggered: true, scroll: true });
  });

  document.getElementById('cashoutCopyBtn')?.addEventListener('click', () => {
    copyPlanText(null);
  });

  document.getElementById('cashoutTrackBtn')?.addEventListener('click', () => {
    const summary = evaluateDeskState();
    if (!summary.lines.length || summary.totalQ2 <= 0) {
      app.toast(isTr() ? 'Takibe almak için masada en az 1 çıkış eşyası olmalı.' : 'Add at least 1 cashout skin before tracking.', 'warn');
      return;
    }
    if (summary.overSteamUsd > 0) {
      app.toast(isTr() ? 'Takibe almadan önce Steam bakiyesi aşımını dengeleyin.' : 'Balance Steam overflow before tracking.', 'warn');
      return;
    }
    app.createTrackedCashoutCycle?.(getSteamBalanceUsd(), app.settings.cashoutBasket, summary);
  });

  function render() {
    const mktDisp = MARKETPLACES[app.settings.marketplace] || MARKETPLACES.CSFLOAT;
    document.querySelectorAll('#view-cashout .mkt-name').forEach((node) => {
      node.textContent = mktDisp.name;
    });
    const sym = getCurrencyMeta(app.settings.currency).symbol;
    document.querySelectorAll('#view-cashout .cur-sym').forEach((node) => {
      node.textContent = sym;
    });
    syncInputValue();
    renderPresets();
    if (app.items?.length) {
      triggerOptimization(false);
    } else {
      renderStudioLoading();
    }
    renderDesk(true);
  }

  return { render };
}
