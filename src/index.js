import { TIMING, CONFIG, DM_NODE_SELECTOR, DM_CONTAINER_SELECTORS, UI } from './config.js';
import { state } from './state.js';
import { isElementAlive, pointInRect } from './utils.js';
import { getScope, isActivityShell } from './core/env-detector.js';
import { countDanmuNodes, findDmContainer, bindObserverTarget } from './core/observer.js';
import { hitTest } from './core/hit-test.js';
import { getDmText } from './core/danmu-parser.js';
import { createPlusBtn, showBtn, hideBtn, mountOverlay, setupButtonEvents } from './ui/button.js';
import { freeze, clearCurrentHit, cancelLeaveTimer, scheduleLeave } from './core/freeze.js';
import { initDebugPanel, ensureDebugPanelParent, setDbg, renderDebug } from './ui/debug-panel.js';
import { ensureSafeContainer } from './ui/safe-container.js';
import { sendDanmaku } from './sender/input-sender.js';
import { initControlPanel, ensureControlPanel } from './ui/control-panel.js';
import { isSpecialEmojiAvailable, refreshAvailableEmojis } from './core/emoji.js';

(function init() {
  if (isActivityShell()) {
    console.log('[DM+1] activity shell detected, skip init in top document');
    return;
  }

  function hasLocalDanmaku() {
    return !!(findDmContainer()
      || getScope().querySelector(DM_NODE_SELECTOR)
      || getScope().querySelector(DM_CONTAINER_SELECTORS.join(',')));
  }

  function hasDanmakuInIframes() {
    if (window.self !== window.top) return false;
    var frames = document.querySelectorAll('iframe');
    for (var i = 0; i < frames.length; i++) {
      try {
        var src = frames[i].src || frames[i].getAttribute('src') || '';
        if (src && src.indexOf('live.bilibili.com') === -1) continue;
        var d = frames[i].contentDocument;
        if (!d) continue;
        if (d.querySelector(DM_NODE_SELECTOR) || d.querySelector(DM_CONTAINER_SELECTORS.join(','))) return true;
      } catch (e) {}
    }
    return false;
  }

  if (!hasLocalDanmaku() && hasDanmakuInIframes()) {
    console.log('[DM+1] danmaku detected inside iframe, skip init in top document');
    return;
  }
  // ========= 创建 UI =========
  var plusBtn = createPlusBtn();
  initDebugPanel();
  ensureSafeContainer();
  initControlPanel(plusBtn);

  // 注入 sendDanmaku 到按钮 click 事件
  setupButtonEvents(sendDanmaku);

  refreshAvailableEmojis();

  // ========= mousemove =========
  var dmContainerCache = null;
  var containerRect = null, containerRectTime = 0;
  var lastContainerLookupTime = 0;

  function invalidateContainerRect() {
    containerRect = null;
  }
  window.addEventListener('resize', invalidateContainerRect, { passive: true });
  window.addEventListener('scroll', invalidateContainerRect, { capture: true, passive: true });

  document.addEventListener('mousemove', function (e) {
    state.mouse.x = e.clientX;
    state.mouse.y = e.clientY;
    mouseDirty = true;

    // 有命中时保持循环（需要处理 leave/unfreeze），全屏时整个视口都是有效区
    if (state.currentHit || document.fullscreenElement) {
      scheduleFrame();
      return;
    }

    var now = performance.now();
    if (!dmContainerCache || !isElementAlive(dmContainerCache)) {
      dmContainerCache = null;
      containerRect = null;
      if (now - lastContainerLookupTime > 500) {
        lastContainerLookupTime = now;
        var found = findDmContainer();
        if (found) {
          dmContainerCache = found;
          state.noPlayerCount = 0;
          stopContainerWaiter();
          scheduleFrame();
        } else {
          startContainerWaiter();
          return;
        }
      } else {
        return;
      }
    }

    // 缓存容器 rect，短 TTL 避免每帧强制重排，同时降低容器位移后的误判窗口
    if (!containerRect || now - containerRectTime > 250) {
      containerRect = dmContainerCache.getBoundingClientRect();
      containerRectTime = now;
    }
    if (pointInRect(e.clientX, e.clientY, containerRect, UI.HIT_PADDING_PX)) {
      scheduleFrame();
    }
  }, { capture: true, passive: true });

  // ========= 全屏 =========
  document.addEventListener('fullscreenchange', function () {
    mountOverlay();
    ensureSafeContainer();
    ensureDebugPanelParent();
    ensureControlPanel();
    state.dmObserverTarget = null;
    dmContainerCache = null;
    containerRect = null;
    setDbg('fullscreen', !!document.fullscreenElement);
    scheduleFrame();
  });

  // ========= 主循环 =========
  var frameCount = 0;
  var containerWaitTimer = 0;
  var containerWaitIntervalMs = 0;
  var mouseDirty = false;
  var lastObserverContainer = null;

  function scheduleFrame() {
    if (state.rafScheduled) return;
    state.rafScheduled = true;
    requestAnimationFrame(tick);
  }

  function stopContainerWaiter() {
    if (containerWaitTimer) {
      clearInterval(containerWaitTimer);
      containerWaitTimer = 0;
      containerWaitIntervalMs = 0;
    }
  }

  function startContainerWaiter() {
    var intervalMs = state.noPlayerCount >= TIMING.NO_PLAYER_THRESHOLD
      ? TIMING.LOW_FREQ_POLL_MS
      : TIMING.DM_WAIT_POLL_MS;
    if (containerWaitTimer && containerWaitIntervalMs === intervalMs) return;
    stopContainerWaiter();
    containerWaitIntervalMs = intervalMs;
    containerWaitTimer = setInterval(function () {
      if (document.hidden) return;
      var container = findDmContainer();
      if (container) {
        dmContainerCache = container;
        containerRect = null;
        state.noPlayerCount = 0;
        stopContainerWaiter();
        scheduleFrame();
        return;
      }
      state.noPlayerCount++;
      if (state.noPlayerCount >= TIMING.NO_PLAYER_THRESHOLD && containerWaitIntervalMs !== TIMING.LOW_FREQ_POLL_MS) {
        startContainerWaiter();
      }
    }, intervalMs);
  }

  function resolvePayload(el) {
    var parsed = getDmText(el);
    if (parsed.type === 'emoji-special' && parsed.hash && !isSpecialEmojiAvailable(parsed.hash)) {
      return { type: 'unknown', text: '' };
    }
    return parsed;
  }

  function handleNoHit() {
    scheduleLeave(hideBtn);
  }

  function tick() {
    state.rafScheduled = false;
    var dmContainer = dmContainerCache && isElementAlive(dmContainerCache)
      ? dmContainerCache
      : findDmContainer();
    if (CONFIG.debug) setDbg('mouse', state.mouse.x + ',' + state.mouse.y);

    if (dmContainer !== dmContainerCache) containerRect = null;
    dmContainerCache = dmContainer;

    if (!dmContainer) {
      state.noPlayerCount++;
      startContainerWaiter();
      if (CONFIG.debug) setDbg('dmCount', 0);
    } else {
      state.noPlayerCount = 0;
      stopContainerWaiter();
      if (CONFIG.debug) setDbg('dmCount', countDanmuNodes(dmContainer));
    }

    mountOverlay();
    ensureSafeContainer();
    ensureDebugPanelParent();
    if (dmContainer !== lastObserverContainer || !state.dmObserverTarget) {
      bindObserverTarget(dmContainer);
      lastObserverContainer = dmContainer;
    }
    if (CONFIG.debug) setDbg('frame', ++frameCount);

    if (state.currentHit && state.currentHit.el && !isElementAlive(state.currentHit.el)) {
      hideBtn();
      clearCurrentHit();
    }

    // 鼠标移动时才跑 hitTest，静止时跳过（保留按钮跟随即可）
    if (mouseDirty) {
      mouseDirty = false;
      if (dmContainer && (!containerRect || performance.now() - containerRectTime > 250)) {
        containerRect = dmContainer.getBoundingClientRect();
        containerRectTime = performance.now();
      }
      var hit = hitTest(state.mouse.x, state.mouse.y, dmContainer, containerRect);
      if (!hit) {
        handleNoHit();
      } else {
        cancelLeaveTimer();
        var payload = resolvePayload(hit.el);
        if (!payload.text) {
          handleNoHit();
        } else {
          if (!state.currentHit || state.currentHit.el !== hit.el) {
            if (state.currentHit) { hideBtn(); clearCurrentHit(); }
            state.currentHit = { el: hit.el, text: payload.text, type: payload.type, hash: payload.hash };
            freeze(hit.el);
            state.frozenRect = hit.rect;
            showBtn(hit.el, state.frozenRect);
          } else {
            state.currentHit.text = payload.text;
            state.currentHit.type = payload.type;
            state.currentHit.hash = payload.hash;
          }
          setDbg('hitText', payload.text);
          setDbg('hitType', payload.type);
          setDbg('hitSource', hit.source || '');
          setDbg('hitSelector', hit.selector || '');
          setDbg('hitRect', hit.rectText || '');
          setDbg('currentConnected', true);
        }
      }
    }

    if (state.currentHit && state.currentHit.el) {
      setDbg('currentConnected', isElementAlive(state.currentHit.el));
    }

    // 仅鼠标移动时继续循环，静止即停
    if (mouseDirty) {
      scheduleFrame();
    }
  }

  // ========= 初始化 =========
  setDbg('fullscreen', !!document.fullscreenElement);
  setDbg('cooldownMs', CONFIG.cooldownMs);
  setDbg('enableSendCooldown', CONFIG.enableSendCooldown);
  renderDebug();
  setInterval(function () {
    if (!document.hidden) ensureControlPanel();
  }, 2000);

  // 初始容器检查
  var container = findDmContainer();
  dmContainerCache = container;
  if (!container) {
    containerRect = null;
    setDbg('dmCount', 0);
    startContainerWaiter();
  }

  scheduleFrame();
  console.log('[DM+1] ' + (typeof __VERSION__ !== 'undefined' ? __VERSION__ : 'dev') + ' loaded');
})();
