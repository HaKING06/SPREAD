import { buildImageUrl } from '../core/config.js';
import { el } from '../core/security.js';
import { marketLink, STEAM_MARKET } from './market-link.js';

export function renderStrategyItem({ item, qty, steamUsd, marketUsd, velocity }, { entry, market, money, tr }) {
  const steam = marketLink(STEAM_MARKET, item.n, item, { price: money(steamUsd), tr });
  const cash = marketLink(market, item.n, item, { price: money(marketUsd), tr });
  const quotes = entry ? [cash, steam] : [steam, cash];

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
