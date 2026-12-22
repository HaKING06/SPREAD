/**
 * SPREAD V14.2 — Interactive Active Cycle Editor, Partial-Fill Budget Splitter & Live Phase-2 Exit Advisor
 *
 * Lets traders edit any active cycle when real-world fills differ from the original plan:
 *  - Adjust exact bought quantities & real fill prices on Step 1, or cancel unbought items
 *  - Reconcile capital to actual spent & split leftover cash directly onto the Trade Desk for a 2nd cycle
 *  - Auto-scale Step 2 exit items down to the new Steam net balance, OR defer Step 2 ("Esnek Çıkış")
 *    to decide after selling on Steam using that day's live economy recommendations
 *  - Zero innerHTML (100% safe DOM construction via el()), bilingual TR/EN, live cent-exact Valve math.
 */

import { MARKETPLACES, buildImageUrl } from '../core/config.js';
import { cleanText, clearNode, el } from '../core/security.js';
import {
  calcEffectiveBuyUsd,
  calcNetSellUsd,
  calcNetSteamUsd,
  evaluateItemMetrics
} from '../core/math-engine.js';
import {
  autoFitLeg2ToSteamWallet,
  recommendLiveExitsForSteamWallet
} from '../core/basket-optimizer.js';
import { fmtMoneyFromUsd, fmtPct, fromUsd, getCurrencyMeta, toUsd } from '../core/formatters.js';
import { isTr } from '../core/i18n.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function initCycleEditorModal(app, onUpdated) {
  const modal = document.getElementById('editCycleModal');
  const titleEl = document.getElementById('editCycleTitle');
  const subEl = document.getElementById('editCycleSubtitle');
  const bodyEl = document.getElementById('editCycleBody');
  const footEl = document.getElementById('editCycleFoot');

  let draft = null;
  let liveExitCacheKey = '';
  let liveExitCache = [];

  function close() {
    draft = null;
    modal?.classList.add('hidden');
  }

  document.getElementById('closeEditCycleModalBtn')?.addEventListener('click', close);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  function getDraftEvalOpts(d) {
    return {
      marketplace: d.marketplace,
      buyFeePct: d.buyFeePct,
      sellFeePct: d.sellFeePct,
      withdrawFeePct: d.withdrawFeePct,
      steamFeeMode: d.steamFeeMode,
      steamCustomFeePct: d.steamCustomFeePct,
      useBuyOrderForLeg2: d.useBuyOrderForLeg2,
      conservativeSteamPrice: app.settings.conservativeSteamPrice
    };
  }

  function hydrateRow(row, legNum, evalOpts) {
    const found = app.findItemByName(row.name);
    const m = found ? evaluateItemMetrics(found, evalOpts) : null;
    const marketUsd =
      Number(row.marketUsd) > 0
        ? round2(row.marketUsd)
        : round2((legNum === 1 ? m?.marketBuyUsd : m?.marketSellUsd) || found?.cf || 1);
    const steamUsd =
      Number(row.steamUsd) > 0
        ? round2(row.steamUsd)
        : round2((legNum === 1 ? (m?.steamSellUsd || m?.steamUsd) : m?.steamUsd) || found?.s || 1.2);
    return {
      name: row.name,
      qty: Math.max(1, Math.floor(Number(row.qty) || 1)),
      marketUsd,
      steamUsd,
      img: row.img || found?.img || ''
    };
  }

  function getCachedLiveExits(d, steamWalletUsd) {
    const bucket = Math.round(steamWalletUsd * 2) / 2;
    const excludeNames = d.leg1.map((x) => x.name);
    const key = `${d.marketplace}:${bucket}:${excludeNames.join('|')}:${app.items.length}`;
    if (key !== liveExitCacheKey) {
      liveExitCacheKey = key;
      liveExitCache = recommendLiveExitsForSteamWallet(
        app.items,
        steamWalletUsd,
        getDraftEvalOpts(d),
        excludeNames
      );
    }
    return liveExitCache;
  }

  function computeDraftSummary(d) {
    let spent1Usd = 0;
    let grossSteam1Usd = 0;
    let calcSteamNetUsd = 0;
    let q1 = 0;

    for (const row of d.leg1) {
      const qty = Math.max(0, Math.floor(Number(row.qty) || 0));
      const effBuy = calcEffectiveBuyUsd(Number(row.marketUsd) || 0, d.buyFeePct);
      const netS = calcNetSteamUsd(Number(row.steamUsd) || 0, d.steamFeeMode, d.steamCustomFeePct);
      q1 += qty;
      spent1Usd += qty * effBuy;
      grossSteam1Usd += qty * (Number(row.steamUsd) || 0);
      calcSteamNetUsd += qty * netS;
    }

    spent1Usd = round2(spent1Usd);
    calcSteamNetUsd = round2(calcSteamNetUsd);
    const effectiveSteamUsd = d.actualSteamUsd > 0 ? round2(d.actualSteamUsd) : calcSteamNetUsd;
    const unusedCashUsd = Math.max(0, round2(d.capitalUsd - spent1Usd));
    const overBudgetUsd = Math.max(0, round2(spent1Usd - d.capitalUsd));

    const livePlans = getCachedLiveExits(d, effectiveSteamUsd);
    const topLive = livePlans[0] || null;

    let spentSteam2Usd = 0;
    let cashReturn2Usd = 0;
    let q2 = 0;
    for (const row of d.leg2) {
      const qty = Math.max(0, Math.floor(Number(row.qty) || 0));
      const netSell = calcNetSellUsd(Number(row.marketUsd) || 0, d.sellFeePct, d.withdrawFeePct);
      q2 += qty;
      spentSteam2Usd += qty * (Number(row.steamUsd) || 0);
      cashReturn2Usd += qty * netSell;
    }
    spentSteam2Usd = round2(spentSteam2Usd);
    cashReturn2Usd = round2(cashReturn2Usd);

    const overSteamUsd = d.exitDeferred ? 0 : Math.max(0, round2(spentSteam2Usd - effectiveSteamUsd));
    const leftoverSteamUsd = d.exitDeferred
      ? round2(topLive?.leftoverSteamUsd ?? effectiveSteamUsd)
      : Math.max(0, round2(effectiveSteamUsd - spentSteam2Usd));

    const effectiveCashReturn2 = d.exitDeferred ? (topLive?.totalCashReturnUsd || 0) : cashReturn2Usd;
    const expectedEndUsd = round2(unusedCashUsd + effectiveCashReturn2);
    const expectedProfitUsd = round2(expectedEndUsd - d.capitalUsd);
    const expectedRoiPct = d.capitalUsd > 0 ? round2((expectedProfitUsd / d.capitalUsd) * 100) : 0;

    return {
      q1,
      q2,
      spent1Usd,
      grossSteam1Usd: round2(grossSteam1Usd),
      calcSteamNetUsd,
      effectiveSteamUsd,
      unusedCashUsd,
      overBudgetUsd,
      spentSteam2Usd,
      overSteamUsd,
      leftoverSteamUsd,
      cashReturn2Usd,
      effectiveCashReturn2,
      expectedEndUsd,
      expectedProfitUsd,
      expectedRoiPct,
      livePlans,
      topLive
    };
  }

  function autoFitDraftLeg2(d) {
    if (d.exitDeferred || d.leg2.length === 0) return null;
    const sum = computeDraftSummary(d);
    const fit = autoFitLeg2ToSteamWallet(
      d.leg2,
      sum.effectiveSteamUsd,
      getDraftEvalOpts(d),
      (n) => app.findItemByName(n)
    );
    d.leg2 = fit.kept;
    if (d.leg2.length === 0) {
      d.exitDeferred = true;
    }
    return fit;
  }

  function commitSave({ advancePhase2 = false, splitUnusedToDesk = false } = {}) {
    if (!draft) return;
    const tr = isTr();
    const cyc = app.cycles.find((c) => c.id === draft.cycleId);
    if (!cyc) {
      close();
      return;
    }

    const validL1 = draft.leg1.filter((x) => (Number(x.qty) || 0) > 0 && Number(x.marketUsd) > 0 && Number(x.steamUsd) > 0);
    if (validL1.length === 0) {
      app.toast(tr ? '1. adımda en az 1 geçerli eşya ve adet bulunmalıdır.' : 'Step 1 needs at least 1 valid item and quantity.', 'warn');
      return;
    }

    let splitCashUsd = 0;
    if (splitUnusedToDesk) {
      const pre = computeDraftSummary({ ...draft, leg1: validL1 });
      if (pre.spent1Usd > 0 && pre.unusedCashUsd >= 0.5) {
        splitCashUsd = pre.unusedCashUsd;
        if (!draft.plannedCapitalUsd || draft.plannedCapitalUsd < draft.capitalUsd) {
          draft.plannedCapitalUsd = round2(draft.capitalUsd);
        }
        draft.capitalUsd = round2(pre.spent1Usd);
      }
    }

    const validL2 = draft.exitDeferred
      ? []
      : draft.leg2.filter((x) => (Number(x.qty) || 0) > 0 && Number(x.steamUsd) > 0 && Number(x.marketUsd) > 0);

    if (advancePhase2 && validL2.length === 0) {
      app.toast(
        tr
          ? 'Faz 2’ye geçmek için önce aşağıdan bugünün canlı çıkış önerilerinden birini seçin veya çıkış eşyası ekleyin.'
          : 'Select one of today’s live exit plans or add a Step 2 exit item before starting Phase 2.',
        'warn'
      );
      draft.showLivePicker = true;
      renderModal();
      return;
    }

    draft.leg1 = validL1;
    draft.leg2 = validL2;
    if (!advancePhase2 && validL2.length === 0) {
      draft.exitDeferred = true;
    }

    const sum = computeDraftSummary(draft);
    if (!draft.exitDeferred && sum.overSteamUsd > 0.05) {
      app.toast(
        tr
          ? `2. adım Steam maliyeti (${sum.spentSteam2Usd.toFixed(2)}$) mevcut Steam bakiyesini (${sum.effectiveSteamUsd.toFixed(2)}$) aşıyor. Önce "2. Adımı Steam Bakiyesine Uyarla"ya basın.`
          : `Step 2 Steam cost exceeds available Steam balance. Click "Auto-Fit Step 2 to Steam" first.`,
        'warn'
      );
      return;
    }

    const b1 = validL1.map((l) => {
      const found = app.findItemByName(l.name);
      return app.enrichTrackedRow(
        {
          name: l.name,
          qty: Math.floor(Number(l.qty)),
          marketUsd: round2(l.marketUsd),
          steamUsd: round2(l.steamUsd),
          img: l.img || found?.img || ''
        },
        found
      );
    });
    const b2 = validL2.map((l) => {
      const found = app.findItemByName(l.name);
      return app.enrichTrackedRow(
        {
          name: l.name,
          qty: Math.floor(Number(l.qty)),
          steamUsd: round2(l.steamUsd),
          marketUsd: round2(l.marketUsd),
          img: l.img || found?.img || ''
        },
        found
      );
    });

    const l1Summary = b1.map((l) => `${l.qty}x ${l.name}`).join(' + ');
    const l2Summary = b2.map((l) => `${l.qty}x ${l.name}`).join(' + ');

    cyc.capitalUsd = round2(draft.capitalUsd);
    cyc.plannedCapitalUsd =
      draft.plannedCapitalUsd && draft.plannedCapitalUsd > cyc.capitalUsd + 0.01
        ? round2(draft.plannedCapitalUsd)
        : null;
    cyc.actualSteamUsd = draft.actualSteamUsd > 0 ? round2(draft.actualSteamUsd) : null;
    cyc.exitDeferred = Boolean(draft.exitDeferred);
    cyc.item1Name = b1.length === 1 ? b1[0].name : `${tr ? 'Sepet' : 'Basket'} (${b1.length}): ${l1Summary}`;
    cyc.item1Img = b1[0]?.img || '';
    cyc.qty1 = sum.q1;
    cyc.item2Name = draft.exitDeferred
      ? (tr ? 'Satış Sonrası Canlı Ekonomiyle Seçilecek' : 'Deferred — Choose Live Exit After Steam Sale')
      : b2.length === 1
        ? b2[0].name
        : `${tr ? 'Paralel Çıkış' : 'Split Exit'} (${b2.length}): ${l2Summary}`;
    cyc.item2Img = b2[0]?.img || '';
    cyc.qty2 = draft.exitDeferred ? 0 : sum.q2;
    cyc.basketLeg1 = b1;
    cyc.basketLeg2 = b2.length > 0 ? b2 : null;
    cyc.expectedEndUsd = sum.expectedEndUsd;
    cyc.expectedProfitUsd = sum.expectedProfitUsd;
    cyc.expectedRoiPct = sum.expectedRoiPct;
    cyc.note = cleanText(draft.note || '', 240);

    const nowIso = new Date().toISOString();
    cyc.deskSnapshot = {
      ...(cyc.deskSnapshot || {}),
      savedAt: cyc.deskSnapshot?.savedAt || cyc.cycleStartedAt || nowIso,
      exactPrices: true,
      exitDeferred: Boolean(draft.exitDeferred),
      actualSteamUsd: cyc.actualSteamUsd,
      marketplace: draft.marketplace,
      capitalUsd: cyc.capitalUsd,
      buyFeePct: draft.buyFeePct,
      sellFeePct: draft.sellFeePct,
      withdrawFeePct: draft.withdrawFeePct,
      steamFeeMode: draft.steamFeeMode,
      steamCustomFeePct: draft.steamCustomFeePct,
      useBuyOrderForLeg2: draft.useBuyOrderForLeg2,
      isBasket: b1.length > 1 || b2.length > 1,
      savedCurrency: cyc.deskSnapshot?.savedCurrency || app.settings.currency,
      savedFxRates: cyc.deskSnapshot?.savedFxRates || app.captureActiveFx(),
      totalSpent1Usd: sum.spent1Usd,
      totalSteamNetUsd: sum.effectiveSteamUsd,
      leftoverCashUsd: sum.unusedCashUsd,
      leftoverSteamUsd: sum.leftoverSteamUsd,
      leg1: b1,
      leg2: b2
    };

    if (advancePhase2) {
      cyc.phase = 2;
      cyc.phaseStartedAt = nowIso;
    }

    app.saveCycles();
    close();
    onUpdated?.();

    if (splitUnusedToDesk && splitCashUsd >= 0.5) {
      app.openDeskWithBudget?.(splitCashUsd);
      app.toast(
        tr
          ? `Döngü $${cyc.capitalUsd.toFixed(2)} olarak güncellendi! Artan $${splitCashUsd.toFixed(2)} bütçe ile Döngü Masası açıldı.`
          : `Cycle updated to $${cyc.capitalUsd.toFixed(2)}! Trade Desk opened with remaining $${splitCashUsd.toFixed(2)} budget.`
      );
      return;
    }

    app.toast(
      advancePhase2
        ? (tr ? 'Çıkış planı kilitlendi ve Faz 2 (7G Hold) başlatıldı.' : 'Exit plan locked and Phase 2 (7D Hold) started.')
        : (tr ? 'Aktif döngü gerçek alım adet ve fiyatlarıyla güncellendi.' : 'Active cycle updated with exact quantities and prices.')
    );
  }

  function renderQuickAddBox(legNum, tr, mkt, money) {
    const isL1 = legNum === 1;
    const queryKey = isL1 ? 'search1' : 'search2';
    const q = (draft[queryKey] || '').trim().toLowerCase();
    const existingNames = new Set([...draft.leg1, ...draft.leg2].map((x) => x.name.toLowerCase()));

    const searchInp = el('input', {
      type: 'text',
      className: 'input',
      style: { fontSize: '12px', padding: '6px 10px' },
      value: draft[queryKey] || '',
      placeholder: isL1
        ? (tr ? '+ 1. adıma ek alınan eşya ara (örn. Fever Case, AK-47...)' : '+ Search extra bought item to add to Step 1...')
        : (tr ? '+ 2. adıma çıkış eşyası ara (örn. UMP-45, AWP, Glock...)' : '+ Search exit item to add to Step 2...'),
      onInput: (e) => {
        draft[queryKey] = e.target.value;
        const host = document.getElementById(`cycleEditSearchRes_${legNum}`);
        if (host) renderSearchResults(host, legNum, tr, mkt, money);
      }
    });

    const resultsHost = el('div', { id: `cycleEditSearchRes_${legNum}`, className: 'cycle-edit-search-results' });
    if (q.length >= 2) renderSearchResults(resultsHost, legNum, tr, mkt, money, existingNames);

    return el('div', { className: 'cycle-edit-add-wrap' }, searchInp, resultsHost);
  }

  function renderSearchResults(host, legNum, tr, mkt, money) {
    clearNode(host);
    const isL1 = legNum === 1;
    const q = (draft[isL1 ? 'search1' : 'search2'] || '').trim().toLowerCase();
    if (q.length < 2) return;

    const existing = new Set((isL1 ? draft.leg1 : draft.leg2).map((x) => x.name.toLowerCase()));
    const tokens = q.split(/\s+/).filter(Boolean);
    const evalOpts = getDraftEvalOpts(draft);
    const matches = [];

    for (const it of app.items) {
      if (!it?.n) continue;
      const lower = it.n.toLowerCase();
      if (existing.has(lower)) continue;
      if (!tokens.every((tk) => lower.includes(tk))) continue;
      const m = evaluateItemMetrics(it, evalOpts);
      if (!m.hasValidMarket) continue;
      matches.push({ it, m });
      if (matches.length >= 6) break;
    }

    if (matches.length === 0) {
      host.appendChild(el('div', { className: 'txt-muted', style: { fontSize: '11.5px', padding: '4px 6px' } }, tr ? 'Eşleşen ürün bulunamadı.' : 'No matching items found.'));
      return;
    }

    for (const { it, m } of matches) {
      const unitBuy = round2(isL1 ? m.marketBuyUsd : m.steamUsd);
      const unitSell = round2(isL1 ? (m.steamSellUsd || m.steamUsd) : m.marketSellUsd);
      host.appendChild(
        el(
          'div',
          { className: 'cycle-edit-search-row' },
          el(
            'div',
            { className: 'v14-clean-thumb', style: { '--rarity-color': it.rc || '#9ba3b4' } },
            el('img', { src: buildImageUrl(it.img), alt: it.n })
          ),
          el(
            'div',
            { className: 'desk-replace-info' },
            el('div', { className: 'desk-replace-name', title: it.n }, it.n),
            el(
              'div',
              { className: 'desk-replace-meta num' },
              isL1
                ? `${money(unitBuy)} → Steam ${money(unitSell)}`
                : `Steam ${money(unitBuy)} → ${mkt.shortName} ${money(unitSell)}`
            )
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-mint',
              onClick: () => {
                const newRow = isL1
                  ? { name: it.n, qty: 1, marketUsd: unitBuy, steamUsd: unitSell, img: it.img || '' }
                  : { name: it.n, qty: 1, steamUsd: unitBuy, marketUsd: unitSell, img: it.img || '' };
                if (isL1) {
                  draft.leg1.push(newRow);
                  draft.search1 = '';
                  if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) autoFitDraftLeg2(draft);
                } else {
                  draft.exitDeferred = false;
                  draft.leg2.push(newRow);
                  draft.search2 = '';
                }
                renderModal();
              }
            },
            tr ? '+ Ekle' : '+ Add'
          )
        )
      );
    }
  }

  function renderLivePlansSection(sum, tr, mkt, money) {
    const wrap = el('div', { className: 'cycle-edit-live-box' });
    wrap.appendChild(
      el(
        'div',
        { className: 'cycle-edit-live-head' },
        el(
          'span',
          { className: 'txt-mint', style: { fontWeight: '700', fontSize: '12px' } },
          tr
            ? `📡 Bugünün Canlı Ekonomisi — ${money(sum.effectiveSteamUsd)} Steam Bakiyesi İçin En Mantıklı Çıkışlar`
            : `📡 Today’s Live Economy — Best Exits for ${money(sum.effectiveSteamUsd)} Steam Balance`
        )
      )
    );

    if (!sum.livePlans.length) {
      wrap.appendChild(
        el(
          'div',
          { className: 'txt-muted', style: { fontSize: '12px' } },
          tr
            ? 'Bu Steam bakiyesi için canlı likit çıkış önerisi bulunamadı. Bakiyeyi kontrol edin veya manuel çıkış eşyası ekleyin.'
            : 'No liquid live exit plans matched this Steam balance. Check the balance or add a manual exit item.'
        )
      );
      return wrap;
    }

    const cards = el('div', { className: 'cycle-edit-live-grid' });
    for (const pl of sum.livePlans) {
      const estEnd = round2(sum.unusedCashUsd + pl.totalCashReturnUsd);
      const estProfit = round2(estEnd - draft.capitalUsd);
      const estRoi = draft.capitalUsd > 0 ? round2((estProfit / draft.capitalUsd) * 100) : 0;

      cards.appendChild(
        el(
          'div',
          { className: 'cycle-edit-live-card' },
          el(
            'div',
            { className: 'cycle-edit-live-card-top' },
            el('span', { className: 'pill pill-mint', style: { fontSize: '10px' } }, pl.tag),
            el(
              'span',
              { className: `num ${estProfit >= 0 ? 'txt-mint' : 'txt-crimson'}`, style: { fontWeight: '700', fontSize: '13px' } },
              `${money(pl.totalCashReturnUsd)} (${money(estProfit, true)} / ${fmtPct(estRoi, true)})`
            )
          ),
          el('div', { className: 'txt-muted', style: { fontSize: '11px' } }, `${pl.title} · ${tr ? `Kayıp %${pl.avgLossPct.toFixed(1)} · Steam artan ${money(pl.leftoverSteamUsd)}` : `Loss ${pl.avgLossPct.toFixed(1)}% · Steam left ${money(pl.leftoverSteamUsd)}`}`),
          el(
            'div',
            { className: 'cycle-edit-live-items' },
            pl.lines.map((l) =>
              el(
                'div',
                { className: 'cycle-edit-live-line num' },
                el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' } }, `${l.qty}× ${l.name}`),
                el('span', { className: 'txt-sec' }, `Steam ${money(l.steamUsd)} → ${mkt.shortName} ${money(l.marketUsd)}`)
              )
            )
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-primary',
              style: { width: '100%' },
              onClick: () => {
                draft.leg2 = pl.lines.map((l) => ({
                  name: l.name,
                  qty: l.qty,
                  steamUsd: l.steamUsd,
                  marketUsd: l.marketUsd,
                  img: l.img
                }));
                draft.exitDeferred = false;
                draft.showLivePicker = false;
                renderModal();
                app.toast(tr ? `"${pl.tag}" canlı çıkış planı 2. adıma aktarıldı.` : `Applied "${pl.tag}" live exit plan to Step 2.`);
              }
            },
            tr ? '✓ Bu Canlı Çıkışı 2. Adıma Uygula' : '✓ Apply This Live Exit to Step 2'
          )
        )
      );
    }
    wrap.appendChild(cards);
    return wrap;
  }

  function renderModal() {
    if (!draft || !bodyEl || !footEl) return;
    const tr = isTr();
    const cur = app.settings.currency;
    const fx = app.market.fxRates;
    const sym = getCurrencyMeta(cur).symbol;
    const mkt = MARKETPLACES[draft.marketplace] || MARKETPLACES.CSFLOAT;
    const money = (usd, withSign = false) => fmtMoneyFromUsd(usd, cur, fx, { withSign });
    const sum = computeDraftSummary(draft);

    if (titleEl) {
      titleEl.textContent = draft.advanceToPhase2
        ? (tr ? '⚡ Faz 2’ye Geçiş — Gerçek Steam Bakiyesi & Canlı Çıkış Seçimi' : '⚡ Advance to Phase 2 — Real Steam Balance & Live Exit')
        : (tr ? '✏️ Aktif Döngüyü Düzenle & Gerçek Alımları İşle' : '✏️ Edit Active Cycle & Reconcile Partial Fills');
    }
    if (subEl) {
      subEl.textContent = tr
        ? 'Eksik aldığın ürünleri düşür veya iptal et; bütçe, Steam bakiyesi ve 2. adım otomatik hesaplansın.'
        : 'Reduce or cancel unbought items; budget, Steam net wallet, and Step 2 exits recalculate automatically.';
    }

    clearNode(bodyEl);
    clearNode(footEl);

    // 1. Live Financial Reconciliation Strip (4 KPI tiles)
    const capInput = el('input', {
      type: 'number',
      step: '0.01',
      min: '0.01',
      className: 'input num',
      style: { padding: '5px 8px', fontSize: '13.5px', fontWeight: '700' },
      value: fromUsd(draft.capitalUsd, cur, fx).toFixed(2),
      onChange: (e) => {
        const val = Math.max(0.01, toUsd(parseFloat(e.target.value) || 0, cur, fx));
        if (!draft.plannedCapitalUsd && val < draft.capitalUsd) draft.plannedCapitalUsd = round2(draft.capitalUsd);
        draft.capitalUsd = round2(val);
        renderModal();
      }
    });

    const actualSteamInp = el('input', {
      type: 'number',
      step: '0.01',
      min: '0',
      className: 'input num',
      style: { padding: '5px 8px', fontSize: '12.5px' },
      placeholder: `${fromUsd(sum.calcSteamNetUsd, cur, fx).toFixed(2)} (${tr ? 'oto' : 'auto'})`,
      value: draft.actualSteamUsd > 0 ? fromUsd(draft.actualSteamUsd, cur, fx).toFixed(2) : '',
      onChange: (e) => {
        const rawVal = parseFloat(e.target.value);
        draft.actualSteamUsd = Number.isFinite(rawVal) && rawVal > 0 ? round2(toUsd(rawVal, cur, fx)) : null;
        if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) autoFitDraftLeg2(draft);
        renderModal();
      }
    });

    bodyEl.appendChild(
      el(
        'div',
        { className: 'cycle-edit-kpi-grid' },
        el(
          'div',
          { className: 'cycle-edit-kpi' },
          el('span', { className: 'cycle-edit-kpi-lbl' }, `${tr ? 'Döngü Bütçesi' : 'Cycle Capital'} (${sym})`),
          capInput
        ),
        el(
          'div',
          { className: 'cycle-edit-kpi num' },
          el('span', { className: 'cycle-edit-kpi-lbl' }, tr ? 'Gerçek 1. Adım Alımı' : 'Actual Step 1 Spent'),
          el('strong', { className: sum.overBudgetUsd > 0 ? 'txt-crimson' : 'txt-mint' }, money(sum.spent1Usd)),
          el(
            'small',
            { className: sum.unusedCashUsd > 0.01 ? 'txt-gold' : 'txt-muted' },
            sum.overBudgetUsd > 0
              ? (tr ? `Bütçeyi ${money(sum.overBudgetUsd)} aşıyor` : `Over budget by ${money(sum.overBudgetUsd)}`)
              : (tr ? `Artan nakit: ${money(sum.unusedCashUsd)}` : `Unused cash: ${money(sum.unusedCashUsd)}`)
          )
        ),
        el(
          'div',
          { className: 'cycle-edit-kpi num' },
          el('span', { className: 'cycle-edit-kpi-lbl' }, `${tr ? 'Steam Net Bakiyesi' : 'Steam Net Wallet'} (${sym})`),
          actualSteamInp,
          el('small', { className: 'txt-ice' }, tr ? `Hesaplanan: ${money(sum.calcSteamNetUsd)}` : `Calculated: ${money(sum.calcSteamNetUsd)}`)
        ),
        el(
          'div',
          { className: 'cycle-edit-kpi num' },
          el('span', { className: 'cycle-edit-kpi-lbl' }, draft.exitDeferred ? (tr ? 'Canlı Ekonomi Tahmini' : 'Live Economy Est.') : (tr ? 'Tahmini Net Kâr' : 'Est. Net Profit')),
          el('strong', { className: sum.expectedProfitUsd >= 0 ? 'txt-mint' : 'txt-crimson' }, `${money(sum.expectedProfitUsd, true)} (${fmtPct(sum.expectedRoiPct, true)})`),
          el('small', { className: 'txt-sec' }, `${tr ? 'Dönüş' : 'Return'}: ${money(sum.expectedEndUsd)}`)
        )
      )
    );

    // 2. Smart Partial-Fill & Budget Split Banner (when user spent less or more than original capital!)
    if (sum.unusedCashUsd >= 0.5 && sum.spent1Usd > 0) {
      bodyEl.appendChild(
        el(
          'div',
          { className: 'split-cash-banner' },
          el(
            'div',
            { className: 'split-cash-text' },
            el('strong', { className: 'txt-gold' }, tr ? `💡 ${money(sum.unusedCashUsd)} Kullanılmayan Bütçe Tespit Edildi!` : `💡 ${money(sum.unusedCashUsd)} Unused Capital Detected!`),
            el(
              'span',
              { className: 'txt-sec', style: { fontSize: '12px' } },
              tr
                ? `Planlanan ${money(draft.capitalUsd)} bütçeden ${money(sum.spent1Usd)} harcandı. Bu döngüyü ${money(sum.spent1Usd)} yapıp artan ${money(sum.unusedCashUsd)} ile ayrı yeni bir döngü kurabilirsin.`
                : `Spent ${money(sum.spent1Usd)} of ${money(draft.capitalUsd)}. Match this cycle to ${money(sum.spent1Usd)} and split the leftover ${money(sum.unusedCashUsd)} to a new Trade Desk plan.`
            )
          ),
          el(
            'div',
            { className: 'split-cash-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                onClick: () => {
                  if (!draft.plannedCapitalUsd || draft.plannedCapitalUsd < draft.capitalUsd) {
                    draft.plannedCapitalUsd = round2(draft.capitalUsd);
                  }
                  draft.capitalUsd = round2(sum.spent1Usd);
                  renderModal();
                }
              },
              tr ? `✂ Bütçeyi ${money(sum.spent1Usd)} Yap` : `✂ Set Budget to ${money(sum.spent1Usd)}`
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm btn-primary',
                onClick: () => commitSave({ splitUnusedToDesk: true })
              },
              tr ? `🚀 Kaydet & Artan ${money(sum.unusedCashUsd)} ile Masaya Geç` : `🚀 Save & Open Desk with ${money(sum.unusedCashUsd)}`
            )
          )
        )
      );
    } else if (sum.overBudgetUsd >= 0.5) {
      bodyEl.appendChild(
        el(
          'div',
          { className: 'split-cash-banner is-warn' },
          el('span', { className: 'txt-amber', style: { fontSize: '12px', fontWeight: '600' } }, tr ? `Gerçek 1. adım harcaması (${money(sum.spent1Usd)}) döngü bütçesini aşıyor.` : `Actual Step 1 spend (${money(sum.spent1Usd)}) exceeds cycle capital.`),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-primary',
              onClick: () => {
                draft.capitalUsd = round2(sum.spent1Usd);
                renderModal();
              }
            },
            tr ? `↑ Bütçeyi ${money(sum.spent1Usd)} Yap` : `↑ Match Budget (${money(sum.spent1Usd)})`
          )
        )
      );
    }

    // 3. STEP 1 — Actual Bought Items Editor
    const step1Section = el('section', { className: 'cycle-edit-section' });
    step1Section.appendChild(
      el(
        'div',
        { className: 'cycle-edit-sec-head' },
        el('h4', { className: 'txt-mint' }, `${tr ? '1. Adım: Gerçekte Alınan Eşyalar' : 'Step 1: Actual Bought Items'} (${sum.q1} ${tr ? 'adet' : 'units'})`),
        el(
          'label',
          { className: 'v14-check-pill', style: { height: '26px', fontSize: '11px' } },
          el('input', {
            type: 'checkbox',
            checked: draft.autoSyncLeg2,
            onChange: (e) => {
              draft.autoSyncLeg2 = e.target.checked;
              if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) {
                autoFitDraftLeg2(draft);
                renderModal();
              }
            }
          }),
          el('span', null, tr ? 'Değişince 2. adımı oto-uyarla' : 'Auto-fit Step 2 on change')
        )
      )
    );

    const l1List = el('div', { className: 'cycle-edit-rows' });
    draft.leg1.forEach((row, idx) => {
      const lineCost = round2(row.qty * calcEffectiveBuyUsd(row.marketUsd, draft.buyFeePct));
      const lineSteam = round2(row.qty * calcNetSteamUsd(row.steamUsd, draft.steamFeeMode, draft.steamCustomFeePct));
      l1List.appendChild(
        el(
          'div',
          { className: 'cycle-edit-item-row' },
          el(
            'div',
            { className: 'cycle-edit-item-top' },
            el(
              'div',
              { className: 'cycle-edit-item-id' },
              row.img ? el('img', { src: buildImageUrl(row.img), alt: row.name, className: 'tracker-chip-img' }) : null,
              el('span', { className: 'cycle-edit-item-name', title: row.name }, row.name)
            ),
            el(
              'div',
              { className: 'cycle-edit-item-right num' },
              el('span', { className: 'txt-sec', style: { fontSize: '11.5px' } }, `${money(lineCost)} → ${money(lineSteam)} Steam`),
              draft.leg1.length > 1
                ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-sm btn-danger',
                    style: { height: '24px', padding: '0 7px', fontSize: '11px' },
                    title: tr ? 'Bu eşyayı alınmayanlar olarak iptal et / çıkar' : 'Cancel / remove unbought item',
                    onClick: () => {
                      draft.leg1.splice(idx, 1);
                      if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) autoFitDraftLeg2(draft);
                      renderModal();
                    }
                  },
                  tr ? '✕ İptal' : '✕ Remove'
                )
                : null
            )
          ),
          el(
            'div',
            { className: 'cycle-edit-inputs-3' },
            el(
              'label',
              { className: 'desk-basket-field' },
              el('span', null, tr ? 'Alınan Adet' : 'Bought Qty'),
              el('input', {
                type: 'number',
                min: '0',
                max: '10000',
                step: '1',
                className: 'input num',
                value: String(row.qty),
                onChange: (e) => {
                  const v = Math.max(0, Math.floor(parseFloat(e.target.value) || 0));
                  if (v === 0 && draft.leg1.length > 1) {
                    draft.leg1.splice(idx, 1);
                  } else {
                    row.qty = Math.max(1, v);
                  }
                  if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) autoFitDraftLeg2(draft);
                  renderModal();
                }
              })
            ),
            el(
              'label',
              { className: 'desk-basket-field' },
              el('span', null, `${mkt.shortName} ${tr ? 'Alış' : 'Buy'} (${sym})`),
              el('input', {
                type: 'number',
                min: '0.01',
                step: '0.01',
                className: 'input num',
                value: fromUsd(row.marketUsd, cur, fx).toFixed(2),
                onChange: (e) => {
                  row.marketUsd = Math.max(0.01, round2(toUsd(parseFloat(e.target.value) || 0, cur, fx)));
                  renderModal();
                }
              })
            ),
            el(
              'label',
              { className: 'desk-basket-field' },
              el('span', null, `${tr ? 'Steam Satış' : 'Steam Sell'} (${sym})`),
              el('input', {
                type: 'number',
                min: '0.03',
                step: '0.01',
                className: 'input num',
                value: fromUsd(row.steamUsd, cur, fx).toFixed(2),
                onChange: (e) => {
                  row.steamUsd = Math.max(0.03, round2(toUsd(parseFloat(e.target.value) || 0, cur, fx)));
                  if (draft.autoSyncLeg2 && !draft.exitDeferred && draft.leg2.length > 0) autoFitDraftLeg2(draft);
                  renderModal();
                }
              })
            )
          )
        )
      );
    });
    step1Section.appendChild(l1List);
    step1Section.appendChild(renderQuickAddBox(1, tr, mkt, money));
    bodyEl.appendChild(step1Section);

    // 4. STEP 2 — Planned Exit OR Deferred Live-Economy Mode!
    const step2Section = el('section', { className: 'cycle-edit-section is-gold' });
    step2Section.appendChild(
      el(
        'div',
        { className: 'cycle-edit-sec-head' },
        el('h4', { className: 'txt-gold' }, `${tr ? '2. Adım: Nakit Çıkış Planı' : 'Step 2: Cashout Exit Plan'}`),
        el(
          'div',
          { className: 'seg-group' },
          el(
            'button',
            {
              type: 'button',
              className: `seg-btn ${!draft.exitDeferred ? 'is-active' : ''}`,
              onClick: () => {
                draft.exitDeferred = false;
                if (draft.leg2.length === 0) draft.showLivePicker = true;
                renderModal();
              }
            },
            tr ? '📋 Sabit Çıkış' : '📋 Fixed Exit'
          ),
          el(
            'button',
            {
              type: 'button',
              className: `seg-btn ${draft.exitDeferred ? 'is-active' : ''}`,
              onClick: () => {
                draft.exitDeferred = true;
                renderModal();
              }
            },
            tr ? '🕒 Satış Sonrası Seç (Esnek)' : '🕒 Decide After Sale (Flexible)'
          )
        )
      )
    );

    if (draft.exitDeferred) {
      step2Section.appendChild(
        el(
          'div',
          { className: 'cycle-edit-deferred-note' },
          el(
            'strong',
            { className: 'txt-ice' },
            tr ? '🕒 Esnek Çıkış Aktif — 2. Adım Eşyaları İptal Edildi / Sonraya Bırakıldı' : '🕒 Flexible Exit Active — Step 2 Deferred Until Steam Sale'
          ),
          el(
            'p',
            { className: 'txt-sec', style: { fontSize: '12px', margin: '4px 0 0' } },
            tr
              ? 'Steam’de 1. adım ürünlerini sattığında o günkü canlı ekonomiyle en kârlı çıkışı seçebilirsin. Aşağıdaki canlı öneriler bilgi amaçlıdır; dilersen hemen birini de kilitleyebilirsin:'
              : 'Once Step 1 sells on Steam, pick the best exit using that day’s live economy. Today’s live recommendations below are for live guidance — or lock one right now:'
          )
        )
      );
      step2Section.appendChild(renderLivePlansSection(sum, tr, mkt, money));
    } else {
      // Toolbar for Fixed Exit Mode: Auto-Fit to Steam + Live Recommendations toggle
      step2Section.appendChild(
        el(
          'div',
          { className: 'cycle-edit-l2-tools' },
          el(
            'span',
            { className: `num ${sum.overSteamUsd > 0 ? 'txt-crimson' : 'txt-sec'}`, style: { fontSize: '11.5px' } },
            sum.overSteamUsd > 0
              ? (tr ? `⚠ 2. adım Steam bakiyesini ${money(sum.overSteamUsd)} aşıyor!` : `⚠ Step 2 exceeds Steam balance by ${money(sum.overSteamUsd)}!`)
              : (tr ? `Kullanılan Steam: ${money(sum.spentSteam2Usd)} / ${money(sum.effectiveSteamUsd)} (Kalan: ${money(sum.leftoverSteamUsd)})` : `Steam used: ${money(sum.spentSteam2Usd)} / ${money(sum.effectiveSteamUsd)} (Left: ${money(sum.leftoverSteamUsd)})`)
          ),
          el(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
            draft.leg2.length > 0
              ? el(
                'button',
                {
                  type: 'button',
                  className: `btn btn-sm ${sum.overSteamUsd > 0 ? 'btn-primary' : ''}`,
                  onClick: () => {
                    const fit = autoFitDraftLeg2(draft);
                    renderModal();
                    if (fit) {
                      const droppedTxt = fit.dropped.length > 0
                        ? (tr ? ` (${fit.dropped.length} sığmayan eşya çıkarıldı)` : ` (${fit.dropped.length} unaffordable dropped)`)
                        : '';
                      app.toast(tr ? `2. adım ${money(sum.effectiveSteamUsd)} Steam bakiyesine uyarlandı${droppedTxt}.` : `Step 2 fitted to ${money(sum.effectiveSteamUsd)} Steam balance${droppedTxt}.`);
                    }
                  }
                },
                tr ? '⚖ Steam Bakiyesine Uyarla' : '⚖ Fit to Steam Balance'
              )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm btn-mint',
                onClick: () => {
                  draft.showLivePicker = !draft.showLivePicker;
                  renderModal();
                }
              },
              draft.showLivePicker
                ? (tr ? '✕ Canlı Önerileri Gizle' : '✕ Hide Live Suggestions')
                : (tr ? '⚡ Bugünün Ekonomisiyle Öner' : '⚡ Suggest Today’s Best Exits')
            )
          )
        )
      );

      if (draft.showLivePicker || draft.leg2.length === 0) {
        step2Section.appendChild(renderLivePlansSection(sum, tr, mkt, money));
      }

      if (draft.leg2.length > 0) {
        const l2List = el('div', { className: 'cycle-edit-rows' });
        draft.leg2.forEach((row, idx) => {
          const lineSteamCost = round2(row.qty * row.steamUsd);
          const lineCash = round2(row.qty * calcNetSellUsd(row.marketUsd, draft.sellFeePct, draft.withdrawFeePct));
          l2List.appendChild(
            el(
              'div',
              { className: 'cycle-edit-item-row' },
              el(
                'div',
                { className: 'cycle-edit-item-top' },
                el(
                  'div',
                  { className: 'cycle-edit-item-id' },
                  row.img ? el('img', { src: buildImageUrl(row.img), alt: row.name, className: 'tracker-chip-img' }) : null,
                  el('span', { className: 'cycle-edit-item-name', title: row.name }, row.name)
                ),
                el(
                  'div',
                  { className: 'cycle-edit-item-right num' },
                  el('span', { className: 'txt-sec', style: { fontSize: '11.5px' } }, `${money(lineSteamCost)} Steam → ${money(lineCash)}`),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-sm btn-danger',
                      style: { height: '24px', padding: '0 7px', fontSize: '11px' },
                      onClick: () => {
                        draft.leg2.splice(idx, 1);
                        if (draft.leg2.length === 0) {
                          draft.exitDeferred = true;
                        } else if (draft.autoSyncLeg2) {
                          autoFitDraftLeg2(draft);
                        }
                        renderModal();
                      }
                    },
                    tr ? '✕ İptal' : '✕ Remove'
                  )
                )
              ),
              el(
                'div',
                { className: 'cycle-edit-inputs-3' },
                el(
                  'label',
                  { className: 'desk-basket-field' },
                  el('span', null, tr ? 'Adet' : 'Qty'),
                  el('input', {
                    type: 'number',
                    min: '0',
                    max: '10000',
                    step: '1',
                    className: 'input num',
                    value: String(row.qty),
                    onChange: (e) => {
                      const v = Math.max(0, Math.floor(parseFloat(e.target.value) || 0));
                      if (v === 0) {
                        draft.leg2.splice(idx, 1);
                        if (draft.leg2.length === 0) draft.exitDeferred = true;
                      } else {
                        row.qty = v;
                      }
                      renderModal();
                    }
                  })
                ),
                el(
                  'label',
                  { className: 'desk-basket-field' },
                  el('span', null, `${tr ? 'Steam Alış' : 'Steam Buy'} (${sym})`),
                  el('input', {
                    type: 'number',
                    min: '0.03',
                    step: '0.01',
                    className: 'input num',
                    value: fromUsd(row.steamUsd, cur, fx).toFixed(2),
                    onChange: (e) => {
                      row.steamUsd = Math.max(0.03, round2(toUsd(parseFloat(e.target.value) || 0, cur, fx)));
                      renderModal();
                    }
                  })
                ),
                el(
                  'label',
                  { className: 'desk-basket-field' },
                  el('span', null, `${mkt.shortName} ${tr ? 'Satış' : 'Sell'} (${sym})`),
                  el('input', {
                    type: 'number',
                    min: '0.01',
                    step: '0.01',
                    className: 'input num',
                    value: fromUsd(row.marketUsd, cur, fx).toFixed(2),
                    onChange: (e) => {
                      row.marketUsd = Math.max(0.01, round2(toUsd(parseFloat(e.target.value) || 0, cur, fx)));
                      renderModal();
                    }
                  })
                )
              )
            )
          );
        });
        step2Section.appendChild(l2List);
      }
      step2Section.appendChild(renderQuickAddBox(2, tr, mkt, money));
    }

    bodyEl.appendChild(step2Section);

    // 5. Cycle Note
    bodyEl.appendChild(
      el(
        'div',
        { className: 'cycle-edit-note-row' },
        el('label', { className: 'field-label' }, tr ? 'Döngü Notu (Opsiyonel)' : 'Cycle Note (Optional)'),
        el('input', {
          type: 'text',
          maxLength: 240,
          className: 'input',
          value: draft.note || '',
          placeholder: tr ? 'Örn: $35 bütçenin $13’ü buraya, kalan $22 ayrı hesaba bölündü' : 'e.g. Split $35 budget into $13 here + $22 separate cycle',
          onInput: (e) => {
            draft.note = e.target.value;
          }
        })
      )
    );

    // Footer buttons
    footEl.appendChild(
      el('button', { type: 'button', className: 'btn btn-sm', onClick: close }, tr ? 'İptal' : 'Cancel')
    );

    if (draft.phase === 1 && !draft.advanceToPhase2) {
      footEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm btn-ice',
            onClick: () => commitSave({ advancePhase2: true })
          },
          tr ? '✓ Kaydet & Faz 2’ye Geç →' : '✓ Save & Start Phase 2 →'
        )
      );
    }

    footEl.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: `btn btn-sm ${draft.advanceToPhase2 ? 'btn-mint' : 'btn-primary'}`,
          onClick: () => commitSave({ advancePhase2: draft.advanceToPhase2 })
        },
        draft.advanceToPhase2
          ? (tr ? '✓ Çıkışı Kilitle & Faz 2’yi Başlat →' : '✓ Lock Exit & Start Phase 2 →')
          : (tr ? '💾 Değişiklikleri Kaydet' : '💾 Save Changes')
      )
    );
  }

  function open(cycle, { advanceToPhase2 = false } = {}) {
    if (!cycle || !modal) return;
    const snap = cycle.deskSnapshot;
    const mkt = snap?.marketplace || cycle.marketplace || 'CSFLOAT';
    const evalOpts = {
      marketplace: mkt,
      buyFeePct: snap?.buyFeePct ?? 0,
      sellFeePct: snap?.sellFeePct ?? (mkt === 'YOUPIN' ? 1 : 2),
      withdrawFeePct: snap?.withdrawFeePct ?? 0,
      steamFeeMode: snap?.steamFeeMode || 'EXACT_VALVE',
      steamCustomFeePct: snap?.steamCustomFeePct ?? 13.04,
      useBuyOrderForLeg2: Boolean(snap?.useBuyOrderForLeg2),
      conservativeSteamPrice: app.settings.conservativeSteamPrice
    };

    const rawL1 = snap?.leg1?.length
      ? snap.leg1
      : cycle.basketLeg1?.length
        ? cycle.basketLeg1
        : [{ name: cycle.item1Name, qty: cycle.qty1 || 1, img: cycle.item1Img || '' }];

    const rawL2 = cycle.exitDeferred
      ? []
      : snap?.leg2?.length
        ? snap.leg2
        : cycle.basketLeg2?.length
          ? cycle.basketLeg2
          : cycle.qty2 > 0
            ? [{ name: cycle.item2Name, qty: cycle.qty2, img: cycle.item2Img || '' }]
            : [];

    draft = {
      cycleId: cycle.id,
      phase: cycle.phase || 1,
      advanceToPhase2: Boolean(advanceToPhase2),
      marketplace: mkt,
      capitalUsd: round2(cycle.capitalUsd || 100),
      plannedCapitalUsd: cycle.plannedCapitalUsd ? round2(cycle.plannedCapitalUsd) : null,
      actualSteamUsd: cycle.actualSteamUsd ? round2(cycle.actualSteamUsd) : null,
      buyFeePct: evalOpts.buyFeePct,
      sellFeePct: evalOpts.sellFeePct,
      withdrawFeePct: evalOpts.withdrawFeePct,
      steamFeeMode: evalOpts.steamFeeMode,
      steamCustomFeePct: evalOpts.steamCustomFeePct,
      useBuyOrderForLeg2: evalOpts.useBuyOrderForLeg2,
      leg1: rawL1.map((r) => hydrateRow(r, 1, evalOpts)),
      leg2: rawL2.map((r) => hydrateRow(r, 2, evalOpts)),
      exitDeferred: Boolean(!advanceToPhase2 && (cycle.exitDeferred || rawL2.length === 0)),
      autoSyncLeg2: true,
      showLivePicker: Boolean(advanceToPhase2 || cycle.exitDeferred || rawL2.length === 0),
      note: cycle.note || '',
      search1: '',
      search2: ''
    };

    liveExitCacheKey = '';
    modal.classList.remove('hidden');
    renderModal();
  }

  return { open, close };
}
