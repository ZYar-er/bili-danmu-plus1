import { state } from '../state.js';
import { setDbg } from '../ui/debug-panel.js';
import { emojiHashFromSrc } from '../core/emoji.js';
import { canSend } from './cooldown.js';

var _pendingEmojiTimer = 0;
var _pendingClickTimer = 0;

function queryScope(selector) {
  var scope = document.fullscreenElement || document;
  var el = scope.querySelector(selector);
  if (el) return el;
  return document.querySelector(selector);
}

function findPanelButton() {
  return queryScope('.emoticons-panel[title="表情包"]')
    || queryScope('.icon-right-part .emoticons-panel')
    || queryScope('.emoticons-panel');
}

function panelOpen() {
  return !!queryScope('.emoticons-pane, .emoticon-item');
}

function findEmoticonItem(hash) {
  var scope = document.fullscreenElement || document;
  var items = scope.querySelectorAll('.emoticon-item');
  if (!items.length) items = document.querySelectorAll('.emoticon-item');
  var target = String(hash || '').toLowerCase();
  for (var i = 0; i < items.length; i++) {
    var img = items[i].querySelector('img');
    var src = img && (img.getAttribute('src') || img.src) || '';
    var itemHash = emojiHashFromSrc(src);
    if (itemHash && itemHash.toLowerCase() === target) return items[i];
  }
  return null;
}

function activateEmoticonTab(item) {
  var pane = item.closest ? item.closest('.img-pane') : null;
  if (!pane || !pane.parentNode) return;
  var panes = Array.prototype.filter.call(pane.parentNode.children, function (el) {
    return el.classList && el.classList.contains('img-pane');
  });
  var idx = -1;
  for (var i = 0; i < panes.length; i++) {
    if (panes[i] === pane) { idx = i; break; }
  }
  if (idx < 0) return;
  var tab = pane.parentNode.querySelectorAll('.tab-pane-item')[idx];
  if (tab && !tab.classList.contains('active')) tab.click();
}

export function sendSpecialEmoji(hash) {
  var now = Date.now();
  if (!canSend(now)) { setDbg('lastErr', 'cooldown'); return false; }
  state.lastSendAt = now;

  if (_pendingEmojiTimer) { clearInterval(_pendingEmojiTimer); _pendingEmojiTimer = 0; }
  if (_pendingClickTimer) { clearTimeout(_pendingClickTimer); _pendingClickTimer = 0; }

  var btn = findPanelButton();
  var item = findEmoticonItem(hash);
  if (!item && btn && !panelOpen()) btn.click();
  else if (item) activateEmoticonTab(item);

  var tries = 0;
  _pendingEmojiTimer = setInterval(function () {
    tries++;
    var found = findEmoticonItem(hash);
    if (found) {
      clearInterval(_pendingEmojiTimer);
      _pendingEmojiTimer = 0;
      activateEmoticonTab(found);
      _pendingClickTimer = setTimeout(function () {
        _pendingClickTimer = 0;
        var ready = findEmoticonItem(hash);
        if (ready) {
          ready.click();
          setDbg('lastErr', '');
          setDbg('lastSend', 'emoji:' + hash);
        } else {
          setDbg('lastErr', 'special_emoji_not_found');
        }
      }, 60);
      return;
    }
    if (!panelOpen() && btn && tries < 3) btn.click();
    if (tries >= 10) {
      clearInterval(_pendingEmojiTimer);
      _pendingEmojiTimer = 0;
      setDbg('lastErr', 'special_emoji_not_found');
    }
  }, 150);
  return true;
}
