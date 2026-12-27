import { MAX_ENTRY_PRODUCTS, MAX_EXIT_PRODUCTS } from './core/sale-capacity.js';
/**
 * SPREAD (spread.haking.tr) — Main Application Orchestrator
 * Includes Clean History API Routing (/ , /tarayici, /takip, /akademi) & Shareable Deep-Links.
 */

import { MARKETPLACES } from './core/config.js';
import { el } from './core/security.js';
import { evaluateItemMetrics, findOptimalPairs } from './core/math-engine.js';
import { rebalanceBasketLeg, recommendLiveExitsForSteamWallet } from './core/basket-optimizer.js';
import { detectInitialLanguage, isTr, setLang, t } from './core/i18n.js';
import {
  parseSharedSetupFromUrl,
  resolveTabFromPathname,
  syncUrlForTab
} from './core/router-share.js';
import { MarketService } from './services/market-api.js';
import { Vault } from './services/vault-storage.js';
import { initCommandPalette, renderLiveTicker } from './views/header-ticker.js';
import { initCalculatorView } from './views/calculator-view.js';
import { initCashoutView } from './views/cashout-view.js';
import { initScannerView } from './views/scanner-view.js';
import { initTrackerView } from './views/tracker-view.js';
import { initAcademyView } from './views/academy-view.js';
import { initAboutView } from './views/about-view.js';
import { initVaultModal } from './views/vault-modal.js';
import { initShareAndSupportModals } from './views/share-support-modals.js';
import { initInteractiveTour } from './views/tour-guide.js';

class SpreadApp {
  constructor() {
    this.market = new MarketService();
    this.settings = Vault.loadSettings();
    this.cycles = Vault.loadCycles();
    this.customItems = Vault.loadCustomItems();
    this.watchlist = Vault.loadWatchlist();
    this.items = [];
    this.itemIndex = new Map();
    this.activeTab = 'calculator';
    this.dirtyTabs = new Set(['calculator', 'cashout', 'scanner', 'tracker', 'academy', 'about']);
    this.inspectedCycle = null;
    this.latestMetrics = null;

    this.views = {};
    this.cmdPalette = null;
    this.vaultModal = null;
    this.shareSupport = null;
    this.tour = null;
  }

