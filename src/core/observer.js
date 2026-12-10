import { getScope } from './env-detector.js';
import { firstMatch } from '../utils.js';
import { DM_CONTAINER_SELECTORS, DM_CLASS, PLAYER_SELECTORS } from '../config.js';
import { state } from '../state.js';
import { rescue } from '../ui/safe-container.js';
import { setDbg } from '../ui/debug-panel.js';

export function eachDanmuNode(root, fn) {
  if (!root || !root.getElementsByClassName) return false;
  var list = root.getElementsByClassName(DM_CLASS);
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    if (el.getAttribute && el.getAttribute('role') !== 'comment') continue;
    if (fn(el) === true) return true;
  }
  return false;
}

export function countDanmuNodes(root) {
  var count = 0;
  eachDanmuNode(root, function () {
    count++;
  });
  return count;
}

export function findDmContainer() {
  return firstMatch(getScope(), DM_CONTAINER_SELECTORS);
}

var _mo;

export function bindObserverTarget(container) {
  if (state.dmObserverTarget && !state.dmObserverTarget.isConnected) {
    state.dmObserverTarget = null;
  }
  var scope = getScope();
  var dmContainer = container && container.isConnected ? container : findDmContainer();
  var nextTarget = dmContainer
    || firstMatch(scope, PLAYER_SELECTORS)
    || scope;
  if (state.dmObserverTarget === nextTarget) return;
  if (_mo) _mo.disconnect();

  state.dmObserverTarget = nextTarget;
  _mo = new MutationObserver(function () {
    var hit = state.currentHit;
    if (!hit || !hit.el) return;
    var el = hit.el;
    if (el.dataset && el.dataset.dm1Frozen === '1' && !el.isConnected) {
      rescue(el);
      setDbg('currentConnected', true);
    }
  });
  _mo.observe(state.dmObserverTarget, { childList: true, subtree: true });
}
