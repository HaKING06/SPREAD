/**
 * SPREAD V14.0 — Strategy Intelligence Studio (12 Distinct Profiles + Expandable Analytics)
 *
 * Strictly zero-innerHTML, CSP-compliant, bilingual (TR / EN), dark/light theme native.
 * Runs off-main-thread via Web Worker (`portfolio-worker.js`) with monotonic sequence IDs
 * so rapid budget changes NEVER mix stale calculations or freeze the UI.
 */

import { MARKETPLACES, buildImageUrl } from '../core/config.js';
import { clearNode, el } from '../core/security.js';
import { fmtMoneyFromUsd, fmtPct } from '../core/formatters.js';
import { isTr } from '../core/i18n.js';
import { marketLink, marketMark, STEAM_MARKET } from './market-link.js';
import { runV14StrategySuite, scanAlternativeMarketRoutes } from '../core/strategy-profiles.js';

const FLAG_LABELS = {
  FAKE_RISE: { en: 'Recent spike vs 30d base', tr: 'Son 30g tabanına göre ani yükseliş' },
  PUMP_VOLUME_SPIKE: { en: '1-day volume surge', tr: 'Tek günlük anormal hacim sıçraması' },
  PHANTOM_ASK: { en: 'Ask well above actual trades', tr: 'İlan fiyatı gerçek satışların üzerinde' },
  DOWNTREND_CRASH: { en: 'Downtrend pressure', tr: 'Düşüş trendi baskısı' },
  OVER_BUFF163: { en: 'Above Buff163 benchmark', tr: 'Buff163 referansının üzerinde' },
  STEAM_WAX_DIVERGENCE: { en: 'Cross-feed Steam divergence', tr: 'Steam kaynakları arası fiyat farkı' },
  CRAFT_OUTLIER: { en: 'High variance / craft skew', tr: 'Yüksek fiyat oynaklığı / sticker sapması' },
  THIN_BOOK: { en: 'Thin listing depth', tr: 'İnce emir defteri derinliği' },
  LOW_DEMAND_CAPSULE: { en: 'Low capsule demand', tr: 'Düşük kapsül talebi' },
  PATTERN_SENSITIVE: { en: 'Float/pattern sensitive', tr: 'Float/pattern hassasiyeti' }
};

function badgeForVerified(status, tr) {
  if (status === 'DUAL_VERIFIED') {
    return { cls: 'pill-mint', text: tr ? '✓ Steam + Çıkış Doğrulandı' : '✓ Dual Sales Verified' };
  }
  if (status === 'STEAM_VERIFIED') {
    return { cls: 'pill-mint', text: tr ? '✓ Steam Satış Doğrulandı' : '✓ Steam Sales Verified' };
  }
  if (status === 'CROSS_CHECKED') {
    return { cls: 'pill-ice', text: tr ? 'Çoklu Kaynak Çapraz Kontrol' : 'Multi-Feed Cross-Checked' };
  }
  return { cls: 'pill-amber', text: tr ? '⚠ Manuel Doğrulama Gerekir' : '⚠ Verify Listings First' };
}

function formatAgeMinutes(isoStr, tr) {
  const ts = Date.parse(isoStr || '');
  if (!Number.isFinite(ts)) return tr ? 'Bilinmiyor' : 'Unknown';
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return tr ? 'Az önce (<1 dk)' : 'Just now (<1m)';
  if (min < 60) return tr ? `${min} dk önce` : `${min}m ago`;
  const h = Math.round(min / 60);
  return tr ? `${h} sa önce` : `${h}h ago`;
}

