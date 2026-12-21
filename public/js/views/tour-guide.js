/**
 * SPREAD V14.0 — Interactive Guided Spotlight Tutorial (EN / TR, Zero-Dependency, Strict CSP)
 *
 * Completely rebuilt to match the calm, uncluttered SPREAD V14 workspace:
 *  - 8 crisp, plain-language steps guiding newcomers naturally from top to bottom
 *  - Interactive live demo buttons (e.g., previewing the 8 extra strategies & deep analytics drawer)
 *  - 4-panel GPU-friendly spotlight cutout + non-overlapping 4-side popover placement
 *  - Clickable step dots + ← / → / Esc keyboard navigation
 */

import { STORAGE_KEYS } from '../core/config.js';
import { clearNode, el } from '../core/security.js';
import { isTr } from '../core/i18n.js';

function getTourSteps(app) {
  const tr = isTr();

  return [
    {
      id: 'budget',
      selectors: ['.capital-box'],
      badge: tr ? 'ADIM 1' : 'STEP 1',
      title: tr ? 'Bütçeni Gir' : 'Set Your Budget',
      body: tr
        ? 'CSFloat veya Youpin898 hesabındaki bütçeni yaz ya da hazır butonlardan ($15–$5.000) birini seç. Tüm stratejiler bütçene göre saniyeler içinde yeniden hesaplanır.'
        : 'Type your CSFloat or Youpin898 cash budget here or pick a quick preset ($15–$5,000). Every strategy updates automatically to match your budget.'
    },
    {
      id: 'strategies',
      selectors: ['.v14-control-dock', '.v14-mode-strip', '#v14IntelligenceStudio'],
      badge: tr ? 'ADIM 2' : 'STEP 2',
      title: tr ? 'Filtre Çubuğu & 12 Strateji Modu' : 'Precision Filters & 12 Strategy Modes',
      body: tr
        ? 'Üst çubuktan En Fazla Adet, Satış Hızı, Zor Satılanları Gizle ve Sepet/Bölme Modunu ayarlayabilir; sol sütundaki 4 ana mod ile + 8 özel strateji arasında sayfa kaymadan anında geçiş yapabilirsin.'
        : 'Tune Max Items, Sell Speed, Clean Pool, and Multi-Item Split right in the control bar, then switch seamlessly across the 4 core modes and + 8 specialized strategies on the left rail.',
      demoAction: {
        label: tr ? '✨ 8 Özel Stratejiyi Aç / Kapat' : '✨ Toggle 8 Specialized Strategies',
        onClick: () => {
          app?.v14Advisor?.toggleExtraStrategies();
        }
      }
    },
    {
      id: 'blueprint',
      selectors: ['.v14-blueprint-box', '#v14IntelligenceStudio'],
      badge: tr ? 'ADIM 3' : 'STEP 3',
      title: tr ? 'Planı Oku & Masaya Yükle' : 'Review Plan & Load to Desk',
      body: tr
        ? 'Solda alıp Steam’de satacağın ürünleri, sağda ise Steam’den alıp nakde döneceğin çıkış ürünlerini görürsün. Beğendiğin planı "⚡ Bu Planı Masaya Yükle" diyerek çalışma masana aktar.'
        : 'Left column shows what to buy and sell on Steam; right column shows your cashout skins. Click "⚡ Load Plan to Desk" to send the exact basket to your Trade Desk.',
      tallFocus: true
    },
    {
      id: 'analytics',
      selectors: ['.v14-analytics-drawer', '.v14-blueprint-box'],
      badge: tr ? 'ADIM 4' : 'STEP 4',
      title: tr ? 'Detaylı Analiz Çekmecesi' : 'Deep Analytics Drawer',
      body: tr
        ? 'Ekranı kalabalıklaştırmamak için 5 senaryolu fiyat tablosu, 10 senaryolu stres testi, çapraz pazar rotaları ve backtest verisi burada gizli tutulur. İhtiyacın olduğunda tek tıkla açıp inceleyebilirsin.'
        : 'To keep your screen calm, 5 clearing-price scenarios, 10 dynamic stress tests, cross-market routes, and backtest metrics sit neatly inside this collapsible drawer.'
    },
    {
      id: 'desk',
      selectors: ['.legs-grid'],
      badge: tr ? 'ADIM 5' : 'STEP 5',
      title: tr ? 'Aktif İşlem Masası (Canlı Düzenleme)' : 'Active Trade Desk (Live Editing)',
      body: tr
        ? 'Yüklediğin planın adet ve fiyatlarını burada canlı değiştirebilirsin. Elinde zaten bir skin varsa 1. adıma seçip "⚡ Bu Skin İçin En İyi Arbitrajı Öner" ile en kârlı çıkışı bulabilirsin.'
        : 'Edit quantities or prices live on the Trade Desk. Already own a skin? Pick it in Step 1 and click "⚡ Best Arbitrage for This Skin" to find its optimal cashout route.',
      tallFocus: true
    },
    {
      id: 'actions',
      selectors: ['#workspaceBottomDock', '.hero-actions'],
      badge: tr ? 'ADIM 6' : 'STEP 6',
      title: tr ? '12 Döngü Grafikleri, Kur Çevirici & Klasik Mod' : '12-Cycle Charts, FX Converter & Classic Mode',
      body: tr
        ? 'Alt bölümde canlı 4 para birimli kur çevirici, 12 döngülük bileşik büyüme eğrisi ve fiyat risk haritası her zaman hazır; istersen tek tıkla Klasik Tekli/Sepet Kıyaslama sekmesine de geçebilirsin.'
        : 'Below the desk you always have the live 4-currency FX converter, 12-cycle compounding curve, and price volatility heatmap — plus a 1-click tab for Classic Single/Basket comparison.'
    },
    {
      id: 'controls',
      selectors: ['.header-controls'],
      badge: tr ? 'ADIM 7' : 'STEP 7',
      title: tr ? 'Pazar, Para Birimi & Hızlı Arama' : 'Marketplace, Currency & Quick Search',
      body: tr
        ? 'Üst çubuktan CSFloat / Youpin898 geçişi yap, para birimini ($/₺/¥/€) veya dili (TR/EN) değiştir, Ctrl+K ile 20.000+ skini ara ve verilerini yerel JSON kasana yedekle.'
        : 'Switch CSFloat / Youpin898, currency ($/₺/¥/€), or language (EN/TR) from the top bar, search 20,000+ skins with Ctrl+K, and back up locally via JSON Vault.',
      isStickyHeader: true
    },
    {
      id: 'nav',
      selectors: ['.main-nav', '.mobile-bottom-nav'],
      badge: tr ? 'SON ADIM' : 'FINAL STEP',
      title: tr ? 'Tarayıcı, Takip, Rehber & Güven' : 'Scanner, Tracker, Guide & Trust',
      body: tr
        ? 'Canlı Tarayıcıda 6.000+ skini filtrele, Aktif Döngülerden işlemlerini izle, Arbitraj Rehberini oku. Bu rehber turunu istediğin zaman üstteki "?" butonundan tekrar başlatabilirsin!'
        : 'Explore 6,000+ skins in Live Scanner, monitor holds in Cycle Tracker, or read the Arbitrage Guide. Replay this tour anytime from the "?" button in the header!',
      isStickyHeader: true
    }
  ];
}

