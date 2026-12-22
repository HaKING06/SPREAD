/**
 * SPREAD (spread.haking.tr) — 2-Phase 14-Day Cycle Tracker & Actual P&L Ledger
 *
 * Improvements over legacy code:
 *  - Zero innerHTML XSS (100% safe DOM construction via el())
 *  - Multi-currency normalized KPI totals (stored in USD, converted live to active currency)
 *  - Non-destructive 1-second timer ticking (patches only countdown text & progress widths)
 *  - Actual vs Expected profit capture modal upon completing Phase 2
 */

import { MARKETPLACES, SEVEN_DAYS_MS, buildImageUrl } from '../core/config.js';
import { cleanText, clearNode, el } from '../core/security.js';
import { calcNetSteamUsd } from '../core/math-engine.js';
import { recommendLiveExitsForSteamWallet } from '../core/basket-optimizer.js';
import { fmtCountdown, fmtMoneyFromUsd, fmtPct, fmtShortDate, fromUsd, toUsd } from '../core/formatters.js';
import { isTr, t } from '../core/i18n.js';
import { initCycleEditorModal } from './cycle-editor-modal.js';

export function initTrackerView(app) {
  let statusFilter = 'ALL'; // 'ALL' | 'ACTIVE' | 'DONE'
  let completingCycleId = null;

  const listEl = document.getElementById('cyclesContainer');
  const completeModal = document.getElementById('completeCycleModal');
  const actualEndInput = document.getElementById('actualEndAmountInput');
  const actualNoteInput = document.getElementById('actualCycleNoteInput');
  const completeSummaryEl = document.getElementById('completeCycleSummary');
  const cycleEditor = initCycleEditorModal(app, () => render());

  function openCompleteModal(cycle) {
    completingCycleId = cycle.id;
    const cur = app.settings.currency;
    const fx = app.market.fxRates;
    actualEndInput.value = '';
    actualEndInput.required = true;
    actualEndInput.placeholder = isTr() ? 'Gerçek nakit tutarı' : 'Actual cash amount';
    actualNoteInput.value = cycle.note || '';
    const tr = isTr();
    completeSummaryEl.textContent = tr
      ? `${cycle.item1Name} → ${cycle.item2Name} | Beklenen dönüş: ${fmtMoneyFromUsd(cycle.expectedEndUsd, cur, fx)}`
      : `${cycle.item1Name} → ${cycle.item2Name} | Expected return: ${fmtMoneyFromUsd(cycle.expectedEndUsd, cur, fx)}`;
    completeModal.classList.remove('hidden');
    setTimeout(() => actualEndInput.focus(), 20);
  }

  function closeCompleteModal() {
    completingCycleId = null;
    completeModal.classList.add('hidden');
  }

  document.getElementById('closeCompleteModalBtn')?.addEventListener('click', closeCompleteModal);
  document.getElementById('cancelCompleteBtn')?.addEventListener('click', closeCompleteModal);
  completeModal?.addEventListener('click', (e) => {
    if (e.target === completeModal) closeCompleteModal();
  });

  document.getElementById('confirmCompleteForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!completingCycleId) return;
    const cyc = app.cycles.find((c) => c.id === completingCycleId);
    if (!cyc) return;

    const valDisp = parseFloat(actualEndInput.value);
    if (!Number.isFinite(valDisp) || valDisp < 0) return;
    const actualEndUsd = toUsd(valDisp, app.settings.currency, app.market.fxRates);

    cyc.phase = 3;
    cyc.actualEndUsd = Math.round(actualEndUsd * 100) / 100;
    cyc.actualProfitUsd = Math.round((cyc.actualEndUsd - cyc.capitalUsd) * 100) / 100;
    cyc.note = cleanText(actualNoteInput.value, 240);
    cyc.completedAt = new Date().toISOString();

    app.saveCycles();
    closeCompleteModal();
    render();
    app.toast(isTr() ? 'Döngü tamamlandı ve gerçekleşen kâr deftere işlendi.' : 'Cycle completed and realized profit recorded to ledger.');
  });

  document.querySelectorAll('[data-tracker-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      statusFilter = btn.dataset.trackerFilter;
      document.querySelectorAll('[data-tracker-filter]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.trackerFilter === statusFilter);
      });
      render();
    });
  });

  document.getElementById('loadSampleCyclesBtn')?.addEventListener('click', () => {
    app.loadSampleCycles();
  });

  document.getElementById('exportCyclesCsvBtn')?.addEventListener('click', () => {
    app.exportCyclesCsv();
  });

  function render() {
    const now = Date.now();
    const cur = app.settings.currency;
    const fx = app.market.fxRates;
    const money = (u, withSign = false) => fmtMoneyFromUsd(u, cur, fx, { withSign });

    const navBadge = document.getElementById('trackerNavBadge');
    const activeCount = app.cycles.filter((c) => c.phase < 3).length;
    if (navBadge) navBadge.textContent = String(activeCount);

    let activeCapitalUsd = 0;
    let expectedProfitUsd = 0;
    let realizedProfitUsd = 0;
    let readyCount = 0;

    const computeCycleLiveEstimate = (c) => {
      if (!c.exitDeferred || c.phase === 3) return null;
      const snap = c.deskSnapshot;
      const mktId = snap?.marketplace || c.marketplace || 'CSFLOAT';
      const leg1Rows = snap?.leg1?.length ? snap.leg1 : c.basketLeg1 || [];
      const steamFeeMode = snap?.steamFeeMode || 'EXACT_VALVE';
      const steamCustomFeePct = snap?.steamCustomFeePct ?? 13.04;
      const calcSteam = leg1Rows.reduce(
        (acc, r) => acc + (Number(r.qty) || 0) * calcNetSteamUsd(Number(r.steamUsd) || 0, steamFeeMode, steamCustomFeePct),
        0
      );
      const steamWalletUsd =
        Number(c.actualSteamUsd || snap?.actualSteamUsd) > 0
          ? Number(c.actualSteamUsd || snap?.actualSteamUsd)
          : calcSteam > 0
            ? calcSteam
            : Number(snap?.totalSteamNetUsd) || 0;
      if (steamWalletUsd < 0.5) return { steamWalletUsd: 0, plan: null, endUsd: c.capitalUsd, profitUsd: 0, roiPct: 0 };

      const evalOpts = {
        marketplace: mktId,
        buyFeePct: snap?.buyFeePct ?? 0,
        sellFeePct: snap?.sellFeePct ?? (mktId === 'YOUPIN' ? 1 : 2),
        withdrawFeePct: snap?.withdrawFeePct ?? 0,
        steamFeeMode,
        steamCustomFeePct,
        useBuyOrderForLeg2: Boolean(snap?.useBuyOrderForLeg2),
        conservativeSteamPrice: app.settings.conservativeSteamPrice
      };
      const topPlan = recommendLiveExitsForSteamWallet(
        app.items,
        steamWalletUsd,
        evalOpts,
        leg1Rows.map((r) => r.name)
      )[0] || null;
      const unusedCash = Math.max(0, Number(snap?.leftoverCashUsd) || 0);
      const endUsd = topPlan ? Math.round((unusedCash + topPlan.totalCashReturnUsd) * 100) / 100 : c.expectedEndUsd;
      const profitUsd = Math.round((endUsd - c.capitalUsd) * 100) / 100;
      const roiPct = c.capitalUsd > 0 ? Math.round((profitUsd / c.capitalUsd) * 10000) / 100 : 0;
      return { steamWalletUsd: Math.round(steamWalletUsd * 100) / 100, plan: topPlan, endUsd, profitUsd, roiPct };
    };

    const liveEstById = new Map();
    for (const c of app.cycles) {
      if (c.phase < 3) {
        activeCapitalUsd += c.capitalUsd;
        const est = computeCycleLiveEstimate(c);
        if (est) liveEstById.set(c.id, est);
        expectedProfitUsd += est?.plan ? est.profitUsd : c.expectedProfitUsd;
        const elapsed = now - new Date(c.phaseStartedAt).getTime();
        if (elapsed >= SEVEN_DAYS_MS) readyCount += 1;
      } else {
        if (Number.isFinite(c.actualProfitUsd)) realizedProfitUsd += c.actualProfitUsd;
      }
    }

    const tr = isTr();
    document.getElementById('trActiveCount').textContent = tr
      ? `${activeCount} aktif / ${app.cycles.length} toplam`
      : `${activeCount} active / ${app.cycles.length} total`;
    document.getElementById('trActiveCapital').textContent = money(activeCapitalUsd);

    const expEl = document.getElementById('trExpectedProfit');
    expEl.textContent = money(expectedProfitUsd, true);
    expEl.className = `kpi-card-value ${expectedProfitUsd >= 0 ? 'txt-mint' : 'txt-crimson'}`;

    const realEl = document.getElementById('trRealizedProfit');
    realEl.textContent = money(realizedProfitUsd, true);
    realEl.className = `kpi-card-value ${realizedProfitUsd >= 0 ? 'txt-gold' : 'txt-crimson'}`;

    document.getElementById('trReadySub').textContent =
      readyCount > 0
        ? tr ? `${readyCount} döngü faz geçişine hazır` : `${readyCount} cycle(s) ready to advance`
        : tr ? 'Tüm aktif döngüler takas kilidinde' : 'All active cycles currently in trade hold';

    clearNode(listEl);

    const visible = app.cycles.filter((c) => {
      if (statusFilter === 'ACTIVE') return c.phase < 3;
      if (statusFilter === 'DONE') return c.phase === 3;
      return true;
    });

    if (visible.length === 0) {
      listEl.appendChild(
        el(
          'div',
          { className: 'panel panel-pad ta-center txt-muted', style: { padding: '38px 20px', fontSize: '13px' } },
          t('tr.empty')
        )
      );
      return;
    }

    for (const c of visible) {
      const mkt = MARKETPLACES[c.marketplace] || MARKETPLACES.CSFLOAT;
      const startMs = new Date(c.phaseStartedAt).getTime();
      const remainingMs = Math.max(0, startMs + SEVEN_DAYS_MS - now);
      const pct = c.phase === 3 ? 100 : Math.min(100, Math.max(0, ((now - startMs) / SEVEN_DAYS_MS) * 100));
      const phaseReady = c.phase === 3 || remainingMs <= 0;

      let badgeCls = 'pill-amber';
      let badgeTxt = tr ? 'Faz 1 • 7G Hold' : 'Phase 1 • 7D Hold';
      let headline = tr
        ? `Faz 1 (Gün 0–7): ${mkt.name} Alındı → Steam Satışı Bekleniyor`
        : `Phase 1 (Day 0–7): Bought on ${mkt.name} → Awaiting Steam Sell`;
      let subline = tr
        ? `${c.qty1}x ${c.item1Name} için 7 günlük Valve Trade Protection kilidi`
        : `7-day Valve Trade Protection lock for ${c.qty1}x ${c.item1Name}`;

      if (c.phase === 1 && phaseReady) {
        badgeCls = 'pill-mint';
        badgeTxt = tr ? "Faz 1 Hazır • Steam'de Satın" : 'Phase 1 Ready • Sell on Steam';
      } else if (c.phase === 2) {
        headline = tr
          ? `Faz 2 (Gün 7–14): Steam Dönüş Eşyası Alındı → ${mkt.name} Nakit Dönüş Bekleniyor`
          : `Phase 2 (Day 7–14): Exit Skin Bought on Steam → Awaiting ${mkt.name} Cashout`;
        subline = tr
          ? `${c.qty2}x ${c.item2Name} için 7 günlük takas kilidi`
          : `7-day trade lock for ${c.qty2}x ${c.item2Name}`;
        badgeCls = phaseReady ? 'pill-mint' : 'pill-ice';
        badgeTxt = phaseReady
          ? tr ? `Faz 2 Hazır • ${mkt.name}'te Satın` : `Phase 2 Ready • Sell on ${mkt.name}`
          : tr ? 'Faz 2 • 7G Hold' : 'Phase 2 • 7D Hold';
      } else if (c.phase === 3) {
        headline = tr ? 'Tamamlandı • Döngü Deftere İşlendi' : 'Completed • Recorded to Ledger';
        subline = `${c.qty1}x ${c.item1Name} → ${c.qty2}x ${c.item2Name}${c.note ? ` • ${tr ? 'Not' : 'Note'}: ${c.note}` : ''}`;
        badgeCls = 'pill-gold';
        badgeTxt = tr ? 'Tamamlandı' : 'Completed';
      }

      const liveEst = liveEstById.get(c.id) || null;
      const displayProfit = c.phase === 3 && c.actualProfitUsd !== null
        ? c.actualProfitUsd
        : liveEst?.plan
          ? liveEst.profitUsd
          : c.expectedProfitUsd;
      const displayEnd = c.phase === 3 && c.actualEndUsd !== null
        ? c.actualEndUsd
        : liveEst?.plan
          ? liveEst.endUsd
          : c.expectedEndUsd;
      const displayRoi = c.capitalUsd > 0 ? (displayProfit / c.capitalUsd) * 100 : 0;

      const leg1Rows = c.deskSnapshot?.leg1?.length ? c.deskSnapshot.leg1 : c.basketLeg1;
      const leg2Rows = c.exitDeferred ? [] : (c.deskSnapshot?.leg2?.length ? c.deskSnapshot.leg2 : c.basketLeg2);
      const hasMultiBasket = (leg1Rows?.length || 0) > 1 || (leg2Rows?.length || 0) > 1;
      const hasAnyItems = Boolean(leg1Rows?.length || leg2Rows?.length);
      const splitDiffUsd = c.plannedCapitalUsd && c.plannedCapitalUsd > c.capitalUsd + 0.01
        ? Math.round((c.plannedCapitalUsd - c.capitalUsd) * 100) / 100
        : 0;
      const renderBasketChips = (itemsArr, label, cls, isLeg1) =>
        el(
          'div',
          { className: 'tracker-basket-group' },
          el('span', { className: `tracker-basket-tag ${cls}` }, label),
          el(
            'div',
            { className: 'tracker-basket-pills' },
            itemsArr.map((it) => {
              const hasPrice = Number(it.marketUsd) > 0 && Number(it.steamUsd) > 0;
              const priceTxt = hasPrice
                ? isLeg1
                  ? `${money(it.marketUsd)} → Steam ${money(it.steamUsd)}`
                  : `Steam ${money(it.steamUsd)} → ${mkt.shortName} ${money(it.marketUsd)}`
                : null;
              return el(
                'span',
                { className: 'tracker-basket-chip num' },
                it.img ? el('img', { src: buildImageUrl(it.img), alt: it.name, className: 'tracker-chip-img' }) : null,
                el('span', null, `${it.qty}× ${it.name}`),
                priceTxt ? el('span', { className: 'tracker-chip-price' }, priceTxt) : null
              );
            })
          )
        );

      const card = el(
        'article',
        { className: 'panel cycle-card', dataset: { cycleId: c.id } },
        // Top row
        el(
          'div',
          { className: 'cycle-top' },
          el(
            'div',
            null,
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              el('span', { className: `pill ${badgeCls}`, dataset: { cycleBadge: c.id } }, badgeTxt),
              el('span', { className: 'pill pill-muted' }, mkt.name),
              hasMultiBasket
                ? el(
                  'span',
                  { className: 'pill pill-ice num' },
                  tr
                    ? `🔀 Sepet (${c.basketLeg1?.length || 1}→${c.basketLeg2?.length || 1})`
                    : `🔀 Basket (${c.basketLeg1?.length || 1}→${c.basketLeg2?.length || 1})`
                )
                : null,
              c.deskSnapshot?.exactPrices
                ? el(
                  'span',
                  { className: 'pill pill-mint', style: { fontSize: '10.5px' }, title: tr ? 'Kayıt anındaki birebir alış/satış fiyatları ve kur bilgisi saklandı' : 'Exact saved-date buy/sell prices & FX snapshot stored' },
                  tr ? '📸 Kayıt Fiyatlı' : '📸 Price Snapshot'
                )
                : null,
              c.exitDeferred
                ? el(
                  'span',
                  { className: 'pill pill-ice', style: { fontSize: '10.5px' }, title: tr ? '2. adım çıkış eşyaları Steam satışı sonrası o günün canlı ekonomisiyle seçilecek' : 'Step 2 exits will be chosen using live economy after Steam sale' },
                  tr ? '🕒 Esnek Çıkış (Satış Sonrası)' : '🕒 Flexible Exit (Post-Sale)'
                )
                : null,
              splitDiffUsd > 0
                ? el(
                  'span',
                  { className: 'pill pill-gold num', style: { fontSize: '10.5px' }, title: tr ? 'Kısmi alım sonrası bütçe bölündü' : 'Capital reduced after partial fill' },
                  tr ? `✂ ${money(c.plannedCapitalUsd)} → ${money(c.capitalUsd)} (${money(splitDiffUsd)} ayrıldı)` : `✂ ${money(c.plannedCapitalUsd)} → ${money(c.capitalUsd)} (${money(splitDiffUsd)} split)`
                )
                : null,
              c.deskSnapshot?.savedFxRates && c.deskSnapshot?.savedCurrency && c.deskSnapshot.savedCurrency !== 'USD' && c.deskSnapshot.savedFxRates[c.deskSnapshot.savedCurrency] > 0
                ? el(
                  'span',
                  { className: 'pill pill-muted num', style: { fontSize: '10.5px' } },
                  `1 USD = ${c.deskSnapshot.savedFxRates[c.deskSnapshot.savedCurrency].toFixed(2)} ${c.deskSnapshot.savedCurrency}`
                )
                : null,
              el('span', { className: 'txt-muted num', style: { fontSize: '11px' } }, `${tr ? 'Başlangıç' : 'Started'}: ${fmtShortDate(c.cycleStartedAt)}`)
            ),
            el(
              'div',
              { className: 'cycle-route' },
              el(
                'div',
                { className: 'cycle-thumbs' },
                el(
                  'div',
                  { className: 'pair-mini-thumb' },
                  el('img', { src: buildImageUrl(c.item1Img), alt: c.item1Name })
                ),
                el('span', { className: 'txt-gold num' }, '→'),
                el(
                  'div',
                  { className: 'pair-mini-thumb' },
                  el('img', { src: buildImageUrl(c.item2Img), alt: c.item2Name })
                )
              ),
              el(
                'div',
                null,
                el('h4', { style: { fontSize: '14px' } }, headline),
                el('p', { className: 'txt-sec', style: { fontSize: '12px', marginTop: '2px' } }, subline),
                hasAnyItems
                  ? el(
                    'div',
                    { className: 'tracker-basket-box' },
                    leg1Rows?.length ? renderBasketChips(leg1Rows, tr ? '1. ADIM ALIM (KAYIT FİYATI)' : 'STEP 1 BUY (SAVED PRICE)', 'txt-mint', true) : null,
                    !c.exitDeferred && leg2Rows?.length ? renderBasketChips(leg2Rows, tr ? '2. ADIM ÇIKIŞ (KAYIT FİYATI)' : 'STEP 2 EXIT (SAVED PRICE)', 'txt-gold', false) : null
                  )
                  : null,
                c.exitDeferred && c.phase < 3
                  ? el(
                    'div',
                    { className: 'tracker-live-exit-box' },
                    el(
                      'div',
                      { className: 'tracker-live-exit-head' },
                      el(
                        'span',
                        { className: 'txt-ice', style: { fontWeight: '700', fontSize: '11.5px' } },
                        tr
                          ? `📡 Canlı Ekonomi Bilgilendirmesi · ${c.actualSteamUsd ? 'Gerçek Steam Bakiyesi' : 'Hedef Steam Net'}: ${money(liveEst?.steamWalletUsd || 0)}`
                          : `📡 Live Economy Guide · ${c.actualSteamUsd ? 'Actual Steam Balance' : 'Expected Steam Net'}: ${money(liveEst?.steamWalletUsd || 0)}`
                      ),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-sm btn-mint',
                          style: { height: '24px', padding: '0 8px', fontSize: '11px' },
                          onClick: () => cycleEditor.open(c, { advanceToPhase2: true })
                        },
                        tr ? '⚡ Bugünün Çıkışını Seç' : '⚡ Pick Today’s Exit'
                      )
                    ),
                    liveEst?.plan
                      ? el(
                        'div',
                        { className: 'tracker-live-exit-body' },
                        el(
                          'div',
                          { className: 'txt-sec num', style: { fontSize: '11.5px' } },
                          tr
                            ? `Bugünkü fiyatlarla en mantıklı çıkış (~%${liveEst.plan.avgLossPct.toFixed(1)} kayıp → ${money(liveEst.plan.totalCashReturnUsd)} nakit · tahmini ${money(liveEst.profitUsd, true)}):`
                            : `Best live exit today (~${liveEst.plan.avgLossPct.toFixed(1)}% loss → ${money(liveEst.plan.totalCashReturnUsd)} cash · est. ${money(liveEst.profitUsd, true)}):`
                        ),
                        el(
                          'div',
                          { className: 'tracker-basket-pills', style: { marginTop: '4px' } },
                          liveEst.plan.lines.map((l) =>
                            el(
                              'span',
                              { className: 'tracker-basket-chip num' },
                              l.img ? el('img', { src: buildImageUrl(l.img), alt: l.name, className: 'tracker-chip-img' }) : null,
                              el('span', null, `${l.qty}× ${l.name}`),
                              el('span', { className: 'tracker-chip-price' }, `Steam ${money(l.steamUsd)} → ${mkt.shortName} ${money(l.marketUsd)}`)
                            )
                          )
                        )
                      )
                      : el(
                        'div',
                        { className: 'txt-muted', style: { fontSize: '11.5px' } },
                        tr
                          ? 'Satış sonrası Steam bakiyeni girip o günün en kârlı çıkışını seçebilirsin.'
                          : 'Enter your Steam balance after selling to pick that day’s best live exit.'
                      )
                  )
                  : null
              )
            )
          ),
          el(
            'div',
            { className: 'cycle-numbers' },
            el(
              'div',
              { className: 'cycle-stat' },
              el('div', { className: 'cycle-stat-lbl' }, tr ? 'Başlangıç' : 'Capital'),
              el('div', { className: 'cycle-stat-val' }, money(c.capitalUsd))
            ),
            el(
              'div',
              { className: 'cycle-stat' },
              el(
                'div',
                { className: 'cycle-stat-lbl' },
                c.phase === 3 && c.actualEndUsd !== null
                  ? (tr ? 'Gerçekleşen Son' : 'Actual End')
                  : c.exitDeferred
                    ? (tr ? 'Canlı Tahmin Dönüş' : 'Live Est. Return')
                    : (tr ? 'Hedef Dönüş' : 'Target End')
              ),
              el('div', { className: 'cycle-stat-val' }, money(displayEnd))
            ),
            el(
              'div',
              { className: 'cycle-stat' },
              el(
                'div',
                { className: 'cycle-stat-lbl' },
                c.phase === 3 && c.actualProfitUsd !== null
                  ? (tr ? 'Gerçekleşen Kâr' : 'Realized Profit')
                  : c.exitDeferred
                    ? (tr ? 'Canlı Tahmin Kâr' : 'Live Est. Profit')
                    : (tr ? 'Beklenen Kâr' : 'Expected Profit')
              ),
              el(
                'div',
                { className: `cycle-stat-val ${displayProfit >= 0 ? 'txt-mint' : 'txt-crimson'}` },
                `${money(displayProfit, true)} (${fmtPct(displayRoi, true)})`
              )
            )
          )
        ),
        // Progress Rails
        el(
          'div',
          { className: 'phase-rail-wrap' },
          el(
            'div',
            { className: 'phase-rail-meta num' },
            el(
              'span',
              { className: 'txt-sec', dataset: { countdownText: c.id } },
              c.phase === 3
                ? tr
                  ? `14 Günlük Döngü Tamamlandı (${fmtShortDate(c.completedAt || c.phaseStartedAt)})`
                  : `14-Day Cycle Completed (${fmtShortDate(c.completedAt || c.phaseStartedAt)})`
                : phaseReady
                  ? tr ? '7G Kilidi Açıldı — Sonraki Faza Geçebilirsiniz' : '7D Hold Cleared — Ready for Next Phase'
                  : `${tr ? 'Kalan Süre' : 'Remaining'}: ${fmtCountdown(remainingMs)}`
            ),
            el(
              'span',
              { className: 'txt-gold', dataset: { countdownPct: c.id } },
              c.phase === 3
                ? (tr ? '%100' : '100%')
                : tr ? `Faz ${c.phase}/2 • %${pct.toFixed(0)}` : `Phase ${c.phase}/2 • ${pct.toFixed(0)}%`
            )
          ),
          el(
            'div',
            { className: 'phase-bars-2col' },
            el(
              'div',
              { className: 'phase-track' },
              el('div', {
                className: `phase-fill ${c.phase > 1 || phaseReady ? 'is-done' : ''}`,
                dataset: { barP1: c.id },
                style: { width: `${c.phase > 1 ? 100 : pct}%` }
              })
            ),
            el(
              'div',
              { className: 'phase-track' },
              el('div', {
                className: `phase-fill ${c.phase === 3 || (c.phase === 2 && phaseReady) ? 'is-done' : ''}`,
                dataset: { barP2: c.id },
                style: { width: `${c.phase === 1 ? 0 : c.phase === 3 ? 100 : pct}%` }
              })
            )
          )
        ),
        // Footer Actions
        el(
          'div',
          { className: 'cycle-foot' },
          el(
            'span',
            { className: 'txt-muted', style: { fontSize: '11.5px' } },
            `${c.item1Name} → ${c.item2Name}`
          ),
          el(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            c.phase < 3
              ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm btn-mint',
                  title: tr
                    ? 'Gerçek alınan adetleri/fiyatları düzenle, bütçeyi böl veya 2. adımı satış sonrasına bırak'
                    : 'Edit actual bought quantities/prices, split unused budget, or defer Step 2 until sale',
                  onClick: () => cycleEditor.open(c, { advanceToPhase2: false })
                },
                tr ? '✏️ Düzenle' : '✏️ Edit'
              )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm btn-ice',
                title: tr
                  ? 'Bu döngüyü kaydedildiği tarihteki fiyatlarla Döngü Masası görünümünde açıp incele'
                  : 'Inspect this cycle in full Trade Desk view using its exact saved-date prices',
                onClick: () => app.inspectTrackedCycle?.(c)
              },
              tr ? '🔍 Masada İncele' : '🔍 Inspect on Desk'
            ),
            c.phase === 1
              ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-sm',
                  onClick: () => cycleEditor.open(c, { advanceToPhase2: true })
                },
                c.exitDeferred
                  ? (tr ? '⚡ Çıkışı Seç & Faz 2’ye Geç →' : '⚡ Pick Exit & Start Phase 2 →')
                  : (tr ? 'Faz 2’ye Geç →' : 'Advance to Phase 2 →')
              )
              : null,
            c.phase === 2
              ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-mint btn-sm',
                  onClick: () => openCompleteModal(c)
                },
                tr ? '✓ Döngüyü Tamamla (Kâr İşle)' : '✓ Complete Cycle (Log P&L)'
              )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                onClick: () => {
                  const nowIso = new Date().toISOString();
                  c.phase = 1;
                  c.phaseStartedAt = nowIso;
                  c.cycleStartedAt = nowIso;
                  c.actualEndUsd = null;
                  c.actualProfitUsd = null;
                  c.completedAt = null;
                  app.saveCycles();
                  render();
                  app.toast(isTr() ? 'Döngü Faz 1 başlangıcına sıfırlandı.' : 'Cycle reset back to Phase 1.');
                }
              },
              tr ? 'Sıfırla' : 'Reset'
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm btn-danger',
                onClick: () => {
                  app.cycles = app.cycles.filter((x) => x.id !== c.id);
                  app.saveCycles();
                  render();
                  app.toast(isTr() ? 'Döngü kaydı silindi.' : 'Cycle deleted.');
                }
              },
              tr ? 'Sil' : 'Delete'
            )
          )
        )
      );

      listEl.appendChild(card);
    }
  }

  /**
   * Non-destructive 1-second tick: updates ONLY countdown labels and bar widths.
   */
  function tickCountdowns() {
    if (app.activeTab !== 'tracker') return;
    const now = Date.now();
    const tr = isTr();
    for (const c of app.cycles) {
      if (c.phase >= 3) continue;
      const startMs = new Date(c.phaseStartedAt).getTime();
      const rem = Math.max(0, startMs + SEVEN_DAYS_MS - now);
      const pct = Math.min(100, Math.max(0, ((now - startMs) / SEVEN_DAYS_MS) * 100));

      const txtNode = listEl?.querySelector(`[data-countdown-text="${CSS.escape(c.id)}"]`);
      const pctNode = listEl?.querySelector(`[data-countdown-pct="${CSS.escape(c.id)}"]`);
      const b1 = listEl?.querySelector(`[data-bar-p1="${CSS.escape(c.id)}"]`);
      const b2 = listEl?.querySelector(`[data-bar-p2="${CSS.escape(c.id)}"]`);

      if (txtNode) {
        txtNode.textContent =
          rem <= 0
            ? tr ? '7G Kilidi Açıldı — Sonraki Faza Geçebilirsiniz' : '7D Hold Cleared — Ready for Next Phase'
            : `${tr ? 'Kalan Süre' : 'Remaining'}: ${fmtCountdown(rem)}`;
      }
      if (pctNode) {
        pctNode.textContent = tr ? `Faz ${c.phase}/2 • %${pct.toFixed(0)}` : `Phase ${c.phase}/2 • ${pct.toFixed(0)}%`;
      }
      if (b1 && c.phase === 1) b1.style.width = `${pct}%`;
      if (b2 && c.phase === 2) b2.style.width = `${pct}%`;
    }
  }

  return { render, tickCountdowns };
}
