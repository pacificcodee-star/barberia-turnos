/* Onda en el texto y brillo al pasar el mouse por el botón de confirmar turno.
   From Uiverse.io by marcelodolza - https://uiverse.io/marcelodolza/fat-zebra-11
   MIT License, Copyright (c) marcelodolza (Marcelo Dolza) */
(function () {
  'use strict';

  var SELECTOR = '#btn-sacar';
  var SKIP = '.tq-no-fx';
  var LETTER = 'tq-letter';

  function shouldSkip(el) {
    if (!el || !el.closest) return true;
    if (el.closest(SKIP)) return true;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  }

  function splitButton(el) {
    if (shouldSkip(el)) return;
    var text = el.textContent || '';
    if (!text.trim()) { el.classList.add('tq-fx'); return; }
    if (el.tqFxText === text && el.querySelector('.' + LETTER)) return;
    el.tqFxText = text;
    el.classList.add('tq-fx');

    var index = 0;
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) nodes.push(node);
    nodes.forEach(function (textNode) {
      if (textNode.parentElement && textNode.parentElement.closest('svg')) return;
      var value = textNode.nodeValue;
      if (!value) return;
      var frag = document.createDocumentFragment();
      for (var i = 0; i < value.length; i++) {
        var ch = value[i];
        if (/\s/.test(ch)) { frag.appendChild(document.createTextNode(ch)); continue; }
        var span = document.createElement('span');
        span.className = LETTER;
        span.style.setProperty('--i', String(index));
        span.textContent = ch;
        frag.appendChild(span);
        index++;
      }
      textNode.parentNode.replaceChild(frag, textNode);
    });
  }

  function collect(root) {
    var list = [];
    if (root.nodeType === 1 && root.matches && root.matches(SELECTOR)) list.push(root);
    if (root.querySelectorAll) list.push.apply(list, root.querySelectorAll(SELECTOR));
    return list;
  }

  function splitAll(root) { collect(root || document.body).forEach(splitButton); }

  function ready() {
    splitAll(document.body);
    if (typeof MutationObserver === 'undefined') return;
    var pending = new Set();
    var scheduled = false;
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        var target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (!target || !target.closest) return;
        var btn = target.closest(SELECTOR);
        if (btn) pending.add(btn);
      });
      if (!pending.size || scheduled) return;
      scheduled = true;
      window.setTimeout(function () {
        scheduled = false;
        var list = Array.from(pending);
        pending.clear();
        list.forEach(splitButton);
      }, 0);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})();
