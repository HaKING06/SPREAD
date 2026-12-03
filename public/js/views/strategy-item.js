import { buildImageUrl, steamMarketUrl } from '../core/config.js';
import { el } from '../core/security.js';

const STEAM_ICON = '/assets/brand/steam.png';
const CSFLOAT_ICON = '/assets/brand/csfloat.png';

export function renderStrategyItem({ item, qty, steamUsd, marketUsd, velocity }, { entry, market, money, tr }) {
  const steam = {
    name: 'Steam',
    icon: STEAM_ICON,
    url: steamMarketUrl(item.n, item),
    price: steamUsd
  };
  const cash = {
    name: market.name,
    icon: market.id === 'CSFLOAT' ? CSFLOAT_ICON : null,
    url: market.searchUrl(item.n, item),
    price: marketUsd
  };
  const quotes = (entry ? [cash, steam] : [steam, cash]).map(({ name, icon, url, price }) => {
    const formatted = money(price);
    const label = tr
      ? `${item.n} · ${name} · ${formatted} · Canlı ilanları aç (yeni sekme)`
      : `${item.n} · ${name} · ${formatted} · Open live listings (new tab)`;
    return el('a', {
      className: 'strategy-market-quote num',
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: label,
      'aria-label': label
    }, icon ? el('img', { src: icon, alt: '', width: 17, height: 17 }) : name, el('span', null, formatted));
  });

  return el('div', { className: 'strategy-item' },
    el('div', { className: 'strategy-item-image pair-mini-thumb', style: { '--rarity-color': item.rc || '#b0c3d9' } },
      el('img', { src: buildImageUrl(item.img), alt: '', loading: 'lazy', width: 52, height: 40 })),
    el('div', { className: 'strategy-item-body' },
      el('div', { className: 'strategy-item-name', title: item.n },
        el('span', { className: 'strategy-item-qty num' }, `${qty}×`), item.n),
      el('div', { className: 'strategy-item-quotes' }, quotes[0],
        el('span', { className: 'txt-muted', 'aria-hidden': 'true' }, '→'), quotes[1]),
      velocity ? el('div', { className: 'vel-micro-row num' },
        el('span', { className: `vel-dot is-${velocity.tier}` }),
        el('span', null, `${velocity.shortLabel} · ${velocity.volText}`)) : null
    )
  );
}
