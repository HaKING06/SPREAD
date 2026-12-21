import {screenPortfolio} from './core/portfolio.js';
self.onmessage=({data})=>{
  const {items,opts,budget,filters}=data;
  self.postMessage(screenPortfolio(items,opts,budget,filters));
};
