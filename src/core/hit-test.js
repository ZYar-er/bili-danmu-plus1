import { DM_CONTAINER_SELECTORS, UI, CONFIG } from '../config.js';
import { state } from '../state.js';
import { pointInRect, isElementAlive, firstMatch } from '../utils.js';
import { getScope } from './env-detector.js';
import { eachDanmuNode } from './observer.js';
import { getSafeContainer } from '../ui/safe-container.js';

function resolveContainer(container) {
  if (container && isElementAlive(container)) return container;
  return firstMatch(getScope(), DM_CONTAINER_SELECTORS);
}

function buildSelector(el) {
  var parts = [];
  var cur = el;
  for (var i = 0; i < 4 && cur && cur !== document.body; i++) {
    var tag = cur.tagName ? cur.tagName.toLowerCase() : 'node';
    var id = cur.id ? ('#' + cur.id) : '';
    var cls = cur.classList && cur.classList.length
      ? ('.' + Array.prototype.slice.call(cur.classList, 0, 2).join('.'))
      : '';
    parts.unshift(tag + id + cls);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

function rectText(r) {
  return Math.round(r.left) + ',' + Math.round(r.top) + ','
    + Math.round(r.width) + ',' + Math.round(r.height);
}

export function isVisibleDanmu(el) {
  if (!el) return false;
  if (el.classList) {
    if (!el.classList.contains('bili-danmaku-x-show')) return false;
    if (el.classList.contains('bili-danmaku-x-disable')) return false;
  }
  return true;
}

export function mayIntersectY(el, y, containerRect) {
  if (!containerRect) return true;
  if (el.parentElement && el.parentElement.classList && el.parentElement.classList.contains('bili-danmaku-x-dm-rotate')) {
    return true;
  }
  var isCenter = el.classList && el.classList.contains('bili-danmaku-x-center');
  var yRaw = '';
  if (el.style && el.style.getPropertyValue) {
    yRaw = isCenter
      ? el.style.getPropertyValue('--translateY')
      : el.style.getPropertyValue('--top');
  }
  yRaw = String(yRaw || '').trim();
  if (!yRaw || !/^[-+]?\d*\.?\d+(?:px)?$/i.test(yRaw)) return true;

  var laneTop = parseFloat(yRaw);
  var inlineH = el.style && el.style.height ? parseFloat(el.style.height) : 0;
  var fontSize = el.style && el.style.getPropertyValue
    ? parseFloat(el.style.getPropertyValue('--fontSize'))
    : 0;
  var estH = Math.max(inlineH || 0, (fontSize || 25) * 2, 56);
  var relY = y - containerRect.top;
  var pad = UI.HIT_PADDING_PX + 8;
  return relY >= laneTop - pad && relY <= laneTop + estH + pad;
}

function testElementHit(el, x, y, source) {
  if (!isElementAlive(el)) return null;
  var r = el.getBoundingClientRect();
  if (r.width <= 4) return null;
  if (!pointInRect(x, y, r, UI.HIT_PADDING_PX)) return null;
  return {
    el: el,
    rect: r,
    rectText: CONFIG.debug ? rectText(r) : '',
    selector: CONFIG.debug ? buildSelector(el) : '',
    source: source,
  };
}

export function laneScan(container, x, y, containerRect) {
  if (!container) return null;
  var hit = null;
  eachDanmuNode(container, function (el) {
    if (!isVisibleDanmu(el)) return;
    if (!mayIntersectY(el, y, containerRect)) return;
    var res = testElementHit(el, x, y, 'laneScan');
    if (res) {
      hit = res;
      return true;
    }
  });
  return hit;
}

export function hitTest(x, y, container, containerRect) {
  if (x == null || y == null) return null;

  if (state.currentHit && state.currentHit.el) {
    var curHit = testElementHit(state.currentHit.el, x, y, 'currentHit');
    if (curHit) return curHit;
  }

  var safe = getSafeContainer();
  if (safe && safe.children && safe.children.length) {
    for (var i = 0; i < safe.children.length; i++) {
      var safeHit = testElementHit(safe.children[i], x, y, 'safeContainer');
      if (safeHit) return safeHit;
    }
  }

  var dmContainer = resolveContainer(container);
  if (!dmContainer) return null;

  var cr = containerRect || dmContainer.getBoundingClientRect();
  if (cr.width > 0 && cr.height > 0 && !pointInRect(x, y, cr, UI.HIT_PADDING_PX)) return null;

  return laneScan(dmContainer, x, y, cr);
}