function isVisibleEl(node) {
  if (!node) return false;
  if (node.classList?.contains('hidden')) return false;
  if (node.offsetParent === null) {
    const rect = node.getBoundingClientRect?.();
    if (!rect || (rect.width === 0 && rect.height === 0)) return false;
  }
  const rect = node.getBoundingClientRect?.();
  return Boolean(rect && rect.width > 0 && rect.height > 0);
}

export function initInteractiveTour(app) {
  let active = false;
  let stepIndex = 0;
  let steps = [];
  let rootEl = null;
  let shadeTop = null;
  let shadeBottom = null;
  let shadeLeft = null;
  let shadeRight = null;
  let ringEl = null;
  let popoverEl = null;
  let rafId = null;
  let scrollTrackUntil = 0;

  function ensureDom() {
    if (rootEl) return;
    shadeTop = el('div', { className: 'tour-shade' });
    shadeBottom = el('div', { className: 'tour-shade' });
    shadeLeft = el('div', { className: 'tour-shade' });
    shadeRight = el('div', { className: 'tour-shade' });
    ringEl = el('div', { id: 'tourSpotlight', className: 'tour-spotlight-ring' });
    popoverEl = el('div', { id: 'tourPopover', className: 'tour-popover', role: 'dialog', 'aria-modal': 'true' });

    for (const sh of [shadeTop, shadeBottom, shadeLeft, shadeRight]) {
      sh.addEventListener('click', () => stop(true));
    }

    rootEl = el(
      'div',
      { id: 'tourOverlayRoot', className: 'tour-overlay hidden' },
      shadeTop,
      shadeBottom,
      shadeLeft,
      shadeRight,
      ringEl,
      popoverEl
    );
    document.body.appendChild(rootEl);
  }

  function markCompleted() {
    try {
      localStorage.setItem(STORAGE_KEYS.TOUR_DONE, '1');
    } catch {
      // ignore
    }
  }

  function resolveTarget(step) {
    if (!step?.selectors) return null;
    for (const sel of step.selectors) {
      const node = document.querySelector(sel);
      if (isVisibleEl(node)) return node;
    }
    return null;
  }

  function getHeaderBottom() {
    const hdr = document.querySelector('.app-header');
    if (!hdr) return 86;
    const r = hdr.getBoundingClientRect();
    return Math.max(0, Math.min(180, Math.round(r.bottom)));
  }

  function applyBox(node, left, top, width, height) {
    if (!node) return;
    node.style.left = `${Math.max(0, Math.round(left))}px`;
    node.style.top = `${Math.max(0, Math.round(top))}px`;
    node.style.width = `${Math.max(0, Math.round(width))}px`;
    node.style.height = `${Math.max(0, Math.round(height))}px`;
  }

  function positionForCurrentStep() {
    if (!active || !rootEl || !ringEl || !popoverEl) return;
    const step = steps[stepIndex];
    if (!step) return;

    const target = resolveTarget(step);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const popW = Math.min(370, vw - 24);
    popoverEl.style.width = `${popW}px`;
    const popRect = popoverEl.getBoundingClientRect();
    const popH = Math.max(175, popRect.height || 200);

    if (!target) {
      applyBox(shadeTop, 0, 0, vw, vh);
      applyBox(shadeBottom, 0, 0, 0, 0);
      applyBox(shadeLeft, 0, 0, 0, 0);
      applyBox(shadeRight, 0, 0, 0, 0);
      ringEl.style.opacity = '0';
      popoverEl.style.left = `${Math.max(12, Math.round((vw - popW) / 2))}px`;
      popoverEl.style.top = `${Math.max(24, Math.round((vh - popH) / 2))}px`;
      return;
    }

    const rect = target.getBoundingClientRect();
    const pad = 8;
    const headerBottom = step.isStickyHeader ? 4 : getHeaderBottom() + 4;

    const left = Math.max(6, Math.min(vw - 20, rect.left - pad));
    const top = Math.max(headerBottom, Math.min(vh - 20, rect.top - pad));
    const right = Math.max(left + 16, Math.min(vw - 6, rect.right + pad));
    const bottom = Math.max(top + 16, Math.min(vh - 6, rect.bottom + pad));
    const width = right - left;
    const height = bottom - top;

    applyBox(shadeTop, 0, 0, vw, top);
    applyBox(shadeBottom, 0, bottom, vw, Math.max(0, vh - bottom));
    applyBox(shadeLeft, 0, top, left, height);
    applyBox(shadeRight, right, top, Math.max(0, vw - right), height);

    ringEl.style.opacity = '1';
    applyBox(ringEl, left, top, width, height);

    const gap = 14;
    const spaceBelow = vh - bottom - gap;
    const spaceAbove = top - headerBottom - gap;
    const spaceRight = vw - right - gap;
    const spaceLeft = left - gap;

    let popLeft = left;
    let popTop = bottom + gap;

    if (spaceBelow >= popH + 8) {
      popTop = bottom + gap;
      popLeft = left + width / 2 - popW / 2;
    } else if (spaceAbove >= popH + 8) {
      popTop = top - popH - gap;
      popLeft = left + width / 2 - popW / 2;
    } else if (spaceRight >= popW + 12) {
      popLeft = right + gap;
      popTop = top + Math.min(40, Math.max(0, (height - popH) / 2));
    } else if (spaceLeft >= popW + 12) {
      popLeft = left - popW - gap;
      popTop = top + Math.min(40, Math.max(0, (height - popH) / 2));
    } else {
      popLeft = vw - popW - 18;
      popTop = vh - popH - 18;
    }

    popLeft = Math.max(12, Math.min(vw - popW - 12, popLeft));
    popTop = Math.max(12, Math.min(vh - popH - 12, popTop));

    popoverEl.style.left = `${Math.round(popLeft)}px`;
    popoverEl.style.top = `${Math.round(popTop)}px`;
  }

  function startScrollLockLoop(durationMs = 540) {
    scrollTrackUntil = Date.now() + durationMs;
    if (rafId) return;
    let frames = 0;
    let inTick = false;
    const tick = () => {
      if (!active || inTick || frames >= 45) {
        rafId = null;
        return;
      }
      inTick = true;
      frames += 1;
      positionForCurrentStep();
      inTick = false;
      if (Date.now() < scrollTrackUntil && frames < 45) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function scrollTargetIntoClearView(step, target) {
    if (!target || step.isStickyHeader) return;
    const rect = target.getBoundingClientRect();
    const headerH = getHeaderBottom();
    const vh = window.innerHeight || 800;
    const currentY = window.scrollY || window.pageYOffset || 0;

    const topClear = rect.top >= headerH + 14;
    const bottomClear = step.tallFocus ? rect.top <= headerH + 90 : rect.bottom <= vh - 190;
    if (topClear && bottomClear) return;

    const desiredY =
      step.tallFocus || rect.height > vh * 0.52
        ? currentY + rect.top - (headerH + 18)
        : currentY + rect.top - Math.max(headerH + 20, Math.round((vh - rect.height - 190) / 2));

    window.scrollTo({ top: Math.max(0, Math.round(desiredY)), behavior: 'smooth' });
    startScrollLockLoop(600);
  }

  function goToStep(nextIdx) {
    stepIndex = Math.max(0, Math.min(steps.length - 1, nextIdx));
    renderStep();
  }

  function renderStep() {
    if (!active) return;
    steps = getTourSteps(app);
    if (stepIndex < 0) stepIndex = 0;
    if (stepIndex >= steps.length) {
      stop(true);
      return;
    }

    const tr = isTr();
    const step = steps[stepIndex];
    const isLast = stepIndex === steps.length - 1;
    const target = resolveTarget(step);

    clearNode(popoverEl);

    popoverEl.appendChild(
      el(
        'div',
        { className: 'tour-pop-head' },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          el('span', { className: 'pill pill-gold num' }, `${stepIndex + 1} / ${steps.length}`),
          step.badge ? el('span', { className: 'pill pill-ice' }, step.badge) : null
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm btn-ghost',
            onClick: () => stop(true)
          },
          tr ? 'Kapat ✕' : 'Close ✕'
        )
      )
    );

    popoverEl.appendChild(el('h4', { className: 'tour-pop-title' }, step.title));
    popoverEl.appendChild(el('p', { className: 'tour-pop-body' }, step.body));

    if (step.demoAction) {
      popoverEl.appendChild(
        el(
          'div',
          { className: 'tour-demo-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm btn-tour',
              onClick: () => {
                step.demoAction.onClick();
                renderStep();
              }
            },
            step.demoAction.label
          )
        )
      );
    }

    const dots = el(
      'div',
      { className: 'tour-dots', role: 'tablist' },
      steps.map((st, idx) =>
        el('button', {
          type: 'button',
          className: `tour-dot ${idx === stepIndex ? 'is-active' : idx < stepIndex ? 'is-done' : ''}`,
          title: st.title,
          'aria-label': st.title,
          onClick: () => goToStep(idx)
        })
      )
    );

    popoverEl.appendChild(
      el(
        'div',
        { className: 'tour-pop-foot' },
        dots,
        el(
          'div',
          { style: { display: 'flex', gap: '6px', flexShrink: '0' } },
          stepIndex > 0
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm',
                  onClick: () => goToStep(stepIndex - 1)
                },
                tr ? '← Geri' : '← Back'
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: `btn btn-sm ${isLast ? 'btn-mint' : 'btn-primary'}`,
              onClick: () => {
                if (isLast) {
                  stop(true);
                  app.toast(tr ? 'Rehber tur tamamlandı! Artık SPREAD masasına hazırsın.' : 'Tour complete! Ready to trade on SPREAD.');
                } else {
                  goToStep(stepIndex + 1);
                }
              }
            },
            isLast ? (tr ? '✓ Tamamla' : '✓ Done') : (tr ? 'Sonraki →' : 'Next →')
          )
        )
      )
    );

    popoverEl.appendChild(
      el(
        'div',
        { className: 'tour-kbd-hint' },
        tr ? '← / → tuşlarıyla gez · Esc veya dışarı tıkla kapat' : '← / → to navigate · Esc or click outside to close'
      )
    );

    positionForCurrentStep();
    scrollTargetIntoClearView(step, target);
  }

  function start() {
    ensureDom();
    if (app.activeTab !== 'calculator') {
      app.switchTab('calculator');
    }
    active = true;
    stepIndex = 0;
    rootEl.classList.remove('hidden');
    renderStep();
  }

  function stop(completed = true) {
    active = false;
    if (rafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (rootEl) rootEl.classList.add('hidden');
    if (completed) markCompleted();
  }

  window.addEventListener('resize', () => {
    if (active) positionForCurrentStep();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (active) positionForCurrentStep();
    },
    { passive: true }
  );

  document.addEventListener('keydown', (e) => {
    if (!active) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      stop(true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (stepIndex >= steps.length - 1) stop(true);
      else goToStep(stepIndex + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (stepIndex > 0) goToStep(stepIndex - 1);
    }
  });

  document.getElementById('startInteractiveTourBtn')?.addEventListener('click', start);

  return {
    start,
    stop,
    goToStep,
    getStepCount: () => getTourSteps(app).length,
    isActive: () => active,
    refresh: () => {
      if (active) renderStep();
    }
  };
}
