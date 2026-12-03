import { steamMarketUrl } from '../core/config.js';
import { el } from '../core/security.js';

export const STEAM_MARKET = { id: 'STEAM', name: 'Steam', searchUrl: steamMarketUrl };

export function marketMark(market) {
  const icon = market.id === 'STEAM' ? 'steam' : market.id === 'CSFLOAT' ? 'csfloat' : null;
  return icon
    ? el('img', { className: 'market-mark', src: `/assets/brand/${icon}.png`, alt: '', width: 18, height: 18 })
    : market.shortName || market.name;
}

export function marketLink(market, name, item, { price = '', tr = false } = {}) {
  const label = tr
    ? `${name} · ${market.name} · Güncel ilanları aç (yeni sekme)`
    : `${name} · ${market.name} · Open current listings (new tab)`;
  return el('a', {
    className: 'market-link num',
    href: market.searchUrl(name, item),
    target: '_blank',
    rel: 'noopener noreferrer',
    title: label,
    'aria-label': price ? `${label} · ${price}` : label
  }, marketMark(market), price ? el('span', null, price) : null);
}