export function createV14AdvisorController(app) {
  let worker = null;
  let reqSeq = 0;
  let lastRequestKey = '';
  let currentSuite = null;
  let currentRoutes = null;
  let activeProfileId = 'SPREAD_AI';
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
          if (currentSuite) renderStudio();
        }
      })
      .catch(() => {
        // Optional endpoint; ignore offline
      });
  }

  function ensureWorker() {
    if (typeof Worker === 'undefined') return null;
    if (!worker) {
      worker = new Worker('/js/portfolio-worker.js', { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (!data || data.seq !== reqSeq) return; // Strict race-condition guard!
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
      el(
        'div',
        { className: 'v14-loading-strip', role: 'status' },
        el('span', { className: 'agent-pulse' }),
        el('span', null, msg)
      )
    );
  }

  function renderError(errText) {
    const host = getHost();
    if (!host) return;
    clearNode(host);
    host.appendChild(
      el('div', { className: 'strategy-caution' }, errText || (isTr() ? 'Hesaplama tamamlanamadı.' : 'Calculation failed.'))
    );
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
        el('span', { className: 'pill pill-mint' }, `V14 · ${quick.computedMs} ms`),
        el(
          'span',
          { className: 'num' },
          tr
            ? `Ön hesap hazır: SPREAD AI tahmini ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) — 12 strateji ve 10 stres senaryosu derinlemesine hesaplanıyor…`
            : `Quick preview: SPREAD AI est. ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) — running full 12-profile & 10-scenario stress suite…`
        )
      )
    );
  }

  function renderItemLine(line, isLeg1, mkt, tr) {
    const it = line.item;
    const sp = line.steamPrice;
    const flags = (line.quality?.flags || []).slice(0, 2);
    const verifiedBadge = isLeg1
      ? sp?.hasExactHist
        ? el('span', { className: 'pill pill-mint', style: { fontSize: '9.5px', padding: '1px 6px' } }, tr ? `Steam 30g: ${it.st30 || 0}` : `Steam 30d: ${it.st30 || 0}`)
        : el('span', { className: 'pill pill-muted', style: { fontSize: '9.5px', padding: '1px 6px' } }, tr ? 'Referans Fiyat' : 'Ref Quote')
      : line.cashPrice?.hasCashHist
        ? el('span', { className: 'pill pill-mint', style: { fontSize: '9.5px', padding: '1px 6px' } }, tr ? `CF 30g: ${it.cf30 || 0}` : `CF 30d: ${it.cf30 || 0}`)
        : el('span', { className: 'pill pill-ice', style: { fontSize: '9.5px', padding: '1px 6px' } }, tr ? `Günlük ~${line.dailyPace}` : `~${line.dailyPace}/day`);

    return el(
      'div',
      { className: 'basket-line-row v14-line-row' },
      el(
        'div',
        { className: 'pair-mini-thumb', style: { '--rarity-color': it.rc || '#b0c3d9' } },
        el('img', { src: buildImageUrl(it.img), alt: it.n, loading: 'lazy' })
      ),
      el(
        'div',
        { className: 'basket-line-main' },
        el(
          'div',
          { className: 'basket-line-top' },
          el('span', { className: 'basket-line-name', title: it.n }, `${line.qty}× ${it.n}`),
          el('span', { className: 'basket-line-share num' }, tr ? `%${Number(line.sharePct || 0).toFixed(0)}` : `${Number(line.sharePct || 0).toFixed(0)}%`)
        ),
        el(
          'div',
          { className: 'basket-line-sub num' },
          isLeg1
            ? `${money(line.unitBuyUsd)} × ${line.qty} = ${money(line.spentUsd)} → ${tr ? 'Steam' : 'Steam'} ${money(line.unitSteamUsd)} (${fmtPct(line.m.leg1ProfitPct, true)})`
            : `${money(line.unitSteamUsd)} × ${line.qty} = ${money(line.steamCostUsd)} → ${mkt.shortName} ${money(line.unitSellUsd)} (${fmtPct(line.m.leg2LossPct, false)} ${tr ? 'kayıp' : 'loss'})`
        ),
        el(
          'div',
          { className: 'plan-line-meta' },
          it.w ? el('span', { className: `wear-tag wear-${it.w}` }, it.w) : null,
          verifiedBadge,
          el(
            'span',
            { className: 'absorption-pill num' },
            tr ? `~${line.fillDays}g satış · ${line.dailyPace}/g` : `~${line.fillDays}d fill · ${line.dailyPace}/d`
          ),
          ...flags.map((f) => {
            const code = typeof f === 'string' ? f : f?.code || '';
            const detail = typeof f === 'object' ? f?.detail || '' : '';
            return el('span', { className: 'pill pill-amber', style: { fontSize: '9.5px', padding: '1px 5px' }, title: detail }, FLAG_LABELS[code]?.[tr ? 'tr' : 'en'] || code);
          })
        )
      ),
      el(
        'div',
        { className: 'basket-line-links' },
        marketLink(isLeg1 ? mkt : STEAM_MARKET, it.n, it, { tr }),
        marketLink(isLeg1 ? STEAM_MARKET : mkt, it.n, it, { tr })
      )
    );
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

    // Auto-select valid profile if activeProfileId has no plan
    let selectedEntry = profiles.find((p) => p.id === activeProfileId && p.plan);
    if (!selectedEntry) {
      selectedEntry = profiles.find((p) => p.id === 'SPREAD_AI' && p.plan) || profiles.find((p) => p.plan) || profiles[0];
      if (selectedEntry) activeProfileId = selectedEntry.id;
    }

    const aiPlan = currentSuite.recommended;
    const maxPlan = currentSuite.maxProfit;
    const safePlan = profiles.find((p) => p.id === 'SAFE_HAVEN')?.plan || null;

    // 1. Freshness & Market Intelligence Telemetry Bar
    const steamCovTotal = (ev.historyCount || 0) + (ev.dailyHistoryCount || 0);
    const cfCovTotal = ev.csfloatHistoryCount || 0;
    host.appendChild(
      el(
        'div',
        { className: 'v14-telemetry-bar' },
        el(
          'div',
          { className: 'v14-telemetry-left' },
          el('span', { className: 'agent-badge' }, el('span', { className: 'agent-pulse' }), 'SPREAD V14 ENGINE'),
          el(
            'span',
            { className: 'pill pill-ice num' },
            tr ? `Güncelleme: ${formatAgeMinutes(app.market.updatedAt, true)}` : `Updated: ${formatAgeMinutes(app.market.updatedAt, false)}`
          ),
          el(
            'span',
            { className: 'pill pill-muted num' },
            tr
              ? `${currentSuite.universeSize.toLocaleString('tr-TR')} ürün · ${currentSuite.computedMs} ms`
              : `${currentSuite.universeSize.toLocaleString('en-US')} items · ${currentSuite.computedMs} ms`
          )
        ),
        el(
          'div',
          { className: 'v14-telemetry-right num' },
          el(
            'span',
            { className: 'v14-stat-chip', title: tr ? 'Son 24 saatte doğrulanmış gerçek Steam satış geçmişi olan ürün sayısı' : 'Items with verified Steam sales history in the last 24h' },
            tr ? `Steam Geçmişi: ${steamCovTotal}` : `Steam Sales DB: ${steamCovTotal}`
          ),
          el(
            'span',
            { className: 'v14-stat-chip', title: tr ? 'Son 24 saatte doğrulanmış gerçek CSFloat satış grafiği olan ürün sayısı' : 'Items with verified CSFloat daily sales history' },
            tr ? `CSFloat Grafiği: ${cfCovTotal}` : `CSFloat Sales DB: ${cfCovTotal}`
          ),
          backtestCache
            ? el(
              'span',
              { className: 'v14-stat-chip' },
              tr
                ? `Backtest: ${backtestCache.totalLoggedRecommendations || 0} kayıt`
                : `Backtest: ${backtestCache.totalLoggedRecommendations || 0} logged`
            )
            : null
        )
      )
    );

    // 2. Quick Comparative Nudges (Higher Profit & Safer Alternative — total vs delta clearly separated!)
    const activePlan = selectedEntry?.plan || null;
    const nudgeItems = [];
    if (activePlan && maxPlan && maxPlan.profileId !== activePlan.profileId && maxPlan.cashOnlyProfitUsd > activePlan.cashOnlyProfitUsd + 0.5) {
      const diff = maxPlan.cashOnlyProfitUsd - activePlan.cashOnlyProfitUsd;
      nudgeItems.push(
        el(
          'button',
          {
            type: 'button',
            className: 'v14-nudge-btn is-gold',
            onClick: () => {
              activeProfileId = maxPlan.profileId;
              renderStudio();
            }
          },
          tr
            ? `Daha Kârlı Alternatif → Maksimum Net Kâr: Toplam ${money(maxPlan.cashOnlyProfitUsd, true)} (Fark: ${money(diff, true)})`
            : `Higher Profit Alternative → Max Net Profit: Total ${money(maxPlan.cashOnlyProfitUsd, true)} (Delta: ${money(diff, true)})`
        )
      );
    }
    if (activePlan && safePlan && safePlan.profileId !== activePlan.profileId && safePlan.cashOnlyProfitUsd > 0) {
      nudgeItems.push(
        el(
          'button',
          {
            type: 'button',
            className: 'v14-nudge-btn is-ice',
            onClick: () => {
              activeProfileId = 'SAFE_HAVEN';
              renderStudio();
            }
          },
          tr
            ? `Daha Güvenli Alternatif → Güvenli Liman: Toplam ${money(safePlan.cashOnlyProfitUsd, true)} (~${safePlan.minDays}–${safePlan.maxDays}g)`
            : `Safer Alternative → Safe Haven: Total ${money(safePlan.cashOnlyProfitUsd, true)} (~${safePlan.minDays}–${safePlan.maxDays}d)`
        )
      );
    }
    if (nudgeItems.length) {
      host.appendChild(el('div', { className: 'v14-nudge-row' }, ...nudgeItems));
    }

    // 3. 12 Strategy Profile Selector Cards
    const grid = el('div', { className: 'v14-profiles-grid', role: 'listbox', 'aria-label': tr ? '12 Strateji Profili' : '12 Strategy Profiles' });
    for (const entry of profiles) {
      const p = entry.plan;
      const isSelected = entry.id === activeProfileId;
      const vBadge = p ? badgeForVerified(p.verifiedStatus, tr) : null;
      const riskGrade = p?.riskSuite?.riskGrade || '—';
      const popPct = p?.riskSuite?.monteCarlo?.popPct;

      const card = el(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': String(isSelected),
          className: `v14-profile-card ${isSelected ? 'is-selected' : ''} ${!p ? 'is-empty' : ''}`,
          onClick: () => {
            if (!p) return;
            activeProfileId = entry.id;
            renderStudio();
          }
        },
        el(
          'div',
          { className: 'v14-profile-top' },
          el('span', { className: `pill ${entry.tagCls}` }, tr ? entry.tagTr : entry.tagEn),
          p
            ? el('span', { className: `pill ${p.riskSuite?.riskCls || 'pill-muted'} num`, style: { fontSize: '10px' } }, `${tr ? 'Risk' : 'Grade'} ${riskGrade}`)
            : null
        ),
        el('div', { className: 'v14-profile-sub' }, tr ? entry.titleTr : entry.titleEn),
        p
          ? el(
            'div',
            { className: 'v14-profile-kpi num' },
            el(
              'div',
              { className: 'v14-profile-profit txt-mint' },
              `${money(p.cashOnlyProfitUsd, true)} `,
              el('small', null, `(${fmtPct(p.cashOnlyRoiPct, true)})`)
            ),
            el(
              'div',
              { className: 'v14-profile-meta' },
              el('span', null, tr ? `Yatırım ${money(p.entryCostUsd)}` : `Invest ${money(p.entryCostUsd)}`),
              el('span', null, `~${p.minDays}–${p.maxDays}${tr ? 'g' : 'd'}`),
              popPct != null ? el('span', null, `PoP ${tr ? '%' : ''}${popPct.toFixed(0)}${tr ? '' : '%'}`) : null
            ),
            el(
              'div',
              { className: 'v14-profile-foot' },
              el('span', { className: `pill ${vBadge.cls}`, style: { fontSize: '9.5px', padding: '1px 6px' } }, vBadge.text),
              el('span', { className: 'txt-muted', style: { fontSize: '10px' } }, `${p.k1}→${p.k2} (${p.totalQ1}→${p.totalQ2})`)
            )
          )
          : el(
            'div',
            { className: 'v14-profile-empty' },
            entry.unavailableReason || (tr ? 'Mevcut piyasa koşullarında kârlı rota yok' : 'No profitable route under current market quotes')
          )
      );
      grid.appendChild(card);
    }
    host.appendChild(grid);

    // 4. Detailed Blueprint Panel for the Selected Strategy Profile
    if (!activePlan) {
      host.appendChild(
        el(
          'div',
          { className: 'strategy-caution' },
          tr
            ? 'Bu bütçe ve filtrelerle kârlı bir strateji bulunamadı. Bütçeyi artırmayı veya "Yalnızca doğrulanmış" filtresini gevşetmeyi deneyin.'
            : 'No profitable strategy fits this budget and filter set. Try increasing the budget or relaxing strict filters.'
        )
      );
      return;
    }

    const p = activePlan;
    const rs = p.riskSuite;
    const mc = rs?.monteCarlo;
    const vBadge = badgeForVerified(p.verifiedStatus, tr);
    const deltaVsAi = aiPlan && aiPlan.profileId !== p.profileId ? p.cashOnlyProfitUsd - aiPlan.cashOnlyProfitUsd : null;

    const detailBox = el('div', { className: 'v14-blueprint-box' });

    // Executive Header
    detailBox.appendChild(
      el(
        'div',
        { className: 'v14-bp-header' },
        el(
          'div',
          { className: 'v14-bp-title-wrap' },
          el(
            'div',
            { className: 'v14-bp-badges' },
            el('span', { className: `pill ${selectedEntry.tagCls}` }, tr ? selectedEntry.tagTr : selectedEntry.tagEn),
            el('span', { className: `pill ${vBadge.cls}` }, vBadge.text),
            rs ? el('span', { className: `pill ${rs.riskCls} num` }, `${tr ? 'Risk Notu' : 'Risk Grade'} ${rs.riskGrade}`) : null,
            p.subBaskets > 1
              ? el('span', { className: 'pill pill-ice num' }, tr ? `${p.subBaskets} Bağımsız Alt Sepet` : `${p.subBaskets} Independent Sub-Baskets`)
              : null
          ),
          el('h4', { className: 'v14-bp-heading' }, tr ? selectedEntry.titleTr : selectedEntry.titleEn),
          deltaVsAi !== null
            ? el(
              'div',
              { className: 'v14-delta-note num' },
              tr
                ? `SPREAD AI ile fark: ${money(deltaVsAi, true)} · Bu stratejinin TOPLAM net kârı: ${money(p.cashOnlyProfitUsd, true)}`
                : `Delta vs SPREAD AI: ${money(deltaVsAi, true)} · This strategy's TOTAL net profit: ${money(p.cashOnlyProfitUsd, true)}`
            )
            : null
        ),
        el(
          'div',
          { className: 'v14-bp-profit-col num' },
          el('span', { className: 'cash-label' }, tr ? 'TOPLAM TAHMİNİ NET NAKİT KÂRI' : 'TOTAL EST. NET CASH PROFIT'),
          el(
            'div',
            { className: 'v14-bp-profit-big txt-mint' },
            `${money(p.cashOnlyProfitUsd, true)} `,
            el('small', null, `(${fmtPct(p.cashOnlyRoiPct, true)})`)
          ),
          el(
            'div',
            { className: 'txt-muted', style: { fontSize: '11px' } },
            tr
              ? `Kullanılan sermaye getirisi: ${fmtPct(p.deployedRoiPct, true)} • Günlük ${fmtPct(p.roiPerDayPct, true)}`
              : `Deployed ROI: ${fmtPct(p.deployedRoiPct, true)} • ${fmtPct(p.roiPerDayPct, true)}/day`
          )
        )
      )
    );

    // Explicit caution banner for unverified or Hunter profiles
    if (p.requiresManualVerification || p.verifiedStatus === 'NEEDS_VERIFICATION' || p.maxManipulationRisk >= 45) {
      detailBox.appendChild(
        el(
          'div',
          { className: 'strategy-caution' },
          tr
            ? '⚠ Bu strateji yüksek kâr potansiyeli için henüz tam doğrulanmamış veya oynaklığı yüksek ürün içeriyor. Alım yapmadan önce Steam son satış grafiğini ve CSFloat aktif ilanlarını doğrudan linklerden kontrol edin.'
            : '⚠ This strategy includes high-spread or elevated-volatility items pending full live verification. Open the direct Steam & CSFloat links to verify active listings and recent fills before buying.'
        )
      );
    }

    // 6-Cell Executive Ledger (Answers: Invest, Idle Cash, Steam Remainder, Days, Stress, PoP)
    detailBox.appendChild(
      el(
        'div',
        { className: 'v14-kpi-strip num' },
        el('div', { className: 'v14-kpi-cell' }, el('span', null, tr ? 'Yapılacak Yatırım' : 'Cash Invested'), el('strong', null, `${money(p.entryCostUsd)} (${p.deployedCashPct.toFixed(0)}%)`)),
        el('div', { className: 'v14-kpi-cell' }, el('span', null, tr ? 'Boşta Kalan Nakit' : 'Idle Cash'), el('strong', null, money(p.idleCashUsd))),
        el('div', { className: 'v14-kpi-cell' }, el('span', null, tr ? 'Steam’de Kalan (Kâr Dışı)' : 'Left on Steam (Excl.)'), el('strong', { className: 'txt-gold' }, money(p.leftoverSteamUsd))),
        el('div', { className: 'v14-kpi-cell' }, el('span', null, tr ? 'Ortalama Süre' : 'Est. Turnaround'), el('strong', null, `~${p.minDays}–${p.maxDays} ${tr ? 'gün' : 'days'}`)),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? 'Orta Düşüş Stresi (-5%)' : 'Moderate Stress (-5%)'),
          el('strong', { className: (p.stressProfitUsd || 0) >= 0 ? 'txt-mint' : 'txt-amber' }, money(p.stressProfitUsd || 0, true))
        ),
        el(
          'div',
          { className: 'v14-kpi-cell' },
          el('span', null, tr ? '500 Sim. Kâr İhtimali' : '500-Sim Profit Prob.'),
          el('strong', { className: 'txt-ice' }, mc ? `${tr ? '%' : ''}${mc.popPct.toFixed(1)}${tr ? '' : '%'}` : '—')
        )
      )
    );

    if (p.idleCashUsd > Math.max(25, p.capitalUsd * 0.15)) {
      detailBox.appendChild(
        el(
          'p',
          { className: 'strategy-data-note' },
          tr
            ? `Sermaye verimliliği notu: ${money(p.idleCashUsd)} kasıtlı olarak nakitte bırakıldı çünkü mevcut piyasa derinliği ve risk sınırları içinde pozitif net getirili ek likit fırsat bulunmuyor.`
            : `Capital discipline note: ${money(p.idleCashUsd)} is intentionally kept idle because no additional positive-net liquid opportunity clears risk & book-depth caps.`
        )
      );
    }

    // 2-Column Visual Trade Blueprint (Leg 1 Buys + Leg 2 Parallel Exits)
    detailBox.appendChild(
      el(
        'div',
        { className: 'basket-grid-2col' },
        el(
          'div',
          { className: 'basket-col-box' },
          el(
            'div',
            { className: 'basket-col-head' },
            el('span', { className: 'txt-mint' }, `${tr ? '1. ADIM ALIM' : 'STEP 1 BUY'} (${p.k1} ${tr ? 'çeşit' : 'items'} · ${p.totalQ1} ${tr ? 'adet' : 'units'})`),
            el('span', { className: 'num txt-sec' }, `${money(p.entryCostUsd)} → ${money(p.totalNetSteamUsd)} `, marketMark(STEAM_MARKET))
          ),
          ...p.leg1Lines.map((l) => renderItemLine(l, true, mkt, tr))
        ),
        el(
          'div',
          { className: 'basket-col-box' },
          el(
            'div',
            { className: 'basket-col-head' },
            el('span', { className: 'txt-gold' }, `${tr ? '2. ADIM NAKDE ÇIKIŞ' : 'STEP 2 CASHOUT'} (${p.k2} ${tr ? 'çeşit' : 'items'} · ${p.totalQ2} ${tr ? 'adet' : 'units'})`),
            el('span', { className: 'num txt-sec' }, `${money(p.totalSteamUsedUsd)} → ${money(p.exitProceedsUsd)}`)
          ),
          ...p.leg2Lines.map((l) => renderItemLine(l, false, mkt, tr))
        )
      )
    );

    // Primary Action Row
    detailBox.appendChild(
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
              className: 'btn btn-sm btn-primary',
              onClick: () => app.applyBasket(p)
            },
            tr ? '⚡ Bu Planı Masaya Yükle' : '⚡ Load Plan to Desk'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => app.createTrackedBasketCycle(p)
            },
            tr ? '+ Döngüyü Takibe Al' : '+ Track Cycle'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              onClick: () => {
                const lines = [
                  `SPREAD V14 · ${tr ? selectedEntry.tagTr : selectedEntry.tagEn} (${money(p.capitalUsd)})`,
                  `Net Cash Profit: ${money(p.cashOnlyProfitUsd, true)} (${fmtPct(p.cashOnlyRoiPct, true)}) | Invested: ${money(p.entryCostUsd)} | Idle: ${money(p.idleCashUsd)} | Est. Days: ${p.minDays}-${p.maxDays}d`,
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
                  () => app.toast(tr ? 'V14 strateji listesi kopyalandı.' : 'V14 strategy plan copied.'),
                  () => app.toast(tr ? 'Kopyalama başarısız.' : 'Clipboard copy failed.', 'warn')
                );
              }
            },
            tr ? '📋 Planı Kopyala' : '📋 Copy Plan'
          )
        ),
        el(
          'span',
          { className: 'txt-muted num', style: { fontSize: '11px' } },
          tr
            ? `Steam Satış Kapsamı: %${p.entrySteamSalesCoveragePct} · Çıkış Kapsamı: %${p.cashCoveragePct} · Komisyon & Kayma (${money(p.totalSlipUsd)}) düşüldü`
            : `Steam Sales Cov: ${p.entrySteamSalesCoveragePct}% · Cash Exit Cov: ${p.cashCoveragePct}% · Fees & Slippage (${money(p.totalSlipUsd)}) deducted`
        )
      )
    );

    // 5. Expandable Deep-Dive Drawers (Keeps main screen ultra-clean!)
    const drawers = el('div', { className: 'v14-drawers-stack' });

    // Drawer A: 5-Scenario Clearing Prices + 7-Metric Manipulation Guard
    const priceRows = p.leg1Lines.map((l) => {
      const sp = l.steamPrice;
      const q = l.quality;
      return el(
        'tr',
        null,
        el('td', null, `${l.qty}× ${l.item.n}`),
        el('td', { className: 'ta-right num' }, money(sp?.instantUsd || 0)),
        el('td', { className: 'ta-right num' }, money(sp?.fastUsd || 0)),
        el('td', { className: 'ta-right num txt-mint', style: { fontWeight: '700' } }, money(sp?.realisticUsd || 0)),
        el('td', { className: 'ta-right num' }, money(sp?.patientUsd || 0)),
        el('td', { className: 'ta-right num txt-muted' }, money(sp?.optimisticUsd || 0)),
        el('td', { className: 'ta-right num' }, `${q?.manipulationRisk ?? 0}/100`),
        el('td', { className: 'ta-right num' }, `${q?.dataReliability ?? 0}/100`)
      );
    });
    drawers.appendChild(
      el(
        'details',
        { className: 'agent-risk-details v14-drawer' },
        el('summary', null, tr ? '📊 5 Senaryolu Gerçek Satış Fiyatları ve Manipülasyon Kalkanı' : '📊 5-Scenario Clearing Prices & Manipulation Guard'),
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
                el('th', { className: 'ta-right' }, tr ? 'Veri Güveni' : 'Data Rel.')
              )
            ),
            el('tbody', null, ...priceRows)
          )
        )
      )
    );

    // Drawer B: 10-Scenario Stress Test & Dynamic Leg-2 Re-Optimization + Correlated Monte Carlo
    if (rs?.scenarioList?.length) {
      const stressRows = rs.scenarioList.map((sc) =>
        el(
          'tr',
          null,
          el('td', null, tr ? sc.labelTr : sc.labelEn),
          el('td', { className: `ta-right num ${sc.realizedCashProfitUsd >= 0 ? 'txt-mint' : 'txt-amber'}` }, money(sc.realizedCashProfitUsd, true)),
          el('td', { className: 'ta-right num txt-gold' }, money(sc.remainingSteamWalletUsd)),
          el('td', { className: 'ta-right num' }, money(sc.estimatedLiquidationValueUsd ?? 0)),
          el('td', { className: `ta-right num ${sc.netPortfolioOutcomeUsd >= 0 ? 'txt-mint' : 'txt-crimson'}`, style: { fontWeight: '700' } }, money(sc.netPortfolioOutcomeUsd, true)),
          el('td', { className: 'ta-right num' }, `~${sc.estimatedDays ?? p.maxDays}${tr ? 'g' : 'd'}`),
          el('td', { className: 'txt-muted', style: { fontSize: '10.5px' } }, sc.reoptimizedUnits > 0 ? `+${sc.reoptimizedUnits} ${tr ? 'oto-yedek' : 're-opt'}` : '—')
        )
      );
      drawers.appendChild(
        el(
          'details',
          { className: 'agent-risk-details v14-drawer' },
          el('summary', null, tr ? '🛡️ 10 Senaryolu Profesyonel Stres Testi, Dinamik Çıkış & Monte Carlo' : '🛡️ 10-Scenario Stress Test, Dynamic Re-Optimization & Monte Carlo'),
          mc
            ? el(
              'div',
              { className: 'v14-mc-summary num' },
              el('span', null, `${tr ? '500 Student-t Sim.' : '500 Student-t Trials'}: EV ${money(mc.evProfitUsd, true)}`),
              el('span', null, `PoP ${tr ? '%' : ''}${mc.popPct.toFixed(1)}${tr ? '' : '%'}`),
              el('span', null, `P10 ${money(mc.p10Usd, true)} · P50 ${money(mc.p50Usd, true)} · P90 ${money(mc.p90Usd, true)}`),
              el('span', null, `CVaR 5% ${money(mc.cvar5Usd, true)} · σ₁₄d ${mc.sigma14dPct}%`)
            )
            : null,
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
                  el('th', { className: 'ta-right' }, tr ? 'Gerçekleşen Nakit' : 'Realized Cash'),
                  el('th', { className: 'ta-right' }, tr ? 'Kalan Steam' : 'Steam Left'),
                  el('th', { className: 'ta-right' }, tr ? 'Likidasyon' : 'Liquidation'),
                  el('th', { className: 'ta-right' }, tr ? 'Toplam Net Sonuç' : 'Net Outcome'),
                  el('th', { className: 'ta-right' }, tr ? 'Süre' : 'Days'),
                  el('th', null, tr ? '2. Adım Re-Opt' : 'Leg-2 Re-Opt')
                )
              ),
              el('tbody', null, ...stressRows)
            )
          )
        )
      );
    }

    // Drawer C: Cross-Market Route Comparison (CSFloat <-> Steam <-> Youpin898)
    if (Array.isArray(currentRoutes) && currentRoutes.length) {
      drawers.appendChild(
        el(
          'details',
          { className: 'agent-risk-details v14-drawer' },
          el('summary', null, tr ? '🌐 Alternatif Pazar Rotaları (CSFloat ↔ Steam ↔ Youpin898)' : '🌐 Cross-Market Arbitrage Routes (CSFloat ↔ Steam ↔ Youpin898)'),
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
                  el('th', null, tr ? 'Rota' : 'Route'),
                  el('th', { className: 'ta-right' }, tr ? 'Net Nakit Kârı' : 'Net Cash Profit'),
                  el('th', { className: 'ta-right' }, tr ? 'Getiri' : 'ROI'),
                  el('th', { className: 'ta-right' }, tr ? 'Yatırım' : 'Deployed'),
                  el('th', { className: 'ta-right' }, tr ? 'Süre' : 'Cycle')
                )
              ),
              el(
                'tbody',
                null,
                ...currentRoutes.map((r) =>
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
        )
      );
    }

    // Drawer D: Honest Walk-Forward Backtest Status
    if (backtestCache) {
      const h14 = backtestCache.horizons?.d14;
      drawers.appendChild(
        el(
          'details',
          { className: 'agent-risk-details v14-drawer' },
          el('summary', null, tr ? '📈 Walk-Forward Backtesting & Model Kalibrasyon Durumu' : '📈 Walk-Forward Backtesting & Calibration Status'),
          el(
            'p',
            { className: 'strategy-data-note' },
            `${backtestCache.modelReadiness}: ${backtestCache.readinessNote} (${tr ? 'Kayıtlı öneri' : 'Logged'}: ${backtestCache.totalLoggedRecommendations}, ${tr ? 'Fiyat snapshot' : 'Snapshots'}: ${backtestCache.totalPriceSnapshots})`
          ),
          h14?.evaluatedCount > 0
            ? el(
              'div',
              { className: 'v14-mc-summary num' },
              el('span', null, `14d N=${h14.evaluatedCount}`),
              el('span', null, `Win ${h14.winRatePct}%`),
              el('span', null, `Target Hit ${h14.targetHitRatePct}%`),
              el('span', null, `MAE ${money(h14.maeUsd)}`)
            )
            : null
        )
      );
    }

    detailBox.appendChild(drawers);
    host.appendChild(detailBox);
  }

  function refresh(opts, filters = {}) {
    const host = getHost();
    if (!host) return;
    fetchBacktestOnce();

    if (app.market.initialSyncPending || !app.items.length) {
      renderLoading(isTr() ? 'Canlı piyasa verisi senkronize ediliyor…' : 'Synchronizing live market snapshot…');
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
        renderLoading(isTr() ? 'V14 Motoru 12 stratejiyi ve 5.600+ ürünü optimize ediyor…' : 'V14 Engine optimizing 12 profiles across 5,600+ items…');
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
      // Fallback synchronous execution if Web Workers are unavailable
      currentSuite = runV14StrategySuite(app.items, opts, budget, filters);
      currentRoutes = scanAlternativeMarketRoutes(app.items, opts, budget);
      renderStudio();
    }
  }

  function getActivePlan() {
    if (!currentSuite) return null;
    return (
      currentSuite.profiles?.find((p) => p.id === activeProfileId)?.plan ||
      currentSuite.recommended ||
      null
    );
  }

  return { refresh, getActivePlan };
}