  toast(message, kind = 'ok') {
    const host = document.getElementById('toastHost');
    if (!host) return;
    const node = el(
      'div',
      { className: `toast ${kind === 'warn' ? 'is-warn' : kind === 'err' ? 'is-err' : ''}` },
      el('span', { className: 'toast-dot' }),
      el('span', null, message)
    );
    host.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity 180ms ease';
      setTimeout(() => node.remove(), 200);
    }, 3200);
  }

  rebuildItemIndex() {
    this.itemIndex.clear();
    this.baseMhnIndex = new Map();
    for (const item of this.items) {
      this.itemIndex.set(item.n.toLowerCase(), item);
      if (item.mhn) {
        const bk = item.mhn.toLowerCase();
        const prev = this.baseMhnIndex.get(bk);
        if (!prev || (!item.isGem && (prev.isGem || (item.cf > 0 && (prev.cf <= 0 || item.cf < prev.cf))))) {
          this.baseMhnIndex.set(bk, item);
        }
      }
    }
  }

  findItemByName(name) {
    if (!name) return null;
    const key = name.toLowerCase().trim();
    return this.itemIndex.get(key) || this.baseMhnIndex?.get(key) || null;
  }

  saveSettings() {
    Vault.saveSettings(this.settings);
    this.dirtyTabs.add('calculator');
    this.dirtyTabs.add('cashout');
    this.dirtyTabs.add('scanner');
  }

  saveCycles() {
    Vault.saveCycles(this.cycles);
    this.dirtyTabs.add('tracker');
    const badge = document.getElementById('trackerNavBadge');
    if (badge) {
      badge.textContent = String(this.cycles.filter((c) => c.phase !== 'COMPLETED').length);
    }
  }

  applyThemeToDocument(theme) {
    const active = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', active);
    document.documentElement.style.colorScheme = active === 'light' ? 'light' : 'only dark';
    const csMeta = document.querySelector('meta[name="color-scheme"]');
    if (csMeta) csMeta.setAttribute('content', active === 'light' ? 'light' : 'only dark');
    const tcMeta = document.querySelector('meta[name="theme-color"]');
    if (tcMeta) tcMeta.setAttribute('content', active === 'light' ? '#f3f5f9' : '#06090f');
  }

  captureActiveFx() {
    const fx = this.market?.fxRates || {};
    return {
      TRY: Math.round((Number(fx.TRY) || 0) * 10000) / 10000,
      CNY: Math.round((Number(fx.CNY) || 0) * 10000) / 10000,
      EUR: Math.round((Number(fx.EUR) || 0) * 10000) / 10000
    };
  }

  enrichTrackedRow(row, found) {
    const out = { ...row };
    const ask = Number(found?.stSellOrd || found?.stRecentAsk || found?.s) || 0;
    const last = Number(found?.stLast) || 0;
    if (ask > 0) out.liveAskUsd = Math.round(ask * 100) / 100;
    if (last > 0) out.liveLastSaleUsd = Math.round(last * 100) / 100;
    return out;
  }

  reloadFromVault() {
    this.applyThemeToDocument(Vault.loadTheme());
    this.settings = Vault.loadSettings();
    this.cycles = Vault.loadCycles();
    this.customItems = Vault.loadCustomItems();
    this.watchlist = Vault.loadWatchlist();
    this.items = this.market.rebuildWithCustomItems(this.customItems);
    this.rebuildItemIndex();
    this.syncHeaderControls();
    this.renderAll();
  }

  openCommandPalette(legHint = null, presetMinUsd = null, appendBasket = false) {
    this.cmdPalette?.open(legHint, presetMinUsd, appendBasket);
  }

  switchTab(tabName, opts = {}) {
    const { updateHistory = true, replaceHistory = false, forceRender = false } = opts;
    this.activeTab = tabName;

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `view-${tabName}`);
    });

    if (updateHistory) {
      syncUrlForTab(tabName, replaceHistory);
    }

    if (forceRender || this.dirtyTabs.has(tabName)) {
      this.dirtyTabs.delete(tabName);
      try {
        this.views[tabName]?.render();
      } catch (err) {
        console.error(`[SPREAD] View render error (${tabName}):`, err);
      }
    }
  }

  applyItemToLeg(item, legNum, opts = {}) {
    this.inspectedCycle = null;
    const s = this.settings;
    const m = evaluateItemMetrics(item, {
      marketplace: s.marketplace,
      buyFeePct: s.buyFeePct,
      sellFeePct: s.sellFeePct,
      withdrawFeePct: s.withdrawFeePct,
      steamFeeMode: s.steamFeeMode,
      steamCustomFeePct: s.steamCustomFeePct,
      useBuyOrderForLeg2: s.useBuyOrderForLeg2,
      conservativeSteamPrice: s.conservativeSteamPrice
    });

    if (opts.appendBasket && s.activeBasket) {
      const key = legNum === 1 ? 'leg1' : 'leg2';
      const arr = s.activeBasket[key];
      const existing = arr.find((x) => x.name.toLowerCase() === item.n.toLowerCase());
      if (!existing && arr.length >= (legNum === 1 ? MAX_ENTRY_PRODUCTS : MAX_EXIT_PRODUCTS)) {
        this.toast(isTr() ? 'Sepette bu adımın ürün sınırına ulaşıldı.' : 'This basket leg has reached its product limit.', 'warn');
        return;
      }
      if (existing) {
        existing.qty += 1;
      } else {
        arr.push(
          legNum === 1
              ? { name: item.n, qty: 1, marketUsd: m.marketBuyUsd, steamUsd: m.steamSellUsd || m.steamUsd }
              : { name: item.n, qty: 1, steamUsd: m.steamUsd, marketUsd: m.marketSellUsd }
        );
      }
      // Auto-rebalance quantities cleanly when adding an item to the active basket!
      const evalRebalOpts = {
        marketplace: s.marketplace,
        buyFeePct: s.buyFeePct,
        sellFeePct: s.sellFeePct,
        withdrawFeePct: s.withdrawFeePct,
        steamFeeMode: s.steamFeeMode,
        steamCustomFeePct: s.steamCustomFeePct,
        useBuyOrderForLeg2: s.useBuyOrderForLeg2,
        fillRemainingBudget: true
      };
      if (legNum === 1) {
        s.activeBasket.leg1 = rebalanceBasketLeg(s.activeBasket.leg1, s.activeBasket.leg2, 1, s.capitalUsd, evalRebalOpts, (n) => this.findItemByName(n));
        s.activeBasket.leg2 = rebalanceBasketLeg(s.activeBasket.leg1, s.activeBasket.leg2, 2, s.capitalUsd, evalRebalOpts, (n) => this.findItemByName(n));
      } else {
        s.activeBasket.leg2 = rebalanceBasketLeg(s.activeBasket.leg1, s.activeBasket.leg2, 2, s.capitalUsd, evalRebalOpts, (n) => this.findItemByName(n));
      }
      this.saveSettings();
      this.views.calculator?.render();
      this.toast(
        isTr()
          ? `"${item.n}" ${legNum}. Adım sepetine eklendi ve adetler otomatik dengelendi.`
          : `"${item.n}" added to Step ${legNum} basket and quantities auto-rebalanced.`
      );
      return;
    }

    s.activeBasket = null;
    if (legNum === 1) {
      s.leg1 = {
        name: item.n,
        marketUsd: m.marketBuyUsd,
        steamUsd: m.steamSellUsd || m.steamUsd
      };
    } else {
      s.leg2 = {
        name: item.n,
        steamUsd: m.steamUsd,
        marketUsd: m.marketSellUsd
      };
    }

    this.saveSettings();
    this.switchTab('calculator');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    this.toast(isTr() ? `"${item.n}" ${legNum}. Yöne aktarıldı.` : `"${item.n}" loaded into Leg ${legNum}.`);
  }

  applyPair(item1, item2, m1, m2, maxEntryQty) {
    this.inspectedCycle = null;
    this.settings.activeBasket = null;
    this.settings.leg1 = {
      name: item1.n, maxEntryQty,
      marketUsd: m1.marketBuyUsd,
      steamUsd: m1.steamSellUsd || m1.steamUsd
    };
    this.settings.leg2 = {
      name: item2.n,
      steamUsd: m2.steamUsd,
      marketUsd: m2.marketSellUsd
    };
    this.saveSettings();
    this.switchTab('calculator');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    this.toast(isTr() ? `Strateji uygulandı: ${item1.n} → ${item2.n}` : `Strategy applied: ${item1.n} → ${item2.n}`);
  }

  applyBasket(plan) {
    if (!plan || !plan.leg1Lines?.length || !plan.leg2Lines?.length) return;
    this.inspectedCycle = null;
    const s = this.settings;
    s.activeBasket = {
      leg1: plan.leg1Lines.map((l) => ({
        name: l.item.n,
        qty: l.qty,
        marketUsd: l.unitBuyUsd,
        steamUsd: l.unitSteamUsd
      })),
      leg2: plan.leg2Lines.map((l) => ({
        name: l.item.n,
        qty: l.qty,
        steamUsd: l.unitSteamUsd,
        marketUsd: l.unitSellUsd
      }))
    };
    // Keep leg1/leg2 fallback synced to primary items
    s.leg1 = {
      name: plan.leg1Lines[0].item.n,
      marketUsd: plan.leg1Lines[0].unitBuyUsd,
      steamUsd: plan.leg1Lines[0].unitSteamUsd
    };
    s.leg2 = {
      name: plan.leg2Lines[0].item.n,
      steamUsd: plan.leg2Lines[0].unitSteamUsd,
      marketUsd: plan.leg2Lines[0].unitSellUsd
    };
    this.saveSettings();
    this.switchTab('calculator');
    const deskAnchor = document.getElementById('deskBasketBanner') || document.querySelector('.legs-grid');
    deskAnchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.toast(
      isTr()
        ? `Tüm sepet masaya yüklendi: ${plan.k1} Alım → ${plan.k2} Paralel Çıkış (tüm adet ve fiyatlar düzenlenebilir).`
        : `Full basket loaded to desk: ${plan.k1} Buy → ${plan.k2} Parallel Exit (all quantities & prices live-editable).`
    );
  }

  clearActiveBasket() {
    this.settings.activeBasket = null;
    this.saveSettings();
    this.views.calculator?.render();
    this.toast(isTr() ? 'Tekli çift (1 → 1) masa görünümüne dönüldü.' : 'Switched back to single-pair (1 → 1) desk view.');
  }

  toggleWatchlist(itemName) {
    const idx = this.watchlist.indexOf(itemName);
    if (idx >= 0) {
      this.watchlist.splice(idx, 1);
      this.toast(isTr() ? `"${itemName}" izleme listesinden çıkarıldı.` : `Removed "${itemName}" from watchlist.`);
    } else {
      this.watchlist.unshift(itemName);
      this.toast(isTr() ? `"${itemName}" izleme listesine eklendi.` : `Added "${itemName}" to watchlist.`);
    }
    Vault.saveWatchlist(this.watchlist);
    this.views.scanner?.render();
  }

  addCustomItems(newItems) {
    this.customItems = [...newItems, ...this.customItems];
    Vault.saveCustomItems(this.customItems);
    this.items = this.market.rebuildWithCustomItems(this.customItems);
    this.rebuildItemIndex();
    this.renderAll();
    this.toast(isTr() ? `${newItems.length} özel eşya yerel kasaya eklendi.` : `Added ${newItems.length} custom item(s) to local vault.`);
  }

  deleteCustomItem(customId) {
    this.customItems = this.customItems.filter((x) => x.id !== customId);
    Vault.saveCustomItems(this.customItems);
    this.items = this.market.rebuildWithCustomItems(this.customItems);
    this.rebuildItemIndex();
    this.renderAll();
    this.toast(isTr() ? 'Özel eşya silindi.' : 'Custom item removed.');
  }

  createTrackedCycleFromCalculator() {
    const d = this.latestMetrics;
    if (d?.basketDetail?.overBudgetUsd > 0 || d?.basketDetail?.overSteamUsd > 0) {
      this.toast(isTr() ? 'Takibe almadan önce nakit ve Steam bakiyelerini dengele.' : 'Balance cash and Steam funds before tracking.', 'warn');
      return;
    }
    if (!d || d.capitalUsd <= 0) {
      this.toast(isTr() ? 'Takibe almak için geçerli bir sermaye girin.' : 'Enter a valid starting capital first.', 'warn');
      return;
    }

    const s = this.settings;
    const c1 = d.firstCycle;
    const nowIso = new Date().toISOString();
    const tr = isTr();

    const fxSnap = this.captureActiveFx();

    if (s.activeBasket?.leg1?.length && s.activeBasket?.leg2?.length) {
      const b1 = s.activeBasket.leg1.map((l) => {
        const found = this.findItemByName(l.name);
        return this.enrichTrackedRow(
          {
            name: l.name,
            qty: l.qty,
            marketUsd: Math.round((Number(l.marketUsd) || 0) * 100) / 100,
            steamUsd: Math.round((Number(l.steamUsd) || 0) * 100) / 100,
            img: found?.img || ''
          },
          found
        );
      });
      const b2 = s.activeBasket.leg2.map((l) => {
        const found = this.findItemByName(l.name);
        return this.enrichTrackedRow(
          {
            name: l.name,
            qty: l.qty,
            steamUsd: Math.round((Number(l.steamUsd) || 0) * 100) / 100,
            marketUsd: Math.round((Number(l.marketUsd) || 0) * 100) / 100,
            img: found?.img || ''
          },
          found
        );
      });
      const l1Summary = b1.map((l) => `${l.qty}x ${l.name}`).join(' + ');
      const l2Summary = b2.map((l) => `${l.qty}x ${l.name}`).join(' + ');

      this.cycles.unshift({
        id: `cyc-basket-${Date.now()}`,
        marketplace: s.marketplace,
        capitalUsd: Math.round(d.capitalUsd * 100) / 100,
        item1Name: b1.length === 1 ? b1[0].name : `${tr ? 'Sepet' : 'Basket'} (${b1.length}): ${l1Summary}`,
        item1Img: b1[0]?.img || '',
        qty1: c1.q1,
        item2Name: b2.length === 1 ? b2[0].name : `${tr ? 'Paralel Çıkış' : 'Split Exit'} (${b2.length}): ${l2Summary}`,
        item2Img: b2[0]?.img || '',
        qty2: c1.q2,
        basketLeg1: b1,
        basketLeg2: b2,
        deskSnapshot: {
          savedAt: nowIso,
          exactPrices: true,
          marketplace: s.marketplace,
          capitalUsd: Math.round(d.capitalUsd * 100) / 100,
          buyFeePct: s.buyFeePct,
          sellFeePct: s.sellFeePct,
          withdrawFeePct: s.withdrawFeePct,
          steamFeeMode: s.steamFeeMode,
          steamCustomFeePct: s.steamCustomFeePct,
          useBuyOrderForLeg2: Boolean(s.useBuyOrderForLeg2),
          isBasket: true,
          savedCurrency: s.currency,
          savedFxRates: fxSnap,
          totalSpent1Usd: Math.round((c1.spentM1 || 0) * 100) / 100,
          totalSteamNetUsd: Math.round((c1.steamAfterLeg1 || 0) * 100) / 100,
          leftoverCashUsd: Math.round((c1.cashLeftAfterLeg1 || 0) * 100) / 100,
          leftoverSteamUsd: Math.round((c1.steamWallet || 0) * 100) / 100,
          leg1: b1,
          leg2: b2
        },
        expectedEndUsd: Math.round(c1.endCashUsd * 100) / 100,
        expectedProfitUsd: Math.round(c1.cashOnlyProfitUsd * 100) / 100,
        expectedRoiPct: Math.round(c1.cashOnlyRoiPct * 100) / 100,
        actualEndUsd: null,
        actualProfitUsd: null,
        note: tr
          ? `Masa Sepeti (${b1.length} Al → ${b2.length} Sat)`
          : `Desk Basket (${b1.length} Buy → ${b2.length} Sell)`,
        phase: 1,
        phaseStartedAt: nowIso,
        cycleStartedAt: nowIso,
        completedAt: null
      });

      this.saveCycles();
      this.switchTab('tracker');
      this.toast(
        tr
          ? `Masadaki çoklu sepet (${b1.length} Al → ${b2.length} Sat) aktif fiyatlarla takibe alındı.`
          : `Desk basket (${b1.length} Buy → ${b2.length} Sell) tracked with exact active price snapshot.`
      );
      return;
    }

    const item1 = this.findItemByName(s.leg1.name);
    const item2 = this.findItemByName(s.leg2.name);
    const s1Row = this.enrichTrackedRow(
      {
        name: s.leg1.name,
        qty: c1.q1,
        marketUsd: Math.round((Number(s.leg1.marketUsd) || 0) * 100) / 100,
        steamUsd: Math.round((Number(s.leg1.steamUsd) || 0) * 100) / 100,
        img: item1?.img || ''
      },
      item1
    );
    const s2Row = this.enrichTrackedRow(
      {
        name: s.leg2.name,
        qty: c1.q2,
        steamUsd: Math.round((Number(s.leg2.steamUsd) || 0) * 100) / 100,
        marketUsd: Math.round((Number(s.leg2.marketUsd) || 0) * 100) / 100,
        img: item2?.img || ''
      },
      item2
    );

    this.cycles.unshift({
      id: `cyc-${Date.now()}`,
      marketplace: s.marketplace,
      capitalUsd: Math.round(d.capitalUsd * 100) / 100,
      item1Name: s.leg1.name,
      item1Img: item1?.img || '',
      qty1: c1.q1,
      item2Name: s.leg2.name,
      item2Img: item2?.img || '',
      qty2: c1.q2,
      basketLeg1: [s1Row],
      basketLeg2: [s2Row],
      deskSnapshot: {
        savedAt: nowIso,
        exactPrices: true,
        marketplace: s.marketplace,
        capitalUsd: Math.round(d.capitalUsd * 100) / 100,
        buyFeePct: s.buyFeePct,
        sellFeePct: s.sellFeePct,
        withdrawFeePct: s.withdrawFeePct,
        steamFeeMode: s.steamFeeMode,
        steamCustomFeePct: s.steamCustomFeePct,
        useBuyOrderForLeg2: Boolean(s.useBuyOrderForLeg2),
        isBasket: false,
        savedCurrency: s.currency,
        savedFxRates: fxSnap,
        totalSpent1Usd: Math.round((c1.spentM1 || 0) * 100) / 100,
        totalSteamNetUsd: Math.round((c1.steamAfterLeg1 || 0) * 100) / 100,
        leftoverCashUsd: Math.round((c1.cashLeftAfterLeg1 || 0) * 100) / 100,
        leftoverSteamUsd: Math.round((c1.steamWallet || 0) * 100) / 100,
        leg1: [s1Row],
        leg2: [s2Row]
      },
      expectedEndUsd: Math.round(c1.endCashUsd * 100) / 100,
      expectedProfitUsd: Math.round(c1.cashOnlyProfitUsd * 100) / 100,
      expectedRoiPct: Math.round(c1.cashOnlyRoiPct * 100) / 100,
      actualEndUsd: null,
      actualProfitUsd: null,
      note: '',
      phase: 1,
      phaseStartedAt: nowIso,
      cycleStartedAt: nowIso,
      completedAt: null
    });

    this.saveCycles();
    this.switchTab('tracker');
    this.toast(tr ? 'Döngü Faz 1 (Gün 0–7) aktif fiyatlarıyla takibe alındı.' : 'Cycle tracked (Phase 1 • Day 0–7) with exact active prices.');
  }

  createTrackedCashoutCycle(steamBalanceUsd, basketLines, summary) {
    if (!Array.isArray(basketLines) || !basketLines.length || !summary) return;
    const s = this.settings;
    const nowIso = new Date().toISOString();
    const fxSnap = this.captureActiveFx();
    const tr = isTr();
    const steamUsd = Math.round((Number(steamBalanceUsd) || 0) * 100) / 100;
    if (steamUsd <= 0) return;

    const b2 = basketLines
      .filter((l) => (Number(l.qty) || 0) > 0)
      .map((l) => {
        const found = this.findItemByName(l.name);
        return this.enrichTrackedRow(
          {
            name: l.name,
            qty: Math.floor(Number(l.qty) || 0),
            steamUsd: Math.round((Number(l.steamUsd) || 0) * 100) / 100,
            marketUsd: Math.round((Number(l.marketUsd) || 0) * 100) / 100,
            img: found?.img || ''
          },
          found
        );
      });
    if (!b2.length) return;

    const synthL1Row = {
      name: tr ? 'Steam Cüzdan Bakiyesi' : 'Steam Wallet Balance',
      qty: 1,
      marketUsd: steamUsd,
      steamUsd,
      img: ''
    };
    const l2Summary = b2.map((l) => `${l.qty}x ${l.name}`).join(' + ');
    const expectedEndUsd = Math.round((Number(summary.totalCashReturnUsd) || 0) * 100) / 100;
    const expectedProfitUsd = Math.round((expectedEndUsd - steamUsd) * 100) / 100;
    const expectedRoiPct = steamUsd > 0 ? Math.round((expectedProfitUsd / steamUsd) * 10000) / 100 : 0;

    this.cycles.unshift({
      id: `cyc-cashout-${Date.now()}`,
      marketplace: s.marketplace,
      capitalUsd: steamUsd,
      actualSteamUsd: steamUsd,
      item1Name: tr ? 'Steam Bakiyesi (Doğrudan Nakde Çevir)' : 'Steam Balance (Direct Cashout)',
      item1Img: '',
      qty1: 1,
      item2Name: b2.length === 1 ? b2[0].name : `${tr ? 'Nakde Dönüş' : 'Cashout'} (${b2.length}): ${l2Summary}`,
      item2Img: b2[0]?.img || '',
      qty2: summary.totalQ2 || b2.reduce((a, x) => a + x.qty, 0),
      basketLeg1: [synthL1Row],
      basketLeg2: b2,
      deskSnapshot: {
        savedAt: nowIso,
        exactPrices: true,
        actualSteamUsd: steamUsd,
        marketplace: s.marketplace,
        capitalUsd: steamUsd,
        buyFeePct: 0,
        sellFeePct: s.sellFeePct,
        withdrawFeePct: s.withdrawFeePct,
        steamFeeMode: 'CUSTOM',
        steamCustomFeePct: 0,
        useBuyOrderForLeg2: Boolean(s.useBuyOrderForLeg2),
        isBasket: b2.length > 1,
        savedCurrency: s.currency,
        savedFxRates: fxSnap,
        totalSpent1Usd: steamUsd,
        totalSteamNetUsd: steamUsd,
        leftoverCashUsd: 0,
        leftoverSteamUsd: Math.round((Number(summary.leftoverSteamUsd) || 0) * 100) / 100,
        leg1: [synthL1Row],
        leg2: b2
      },
      expectedEndUsd,
      expectedProfitUsd,
      expectedRoiPct,
      actualEndUsd: null,
      actualProfitUsd: null,
      note: tr
        ? `Doğrudan Steam Nakde Çevir (${b2.length} çeşit • %${Number(summary.conversionLossPct || 0).toFixed(2)} kayıp)`
        : `Direct Steam Cashout (${b2.length} skin(s) • ${Number(summary.conversionLossPct || 0).toFixed(2)}% loss)`,
      phase: 2,
      phaseStartedAt: nowIso,
      cycleStartedAt: nowIso,
      completedAt: null
    });

    this.saveCycles();
    this.switchTab('tracker');
    window.scrollTo({ top: 0, behavior: 'auto' });
    this.toast(
      tr
        ? `Doğrudan Steam Nakde Çevir planı (${b2.length} çeşit) Faz 2 olarak takibe alındı.`
        : `Direct Steam Cashout plan (${b2.length} skin(s)) tracked as Phase 2.`
    );
  }

  createTrackedBasketCycle(plan) {
    if (!plan || !plan.leg1Lines?.length || !plan.leg2Lines?.length) return;
    const s = this.settings;
    const nowIso = new Date().toISOString();
    const fxSnap = this.captureActiveFx();
    const capUsd = Math.round((Number(plan.capitalUsd) || Number(s.capitalUsd) || 0) * 100) / 100;
    const b1 = plan.leg1Lines.map((l) => {
      const found = this.findItemByName(l.item.n) || l.item;
      return this.enrichTrackedRow(
        {
          name: l.item.n,
          qty: l.qty,
          marketUsd: Math.round((Number(l.unitBuyUsd) || 0) * 100) / 100,
          steamUsd: Math.round((Number(l.unitSteamUsd) || 0) * 100) / 100,
          img: l.item.img || found?.img || ''
        },
        found
      );
    });
    const b2 = plan.leg2Lines.map((l) => {
      const found = this.findItemByName(l.item.n) || l.item;
      return this.enrichTrackedRow(
        {
          name: l.item.n,
          qty: l.qty,
          steamUsd: Math.round((Number(l.unitSteamUsd) || 0) * 100) / 100,
          marketUsd: Math.round((Number(l.unitSellUsd) || 0) * 100) / 100,
          img: l.item.img || found?.img || ''
        },
        found
      );
    });
    const l1Summary = b1.map((l) => `${l.qty}x ${l.name}`).join(' + ');
    const l2Summary = b2.map((l) => `${l.qty}x ${l.name}`).join(' + ');
    const tr = isTr();

    this.cycles.unshift({
      id: `cyc-basket-${Date.now()}`,
      marketplace: s.marketplace,
      capitalUsd: capUsd,
      item1Name: plan.k1 === 1 ? b1[0].name : `${tr ? 'Sepet' : 'Basket'} (${plan.k1}): ${l1Summary}`,
      item1Img: b1[0]?.img || '',
      qty1: plan.totalQ1,
      item2Name: plan.k2 === 1 ? b2[0].name : `${tr ? 'Paralel Çıkış' : 'Split Exit'} (${plan.k2}): ${l2Summary}`,
      item2Img: b2[0]?.img || '',
      qty2: plan.totalQ2,
      basketLeg1: b1,
      basketLeg2: b2,
      deskSnapshot: {
        savedAt: nowIso,
        exactPrices: true,
        marketplace: s.marketplace,
        capitalUsd: capUsd,
        buyFeePct: s.buyFeePct,
        sellFeePct: s.sellFeePct,
        withdrawFeePct: s.withdrawFeePct,
        steamFeeMode: s.steamFeeMode,
        steamCustomFeePct: s.steamCustomFeePct,
        useBuyOrderForLeg2: Boolean(s.useBuyOrderForLeg2),
        isBasket: true,
        savedCurrency: s.currency,
        savedFxRates: fxSnap,
        totalSpent1Usd: Math.round((Number(plan.entryCostUsd || plan.totalSpentUsd) || 0) * 100) / 100,
        totalSteamNetUsd: Math.round((Number(plan.totalNetSteamUsd) || 0) * 100) / 100,
        leftoverCashUsd: Math.round((Number(plan.idleCashUsd) || 0) * 100) / 100,
        leftoverSteamUsd: Math.round((Number(plan.leftoverSteamUsd) || 0) * 100) / 100,
        leg1: b1,
        leg2: b2
      },
      expectedEndUsd: Math.round((capUsd + plan.cashOnlyProfitUsd) * 100) / 100,
      expectedProfitUsd: Math.round(plan.cashOnlyProfitUsd * 100) / 100,
      expectedRoiPct: Math.round(plan.cashOnlyRoiPct * 100) / 100,
      actualEndUsd: null,
      actualProfitUsd: null,
      note: tr
        ? `Sepet Planı (${plan.k1} Al → ${plan.k2} Sat) • Güncel emirlerle ${plan.instantFloorProfitUsd == null ? '—' : '$' + plan.instantFloorProfitUsd.toFixed(0)}`
        : `Basket Plan (${plan.k1} Buy → ${plan.k2} Sell) • At current bids ${plan.instantFloorProfitUsd == null ? '—' : '$' + plan.instantFloorProfitUsd.toFixed(0)}`,
      phase: 1,
      phaseStartedAt: nowIso,
      cycleStartedAt: nowIso,
      completedAt: null
    });

    this.saveCycles();
    this.switchTab('tracker');
    this.toast(
      tr
        ? `Akıllı Sepet (${plan.k1} Al → ${plan.k2} Sat) aktif fiyatlarıyla Faz 1 olarak takibe alındı.`
        : `Smart Basket (${plan.k1} Buy → ${plan.k2} Sell) added to Tracker with exact active prices.`
    );
  }

  /**
   * Opens any tracked cycle directly inside the Trade Desk using its exact saved-date
   * prices & fees (without overwriting the user's live working desk!).
   */
  inspectTrackedCycle(cycle) {
    if (!cycle) return;
    const s = this.settings;
    const mkt = cycle.deskSnapshot?.marketplace || cycle.marketplace || s.marketplace || 'CSFLOAT';
    const evalOpts = {
      marketplace: mkt,
      buyFeePct: cycle.deskSnapshot?.buyFeePct ?? 0,
      sellFeePct: cycle.deskSnapshot?.sellFeePct ?? (mkt === 'YOUPIN' ? 1 : 2),
      withdrawFeePct: cycle.deskSnapshot?.withdrawFeePct ?? 0,
      steamFeeMode: cycle.deskSnapshot?.steamFeeMode || 'EXACT_VALVE',
      steamCustomFeePct: cycle.deskSnapshot?.steamCustomFeePct ?? 13.04,
      useBuyOrderForLeg2: Boolean(cycle.deskSnapshot?.useBuyOrderForLeg2),
      conservativeSteamPrice: s.conservativeSteamPrice
    };

    let snapshot = null;
    const isDeferred = Boolean(cycle.exitDeferred || cycle.deskSnapshot?.exitDeferred);
    if (cycle.deskSnapshot?.leg1?.length && (cycle.deskSnapshot?.leg2?.length || isDeferred)) {
      let l2Rows = (cycle.deskSnapshot.leg2 || []).map((l) => ({ ...l }));
      let simulatedLiveExit = false;
      if (l2Rows.length === 0) {
        const walletUsd =
          Number(cycle.actualSteamUsd || cycle.deskSnapshot.actualSteamUsd || cycle.deskSnapshot.totalSteamNetUsd) ||
          cycle.deskSnapshot.leg1.reduce((acc, r) => acc + (Number(r.qty) || 0) * (Number(r.steamUsd) || 0) * 0.8696, 0);
        const liveTop = recommendLiveExitsForSteamWallet(
          this.items,
          walletUsd,
          evalOpts,
          cycle.deskSnapshot.leg1.map((r) => r.name)
        )[0];
        if (liveTop?.lines?.length) {
          l2Rows = liveTop.lines.map((l) => ({
            name: l.name,
            qty: l.qty,
            steamUsd: l.steamUsd,
            marketUsd: l.marketUsd,
            img: l.img
          }));
          simulatedLiveExit = true;
        }
      }
      snapshot = {
        ...cycle.deskSnapshot,
        exactPrices: cycle.deskSnapshot.exactPrices !== false,
        simulatedLiveExit,
        leg1: cycle.deskSnapshot.leg1.map((l) => ({ ...l })),
        leg2: l2Rows
      };
    } else {
      // Graceful fallback for older cycles tracked before deskSnapshot was introduced
      const hydrateLine = (row, legNum) => {
        const found = this.findItemByName(row.name);
        const m = found ? evaluateItemMetrics(found, evalOpts) : null;
        const marketUsd =
          Number(row.marketUsd) > 0
            ? Number(row.marketUsd)
            : Math.round(((legNum === 1 ? m?.marketBuyUsd : m?.marketSellUsd) || found?.cf || 1) * 100) / 100;
        const steamUsd =
          Number(row.steamUsd) > 0
            ? Number(row.steamUsd)
            : Math.round(((legNum === 1 ? (m?.steamSellUsd || m?.steamUsd) : m?.steamUsd) || found?.s || 1.2) * 100) / 100;
        return {
          name: row.name,
          qty: Math.max(1, Math.floor(Number(row.qty) || 1)),
          marketUsd,
          steamUsd,
          img: row.img || found?.img || ''
        };
      };
      const rawL1 = cycle.basketLeg1?.length
        ? cycle.basketLeg1
        : [{ name: cycle.item1Name, qty: cycle.qty1 || 1, img: cycle.item1Img || '' }];
      const rawL2 = cycle.basketLeg2?.length
        ? cycle.basketLeg2
        : [{ name: cycle.item2Name, qty: cycle.qty2 || 1, img: cycle.item2Img || '' }];
      const hasAllPrices = [...rawL1, ...rawL2].every((r) => Number(r.marketUsd) > 0 && Number(r.steamUsd) > 0);
      snapshot = {
        savedAt: cycle.cycleStartedAt || new Date().toISOString(),
        exactPrices: hasAllPrices,
        marketplace: mkt,
        capitalUsd: Number(cycle.capitalUsd) || 100,
        buyFeePct: evalOpts.buyFeePct,
        sellFeePct: evalOpts.sellFeePct,
        withdrawFeePct: evalOpts.withdrawFeePct,
        steamFeeMode: evalOpts.steamFeeMode,
        steamCustomFeePct: evalOpts.steamCustomFeePct,
        useBuyOrderForLeg2: evalOpts.useBuyOrderForLeg2,
        isBasket: rawL1.length > 1 || rawL2.length > 1 || Boolean(cycle.basketLeg1?.length),
        leg1: rawL1.map((r) => hydrateLine(r, 1)),
        leg2: rawL2.map((r) => hydrateLine(r, 2))
      };
    }

    this.inspectedCycle = { cycle, snapshot };
    this.switchTab('calculator', { forceRender: true });
    requestAnimationFrame(() => {
      const anchor = document.getElementById('cycleInspectBanner') || document.getElementById('tradeDeskSection');
      anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  exitCycleInspection({ goTracker = false } = {}) {
    this.inspectedCycle = null;
    if (goTracker) {
      this.switchTab('tracker', { forceRender: true });
    } else {
      this.views.calculator?.render();
    }
  }

  openDeskWithBudget(budgetUsd) {
    const cap = Math.max(1, Math.round((Number(budgetUsd) || 0) * 100) / 100);
    this.inspectedCycle = null;
    this.settings.capitalUsd = cap;
    this.settings.activeBasket = null;
    this.saveSettings();
    this.switchTab('calculator', { forceRender: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  applyInspectedCycleWithLivePrices() {
    const snap = this.inspectedCycle?.snapshot;
    if (!snap) return;
    const s = this.settings;
    s.capitalUsd = Math.round((Number(snap.capitalUsd) || s.capitalUsd) * 100) / 100;
    s.marketplace = snap.marketplace === 'YOUPIN' ? 'YOUPIN' : 'CSFLOAT';
    s.buyFeePct = snap.buyFeePct ?? s.buyFeePct;
    s.sellFeePct = snap.sellFeePct ?? s.sellFeePct;
    s.withdrawFeePct = snap.withdrawFeePct ?? s.withdrawFeePct;
    s.steamFeeMode = snap.steamFeeMode || s.steamFeeMode;
    s.steamCustomFeePct = snap.steamCustomFeePct ?? s.steamCustomFeePct;
    s.useBuyOrderForLeg2 = Boolean(snap.useBuyOrderForLeg2);
    if (snap.isBasket || snap.leg1.length > 1 || snap.leg2.length > 1) {
      s.activeBasket = {
        leg1: snap.leg1.map((l) => ({ name: l.name, qty: l.qty, marketUsd: l.marketUsd, steamUsd: l.steamUsd })),
        leg2: snap.leg2.map((l) => ({ name: l.name, qty: l.qty, steamUsd: l.steamUsd, marketUsd: l.marketUsd }))
      };
    } else {
      s.activeBasket = null;
    }
    if (snap.leg1[0]) {
      s.leg1 = { name: snap.leg1[0].name, marketUsd: snap.leg1[0].marketUsd, steamUsd: snap.leg1[0].steamUsd };
    }
    if (snap.leg2[0]) {
      s.leg2 = { name: snap.leg2[0].name, steamUsd: snap.leg2[0].steamUsd, marketUsd: snap.leg2[0].marketUsd };
    }
    this.inspectedCycle = null;
    this.syncDeskPricesFromMarket();
    this.saveSettings();
    this.syncHeaderControls();
    this.views.calculator?.render();
    this.toast(
      isTr()
        ? 'Döngü güncel canlı fiyatlarla çalışma masasına aktarıldı.'
        : 'Cycle copied to live Trade Desk with current market prices.'
    );
  }

  loadSampleCycles() {
    const now = Date.now();
    const hour = 3600 * 1000;
    const rev = this.findItemByName('Revolution Case');
    const red = this.findItemByName('AK-47 | Redline (Field-Tested)');
    const kw = this.findItemByName('Kilowatt Case');
    const awp = this.findItemByName('AWP | Asiimov (Field-Tested)');
    const tr = isTr();
    const fxSnap = this.captureActiveFx();
    const d1Iso = new Date(now - 134 * hour).toISOString();
    const d2Iso = new Date(now - 256 * hour).toISOString();
    const revRow = {
      name: rev?.n || 'Revolution Case',
      qty: 350,
      marketUsd: Math.round((Number(rev?.cf) || 0.56) * 100) / 100,
      steamUsd: Math.round((Number(rev?.s) || 0.82) * 100) / 100,
      img: rev?.img || ''
    };
    const redRow = {
      name: red?.n || 'AK-47 | Redline (Field-Tested)',
      qty: 11,
      steamUsd: Math.round((Number(red?.s) || 22.4) * 100) / 100,
      marketUsd: Math.round((Number(red?.cf) || 20.1) * 100) / 100,
      img: red?.img || ''
    };
    const kwRow = {
      name: kw?.n || 'Kilowatt Case',
      qty: 420,
      marketUsd: Math.round((Number(kw?.cf) || 0.82) * 100) / 100,
      steamUsd: Math.round((Number(kw?.s) || 1.18) * 100) / 100,
      img: kw?.img || ''
    };
    const awpRow = {
      name: awp?.n || 'AWP | Asiimov (Field-Tested)',
      qty: 4,
      steamUsd: Math.round((Number(awp?.s) || 108.5) * 100) / 100,
      marketUsd: Math.round((Number(awp?.cf) || 98.2) * 100) / 100,
      img: awp?.img || ''
    };

    this.cycles = [
      {
        id: `cyc-demo-${Date.now()}-1`,
        marketplace: 'CSFLOAT',
        capitalUsd: 200,
        item1Name: revRow.name,
        item1Img: revRow.img,
        qty1: revRow.qty,
        item2Name: redRow.name,
        item2Img: redRow.img,
        qty2: redRow.qty,
        basketLeg1: [revRow],
        basketLeg2: [redRow],
        deskSnapshot: {
          savedAt: d1Iso,
          exactPrices: true,
          marketplace: 'CSFLOAT',
          capitalUsd: 200,
          buyFeePct: 0,
          sellFeePct: 2,
          withdrawFeePct: 0,
          steamFeeMode: 'EXACT_VALVE',
          steamCustomFeePct: 13.04,
          useBuyOrderForLeg2: false,
          isBasket: false,
          savedCurrency: this.settings.currency,
          savedFxRates: fxSnap,
          leg1: [revRow],
          leg2: [redRow]
        },
        expectedEndUsd: 244.8,
        expectedProfitUsd: 44.8,
        expectedRoiPct: 22.4,
        actualEndUsd: null,
        actualProfitUsd: null,
        note: tr ? 'Örnek aktif Faz 1 döngüsü' : 'Sample active Phase 1 cycle',
        phase: 1,
        phaseStartedAt: d1Iso,
        cycleStartedAt: d1Iso,
        completedAt: null
      },
      {
        id: `cyc-demo-${Date.now()}-2`,
        marketplace: 'CSFLOAT',
        capitalUsd: 350,
        item1Name: kwRow.name,
        item1Img: kwRow.img,
        qty1: kwRow.qty,
        item2Name: awpRow.name,
        item2Img: awpRow.img,
        qty2: awpRow.qty,
        basketLeg1: [kwRow],
        basketLeg2: [awpRow],
        deskSnapshot: {
          savedAt: d2Iso,
          exactPrices: true,
          marketplace: 'CSFLOAT',
          capitalUsd: 350,
          buyFeePct: 0,
          sellFeePct: 2,
          withdrawFeePct: 0,
          steamFeeMode: 'EXACT_VALVE',
          steamCustomFeePct: 13.04,
          useBuyOrderForLeg2: false,
          isBasket: false,
          savedCurrency: this.settings.currency,
          savedFxRates: fxSnap,
          leg1: [kwRow],
          leg2: [awpRow]
        },
        expectedEndUsd: 432.5,
        expectedProfitUsd: 82.5,
        expectedRoiPct: 23.57,
        actualEndUsd: null,
        actualProfitUsd: null,
        note: tr ? 'Örnek aktif Faz 2 dönüş döngüsü' : 'Sample active Phase 2 cashout cycle',
        phase: 2,
        phaseStartedAt: new Date(now - 88 * hour).toISOString(),
        cycleStartedAt: d2Iso,
        completedAt: null
      }
    ];

    this.saveCycles();
    this.views.tracker?.render();
    this.toast(tr ? 'Örnek 2 fazlı CSFloat döngüleri yüklendi.' : 'Sample 2-phase CSFloat cycles loaded.');
  }

  exportCyclesCsv() {
    if (this.cycles.length === 0) {
      this.toast(isTr() ? 'Dışa aktarılacak döngü kaydı yok.' : 'No tracked cycles to export.', 'warn');
      return;
    }
    const csv = Vault.buildCyclesCsv(this.cycles);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spread-cycles-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.toast(isTr() ? 'Döngü defteri CSV olarak indirildi.' : 'Cycle ledger exported as CSV.');
  }

  syncHeaderControls() {
    const s = this.settings;
    document.querySelectorAll('[data-marketplace]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.marketplace === s.marketplace);
    });
    document.querySelectorAll('[data-currency]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.currency === s.currency);
    });

    const buyInp = document.getElementById('buyFeeInput');
    const sellInp = document.getElementById('sellFeeInput');
    const wInp = document.getElementById('withdrawFeeInput');
    const stInp = document.getElementById('steamFeeCustomInput');
    const stBtn = document.getElementById('steamFeeModeBtn');

    if (buyInp) buyInp.value = String(s.buyFeePct);
    if (sellInp) sellInp.value = String(s.sellFeePct);
    if (wInp) wInp.value = String(s.withdrawFeePct);
    if (stInp) stInp.value = String(s.steamCustomFeePct);
    if (stBtn) {
      if (s.steamFeeMode === 'EXACT_VALVE') {
        stBtn.textContent = 'Valve Cent';
        stBtn.className = 'fee-mode-pill';
      } else if (s.steamFeeMode === 'DIV_115') {
        stBtn.textContent = '÷ 1.15';
        stBtn.className = 'fee-mode-pill';
      } else {
        stBtn.textContent = isTr() ? 'Özel %' : 'Custom %';
        stBtn.className = 'fee-mode-pill is-custom';
      }
    }
  }

  wireHeaderControls() {
    // Brand logo click -> Home /
    document.getElementById('brandHomeLink')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.switchTab('calculator');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // Language Switcher (EN default / TR auto-detect + persisted user choice)
    document.querySelectorAll('[data-lang-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLang = btn.dataset.langBtn;
        setLang(nextLang, true);
        this.syncHeaderControls();
        syncUrlForTab(this.activeTab, true);
        this.renderAll();
        this.tour?.refresh();
        this.toast(nextLang === 'tr' ? 'Dil Türkçe olarak kaydedildi.' : 'Language saved as English.');
      });
    });

    // Marketplace selector (CSFloat primary / Youpin898 optional)
    document.querySelectorAll('[data-marketplace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMkt = btn.dataset.marketplace;
        if (!MARKETPLACES[nextMkt] || nextMkt === this.settings.marketplace) return;
        this.settings.marketplace = nextMkt;
        this.settings.buyFeePct = MARKETPLACES[nextMkt].defaultBuyFee;
        this.settings.sellFeePct = MARKETPLACES[nextMkt].defaultSellFee;

        const l1Item = this.findItemByName(this.settings.leg1.name);
        const l2Item = this.findItemByName(this.settings.leg2.name);
        const evalOpts = {
          marketplace: nextMkt,
          buyFeePct: this.settings.buyFeePct,
          sellFeePct: this.settings.sellFeePct,
          withdrawFeePct: this.settings.withdrawFeePct,
          steamFeeMode: this.settings.steamFeeMode,
          steamCustomFeePct: this.settings.steamCustomFeePct,
          useBuyOrderForLeg2: this.settings.useBuyOrderForLeg2,
          conservativeSteamPrice: this.settings.conservativeSteamPrice
        };
        if (l1Item) {
          const m = evaluateItemMetrics(l1Item, evalOpts);
          if (m.marketBuyUsd > 0) this.settings.leg1.marketUsd = m.marketBuyUsd;
        }
        if (l2Item) {
          const m = evaluateItemMetrics(l2Item, evalOpts);
          if (m.marketSellUsd > 0) this.settings.leg2.marketUsd = m.marketSellUsd;
        }
        if (this.settings.activeBasket) {
          for (const line of this.settings.activeBasket.leg1 || []) {
            const it = this.findItemByName(line.name);
            if (it) {
              const m = evaluateItemMetrics(it, evalOpts);
              if (m.marketBuyUsd > 0) line.marketUsd = m.marketBuyUsd;
            }
          }
          for (const line of this.settings.activeBasket.leg2 || []) {
            const it = this.findItemByName(line.name);
            if (it) {
              const m = evaluateItemMetrics(it, evalOpts);
              if (m.marketSellUsd > 0) line.marketUsd = m.marketSellUsd;
            }
          }
          this.settings.activeBasket.leg1 = rebalanceBasketLeg(
            this.settings.activeBasket.leg1,
            this.settings.activeBasket.leg2,
            1,
            this.settings.capitalUsd,
            evalOpts,
            (n) => this.findItemByName(n)
          );
          this.settings.activeBasket.leg2 = rebalanceBasketLeg(
            this.settings.activeBasket.leg1,
            this.settings.activeBasket.leg2,
            2,
            this.settings.capitalUsd,
            evalOpts,
            (n) => this.findItemByName(n)
          );
        }
        if (Array.isArray(this.settings.cashoutBasket) && this.settings.cashoutBasket.length > 0) {
          for (const line of this.settings.cashoutBasket) {
            const it = this.findItemByName(line.name);
            if (it) {
              const m = evaluateItemMetrics(it, evalOpts);
              if (m.marketSellUsd > 0) line.marketUsd = m.marketSellUsd;
            }
          }
        }

        this.saveSettings();
        this.syncHeaderControls();
        this.renderAll();
        this.toast(
          isTr()
            ? `Aktif pazar: ${MARKETPLACES[nextMkt].name} (Satış komisyonu %${this.settings.sellFeePct})`
            : `Marketplace switched to ${MARKETPLACES[nextMkt].name} (${this.settings.sellFeePct}% sell fee)`
        );
      });
    });

    // Currency selector
    document.querySelectorAll('[data-currency]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cur = btn.dataset.currency;
        if (!cur || cur === this.settings.currency) return;
        this.settings.currency = cur;
        this.saveSettings();
        this.syncHeaderControls();
        this.renderAll();
        this.toast(isTr() ? `Para birimi ${cur} olarak güncellendi.` : `Display currency updated to ${cur}.`);
      });
    });

    // Nav Tabs (supports clean anchor links with preventDefault for SPA speed)
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        this.switchTab(btn.dataset.tab);
      });
    });

    // Browser Back / Forward navigation
    window.addEventListener('popstate', () => {
      const tab = resolveTabFromPathname(window.location.pathname);
      this.switchTab(tab, { updateHistory: false });
    });

    // Fee Inputs
    document.getElementById('buyFeeInput')?.addEventListener('input', (e) => {
      this.settings.buyFeePct = Math.max(0, Math.min(50, parseFloat(e.target.value) || 0));
      this.saveSettings();
      this.renderAll();
    });

    document.getElementById('sellFeeInput')?.addEventListener('input', (e) => {
      this.settings.sellFeePct = Math.max(0, Math.min(50, parseFloat(e.target.value) || 0));
      this.saveSettings();
      this.renderAll();
    });

    document.getElementById('withdrawFeeInput')?.addEventListener('input', (e) => {
      this.settings.withdrawFeePct = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
      this.saveSettings();
      this.renderAll();
    });

    document.getElementById('steamFeeCustomInput')?.addEventListener('input', (e) => {
      this.settings.steamCustomFeePct = Math.max(0, Math.min(50, parseFloat(e.target.value) || 0));
      this.settings.steamFeeMode = 'CUSTOM';
      this.saveSettings();
      this.syncHeaderControls();
      this.renderAll();
    });

    document.getElementById('steamFeeModeBtn')?.addEventListener('click', () => {
      const order = ['EXACT_VALVE', 'DIV_115', 'CUSTOM'];
      const next = order[(order.indexOf(this.settings.steamFeeMode) + 1) % order.length];
      this.settings.steamFeeMode = next;
      this.saveSettings();
      this.syncHeaderControls();
      this.renderAll();
      const labels = isTr()
        ? {
          EXACT_VALVE: 'Gerçek Valve Cent Hesabı ($0.01 taban kesinti dahil)',
          DIV_115: 'Klasik ÷ 1.15 Oransal Formül',
          CUSTOM: 'Özel Steam Komisyon Yüzdesi'
        }
        : {
          EXACT_VALVE: 'Exact Valve Cent Solver (incl. $0.01 floor fees)',
          DIV_115: 'Classic ÷ 1.15 Flat Proportional Formula',
          CUSTOM: 'Custom Steam Fee Percentage'
        };
      this.toast(isTr() ? `Steam kesinti modu: ${labels[next]}` : `Steam fee mode: ${labels[next]}`);
    });

    // Theme toggle (Always Dark by default regardless of OS Light Mode; Light ONLY when explicitly clicked)
    document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      this.applyThemeToDocument(next);
      Vault.saveTheme(next);
      this.views.calculator?.render();
    });

    // Manual Live Sync Button
    document.getElementById('syncLiveBtn')?.addEventListener('click', async () => {
      const btn = document.getElementById('syncLiveBtn');
      btn.disabled = true;
      btn.textContent = t('hdr.refreshing');
      try {
        const res = await this.market.syncLive(this.customItems, true);
        this.items = res.items;
        this.rebuildItemIndex();
        if (res.marketUpdated) this.syncDeskPricesFromMarket();
        this.renderAll();
        if (res.marketUpdated) {
          this.toast(
            isTr()
              ? `Canlı fiyatlar yenilendi (${this.items.length.toLocaleString('tr-TR')} eşya).`
              : `Live market prices refreshed (${this.items.length.toLocaleString('en-US')} items).`
          );
        } else {
          this.toast(
            isTr() ? 'Canlı API şu an ulaşılamıyor; yerel önbellek aktif.' : 'Live API temporarily unavailable; local cache active.',
            'warn'
          );
        }
      } catch {
        this.toast(isTr() ? 'Canlı senkronizasyon başarısız oldu.' : 'Live refresh failed.', 'warn');
      } finally {
        btn.disabled = false;
        btn.textContent = t('hdr.refresh');
      }
    });

    // Global Keyboard Shortcuts (Ctrl+K, /, 1-4, Esc)
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.openCommandPalette(null);
        return;
      }
      if (e.key === 'Escape') {
        this.cmdPalette?.close();
        this.vaultModal?.close();
        this.shareSupport?.closeShare();
        this.shareSupport?.closeSupport();
        this.shareSupport?.closeFilterGuide();
        document.getElementById('completeCycleModal')?.classList.add('hidden');
        document.getElementById('editCycleModal')?.classList.add('hidden');
        return;
      }
      if (!inInput) {
        if (e.key === '/') {
          e.preventDefault();
          this.openCommandPalette(null);
        } else if (e.key === '1') {
          this.switchTab('calculator');
        } else if (e.key === '2') {
          this.switchTab('cashout');
        } else if (e.key === '3') {
          this.switchTab('scanner');
        } else if (e.key === '4') {
          this.switchTab('tracker');
        } else if (e.key === '5') {
          this.switchTab('academy');
        } else if (e.key === '6') {
          this.switchTab('about');
        }
      }
    });
  }

  syncDeskPricesFromMarket() {
    const s = this.settings;
    if (!this.items.length) return;
    const evalOpts = {
      marketplace: s.marketplace,
      buyFeePct: s.buyFeePct,
      sellFeePct: s.sellFeePct,
      withdrawFeePct: s.withdrawFeePct,
      steamFeeMode: s.steamFeeMode,
      steamCustomFeePct: s.steamCustomFeePct,
      useBuyOrderForLeg2: s.useBuyOrderForLeg2,
      conservativeSteamPrice: s.conservativeSteamPrice
    };
    let changed = false;
    const l1Item = this.findItemByName(s.leg1?.name);
    if (l1Item) {
      const m1 = evaluateItemMetrics(l1Item, evalOpts);
      if (m1.marketBuyUsd > 0 && m1.steamSellUsd > 0) {
        if (Math.abs(s.leg1.marketUsd - m1.marketBuyUsd) >= 0.01 || Math.abs(s.leg1.steamUsd - m1.steamSellUsd) >= 0.01) {
          s.leg1.marketUsd = Math.round(m1.marketBuyUsd * 100) / 100;
          s.leg1.steamUsd = Math.round(m1.steamSellUsd * 100) / 100;
          changed = true;
        }
      }
    }
    const l2Item = this.findItemByName(s.leg2?.name);
    if (l2Item) {
      const m2 = evaluateItemMetrics(l2Item, evalOpts);
      if (m2.steamUsd > 0 && m2.marketSellUsd > 0) {
        if (Math.abs(s.leg2.steamUsd - m2.steamUsd) >= 0.01 || Math.abs(s.leg2.marketUsd - m2.marketSellUsd) >= 0.01) {
          s.leg2.steamUsd = Math.round(m2.steamUsd * 100) / 100;
          s.leg2.marketUsd = Math.round(m2.marketSellUsd * 100) / 100;
          changed = true;
        }
      }
    }
    if (s.activeBasket?.leg1?.length && s.activeBasket?.leg2?.length) {
      for (const row of s.activeBasket.leg1) {
        const it = this.findItemByName(row.name);
        if (!it) continue;
        const m = evaluateItemMetrics(it, evalOpts);
        if (m.marketBuyUsd > 0 && m.steamSellUsd > 0) {
          row.marketUsd = Math.round(m.marketBuyUsd * 100) / 100;
          row.steamUsd = Math.round(m.steamSellUsd * 100) / 100;
          changed = true;
        }
      }
      for (const row of s.activeBasket.leg2) {
        const it = this.findItemByName(row.name);
        if (!it) continue;
        const m = evaluateItemMetrics(it, evalOpts);
        if (m.steamUsd > 0 && m.marketSellUsd > 0) {
          row.steamUsd = Math.round(m.steamUsd * 100) / 100;
          row.marketUsd = Math.round(m.marketSellUsd * 100) / 100;
          changed = true;
        }
      }
    }
    if (changed) this.saveSettings();
  }

  hydrateDefaultPairIfEmpty() {
    const s = this.settings;
    if (s.leg1.marketUsd > 0 && s.leg1.steamUsd > 0 && s.leg2.steamUsd > 0 && s.leg2.marketUsd > 0) {
      return;
    }

    const pairs = findOptimalPairs(
      this.items,
      {
        marketplace: s.marketplace,
        buyFeePct: s.buyFeePct,
        sellFeePct: s.sellFeePct,
        withdrawFeePct: s.withdrawFeePct,
        steamFeeMode: s.steamFeeMode,
        steamCustomFeePct: s.steamCustomFeePct,
        useBuyOrderForLeg2: s.useBuyOrderForLeg2,
        conservativeSteamPrice: s.conservativeSteamPrice
      },
      s.capitalUsd
    );

    if (pairs.length > 0) {
      const best = pairs[0];
      s.leg1 = {
        name: best.leg1.item.n,
        marketUsd: best.leg1.m.marketBuyUsd,
        maxEntryQty: best.q1,
        steamUsd: best.leg1.m.steamSellUsd
      };
      s.leg2 = {
        name: best.leg2.item.n,
        steamUsd: best.leg2.m.steamUsd,
        marketUsd: best.leg2.m.marketSellUsd
      };
    }
    this.saveSettings();
  }

  renderAll() {
    this.dirtyTabs = new Set(['calculator', 'cashout', 'scanner', 'tracker', 'academy', 'about']);
    const badge = document.getElementById('trackerNavBadge');
    if (badge) {
      badge.textContent = String(this.cycles.filter((c) => c.phase !== 'COMPLETED').length);
    }
    try {
      renderLiveTicker(this);
    } catch (err) {
      console.error('[SPREAD] View render error (ticker):', err);
    }
    const active = this.activeTab || 'calculator';
    this.dirtyTabs.delete(active);
    try {
      this.views[active]?.render();
    } catch (err) {
      console.error(`[SPREAD] View render error (${active}):`, err);
    }
  }

  async boot() {
    // Enforce Dark default unless user explicitly toggled Light Mode
    this.applyThemeToDocument(Vault.loadTheme());

    // 0. Language resolution: ?lang > localStorage > navigator (TR -> tr, others -> en)
    const initialLang = detectInitialLanguage();
    setLang(initialLang, false);

    this.cmdPalette = initCommandPalette(this);
    this.vaultModal = initVaultModal(this);
    this.shareSupport = initShareAndSupportModals(this);
    this.tour = initInteractiveTour(this);
    this.views.calculator = initCalculatorView(this);
    this.views.cashout = initCashoutView(this);
    this.views.scanner = initScannerView(this);
    this.views.tracker = initTrackerView(this);
    this.views.academy = initAcademyView();
    this.views.about = initAboutView(this);

    this.wireHeaderControls();

    // Check for incoming shared deep-link setup (/?l1=...&l2=...)
    const sharedSetup = parseSharedSetupFromUrl(window.location.search);
    if (sharedSetup) {
      this.settings = { ...this.settings, ...sharedSetup };
      this.saveSettings();
      this.activeTab = 'calculator';
      const banner = document.getElementById('sharedLoadedBanner');
      banner?.classList.remove('hidden');
      document.getElementById('dismissSharedBannerBtn')?.addEventListener('click', () => {
        banner?.classList.add('hidden');
        window.history.replaceState({ tab: 'calculator' }, '', '/');
      });
    } else {
      this.activeTab = resolveTabFromPathname(window.location.pathname);
    }

    this.syncHeaderControls();

    this.market.initialSyncPending = true;

    // 1. Instant boot from bundled ByMykel catalog + fresh snapshot (strictly isolated from UI rendering)
    let catalogLoaded = false;
    try {
      this.items = await this.market.loadInitial(this.customItems);
      this.rebuildItemIndex();
      catalogLoaded = true;
    } catch (err) {
      console.error('[SPREAD] Initial catalog load failed:', err);
      this.toast(
        isTr()
          ? 'Piyasa kataloğu yüklenemedi. Sayfayı yenileyin veya "Canlı Yenile"ye basın.'
          : 'Market catalog could not load. Please refresh the page or click "Refresh Live".',
        'warn'
      );
    }

    try {
      this.switchTab(this.activeTab, { updateHistory: true, replaceHistory: true });
      this.renderAll();
      if (catalogLoaded && sharedSetup) {
        this.toast(isTr() ? 'Paylaşılan arbitraj kurulumu yüklendi!' : 'Shared arbitrage setup loaded!');
      }
    } catch (err) {
      console.error('[SPREAD] Initial render error:', err);
    }

    // 2. Non-blocking live API upgrade (/api/market + /api/fx) with 1 automatic retry on transient network hiccup
    const runInitialLiveSync = async () => {
      let res = await this.market.syncLive(this.customItems, false);
      if (!res.marketUpdated) {
        await new Promise((r) => setTimeout(r, 2000));
        res = await this.market.syncLive(this.customItems, true);
      }
      return res;
    };
    runInitialLiveSync()
      .then((res) => {
        this.market.initialSyncPending = false;
        if (res.marketUpdated || res.fxRates) {
          this.items = res.items;
          this.rebuildItemIndex();
          this.hydrateDefaultPairIfEmpty();
          if (!sharedSetup && res.marketUpdated) this.syncDeskPricesFromMarket();
          this.renderAll();
        }
      })
      .catch(() => {
        this.market.initialSyncPending = false;
        this.renderAll();
      });

    // Refresh visible, idle sessions without interrupting edits or a manual sync.
    let refreshing = false;
    const refreshIfDue = async () => {
      const editing = () => document.activeElement?.matches?.('input, textarea, select, [contenteditable=true]');
      if (document.hidden || editing() || refreshing || this.market.initialSyncPending ||
          document.getElementById('syncLiveBtn')?.disabled ||
          Date.now() - Date.parse(this.market.updatedAt) < 120000) return;
      refreshing = true;
      try {
        const result = await this.market.syncLive(this.customItems);
        if (result.marketUpdated) {
          this.items = result.items;
          this.rebuildItemIndex();
        }
        if (!editing() && !document.hidden) this.renderAll();
      } catch (err) {
        console.warn('[SPREAD] Market refresh failed', err.message);
      } finally {
        refreshing = false;
      }
    };
    setInterval(refreshIfDue, 60000);
    document.addEventListener('visibilitychange', refreshIfDue);

    // 3. Non-destructive 1-second countdown ticker for Tracker view
    setInterval(() => {
      this.views.tracker?.tickCountdowns();
    }, 1000);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new SpreadApp();
  app.boot();
});
