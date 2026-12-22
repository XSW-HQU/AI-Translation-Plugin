'use strict';

(() => {
  if (window.__aiTranslatorLoaded) return;
  window.__aiTranslatorLoaded = true;

  const STYLE_ID = 'ai-translator-injected-styles';
  const DEFAULT_SETTINGS = {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
    sourceLang: 'auto',
    targetLang: 'auto',
  };

  const state = {
    translated: false,
    originals: new Map(),
    bubble: null,
    panel: null,
    toast: null,
    busy: false,
  };

  const CSS = `
    .ai-tr-bubble, .ai-tr-panel, .ai-tr-toast {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Microsoft YaHei", sans-serif;
      color: #1f2937;
      box-sizing: border-box;
    }
    .ai-tr-bubble *, .ai-tr-panel *, .ai-tr-toast * { box-sizing: border-box; }
    .ai-tr-bubble {
      position: fixed; z-index: 2147483647; width: 340px; max-width: calc(100vw - 16px);
      background: #fff; border: 1px solid #e5e7eb; border-radius: 14px;
      box-shadow: 0 14px 45px rgba(15, 23, 42, .22); overflow: hidden;
    }
    .ai-tr-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: 9px 12px; background: linear-gradient(135deg, #4f46e5, #7c3aed); color: #fff;
      font-size: 12px; font-weight: 600; letter-spacing: .02em;
    }
    .ai-tr-head-actions { display: flex; gap: 6px; }
    .ai-tr-icon-btn {
      border: 0; background: rgba(255,255,255,.18); color: #fff; cursor: pointer;
      width: 22px; height: 22px; border-radius: 6px; font-size: 12px; line-height: 22px;
      display: inline-flex; align-items: center; justify-content: center; padding: 0;
    }
    .ai-tr-icon-btn:hover { background: rgba(255,255,255,.32); }
    .ai-tr-body {
      padding: 12px 14px; font-size: 14px; line-height: 1.65; white-space: pre-wrap;
      word-break: break-word; max-height: 320px; overflow: auto; min-height: 44px;
    }
    .ai-tr-body.ai-tr-muted { color: #6b7280; }
    .ai-tr-panel {
      position: fixed; z-index: 2147483647; right: 20px; top: 20px; width: 400px;
      max-width: calc(100vw - 32px); max-height: calc(100vh - 40px);
      background: #fff; border: 1px solid #e5e7eb; border-radius: 16px;
      box-shadow: 0 20px 60px rgba(15, 23, 42, .25); overflow: hidden; display: flex; flex-direction: column;
    }
    .ai-tr-panel .ai-tr-body { max-height: none; flex: 1; overflow: auto; }
    .ai-tr-toast {
      position: fixed; z-index: 2147483647; left: 50%; bottom: 28px; transform: translateX(-50%);
      background: rgba(17, 24, 39, .92); color: #fff; padding: 10px 18px; border-radius: 999px;
      font-size: 13px; box-shadow: 0 8px 30px rgba(0,0,0,.2); max-width: 80vw;
      text-align: center; pointer-events: none;
    }
    .ai-tr-toast.ai-tr-error { background: rgba(153, 27, 27, .94); }
  `;

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function getSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => resolve({ ...DEFAULT_SETTINGS, ...items }));
    });
  }

  function sendToBackground(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(response || {});
      });
    });
  }

  function markIgnored(element) {
    element.setAttribute('data-ai-translate-ignore', '1');
    return element;
  }

  function removeToast() {
    if (state.toast) {
      state.toast.remove();
      state.toast = null;
    }
  }

  function showToast(message, isError = false) {
    removeToast();
    const toast = markIgnored(document.createElement('div'));
    toast.className = 'ai-tr-toast' + (isError ? ' ai-tr-error' : '');
    toast.textContent = message;
    document.body.appendChild(toast);
    state.toast = toast;
    setTimeout(removeToast, 3200);
  }

  function makeHeader(title, onClose, onCopy) {
    const header = markIgnored(document.createElement('div'));
    header.className = 'ai-tr-head';
    const label = document.createElement('span');
    label.textContent = title;
    const actions = markIgnored(document.createElement('div'));
    actions.className = 'ai-tr-head-actions';

    if (onCopy) {
      const copy = markIgnored(document.createElement('button'));
      copy.className = 'ai-tr-icon-btn';
      copy.title = '复制结果';
      copy.textContent = '⧉';
      copy.addEventListener('click', (event) => {
        event.stopPropagation();
        navigator.clipboard.writeText(onCopy()).then(() => showToast('已复制到剪贴板')).catch(() => showToast('复制失败', true));
      });
      actions.appendChild(copy);
    }

    const close = markIgnored(document.createElement('button'));
    close.className = 'ai-tr-icon-btn';
    close.title = '关闭';
    close.textContent = '×';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      onClose();
    });
    actions.appendChild(close);
    header.appendChild(label);
    header.appendChild(actions);
    return header;
  }

  function positionBubble(x, y) {
    const bubble = state.bubble;
    if (!bubble) return;
    const width = bubble.offsetWidth || 340;
    const height = bubble.offsetHeight || 180;
    let left = x + 14;
    if (left + width > window.innerWidth - 8) left = x - width - 14;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    let top = y + 18;
    if (top + height > window.innerHeight - 8) top = Math.max(8, y - height - 14);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
  }

  function closeBubble() {
    if (state.bubble) {
      state.bubble.remove();
      state.bubble = null;
    }
  }

  function showSelectionBubble(text, x, y) {
    closeBubble();
    const bubble = markIgnored(document.createElement('div'));
    bubble.className = 'ai-tr-bubble';

    const content = markIgnored(document.createElement('div'));
    content.className = 'ai-tr-body ai-tr-muted';
    content.textContent = '翻译中…';

    const getText = () => (content.textContent === '翻译中…' ? '' : content.textContent);
    bubble.appendChild(makeHeader('AI 划词翻译', closeBubble, getText));
    bubble.appendChild(content);
    document.body.appendChild(bubble);
    state.bubble = bubble;
    positionBubble(x, y);
    translateSelection(text, content);
  }

  async function translateSelection(text, content) {
    try {
      const settings = await getSettings();
      const response = await sendToBackground({
        type: 'ai-translate',
        texts: [text],
        targetLang: settings.targetLang,
      });
      if (response.error) throw new Error(response.error);
      content.classList.remove('ai-tr-muted');
      content.textContent = response.translations && response.translations[0] ? response.translations[0] : '翻译结果为空';
    } catch (err) {
      content.classList.remove('ai-tr-muted');
      content.textContent = '翻译失败：' + (err.message || String(err));
    }
  }

  function closePanel() {
    if (state.panel) {
      state.panel.remove();
      state.panel = null;
    }
  }

  function makePanel(title) {
    closePanel();
    const panel = markIgnored(document.createElement('div'));
    panel.className = 'ai-tr-panel';
    const content = markIgnored(document.createElement('div'));
    content.className = 'ai-tr-body ai-tr-muted';
    content.textContent = '正在处理…';
    panel.appendChild(makeHeader(title, closePanel, () => content.textContent));
    panel.appendChild(content);
    document.body.appendChild(panel);
    state.panel = panel;
    return content;
  }

  function extractMainText() {
    const root = document.querySelector('article, main, [role="main"]') || document.body;
    let text = root && (root.innerText || root.textContent) || '';
    text = text.replace(/\n{3,}/g, '\n\n').trim();
    return text.slice(0, 15000);
  }

  async function summarizePage() {
    if (state.panel) {
      closePanel();
      return;
    }
    const content = makePanel('AI 网页总结');
    try {
      const settings = await getSettings();
      const text = extractMainText();
      if (!text) throw new Error('页面没有可总结的文本');
      const response = await sendToBackground({
        type: 'ai-summarize',
        text,
        targetLang: settings.targetLang,
      });
      if (response.error) throw new Error(response.error);
      content.classList.remove('ai-tr-muted');
      content.textContent = response.summary || '总结结果为空';
    } catch (err) {
      content.classList.remove('ai-tr-muted');
      content.textContent = '总结失败：' + (err.message || String(err));
    }
  }

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'INPUT', 'SELECT',
    'OPTION', 'SVG', 'IFRAME', 'CANVAS', 'BR', 'HR', 'VIDEO', 'AUDIO',
  ]);

  function collectTextElements() {
    const result = [];
    const nodes = document.querySelectorAll('body *');
    for (const element of nodes) {
      if (SKIP_TAGS.has(element.tagName)) continue;
      if (element.closest('script, style, noscript, code, pre, textarea, svg, iframe, canvas, [data-ai-translate-ignore]')) continue;
      if (element.children.length > 0) continue;
      if (element.dataset && element.dataset.aiTranslated === '1') continue;
      const text = element.textContent.trim();
      if (text.length < 2 || text.length > 1500) continue;
      const letters = (text.match(/[\u4e00-\u9fa5a-zA-Z]/g) || []).length;
      if (letters < 2) continue;
      result.push(element);
    }
    return result;
  }

  function makeBatches(elements, maxCount = 20, maxChars = 6000) {
    const batches = [];
    let current = [];
    let chars = 0;
    for (const element of elements) {
      const length = element.textContent.trim().length;
      if (current.length && (current.length >= maxCount || chars + length > maxChars)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(element);
      chars += length;
    }
    if (current.length) batches.push(current);
    return batches;
  }

  function restorePage() {
    for (const [element, original] of state.originals) {
      element.textContent = original;
      delete element.dataset.aiTranslated;
    }
    state.originals.clear();
    state.translated = false;
    showToast('已还原原文');
  }

  async function toggleFullPage() {
    if (state.busy) return;
    if (state.translated) {
      restorePage();
      return;
    }

    const elements = collectTextElements();
    if (!elements.length) {
      showToast('页面没有可翻译的文本', true);
      return;
    }

    state.busy = true;
    const settings = await getSettings();
    const batches = makeBatches(elements);
    showToast(`正在翻译页面（共 ${elements.length} 段，${batches.length} 批）…`);

    try {
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const texts = batch.map((element) => element.textContent.trim());
        const response = await sendToBackground({
          type: 'ai-translate',
          texts,
          targetLang: settings.targetLang,
        });
        if (response.error) throw new Error(response.error);
        batch.forEach((element, index) => {
          state.originals.set(element, element.textContent);
          element.textContent = response.translations[index] || texts[index];
          element.dataset.aiTranslated = '1';
        });
        showToast(`翻译中… ${i + 1}/${batches.length}`);
      }
      state.translated = true;
      showToast('翻译完成，再次点击可还原原文');
    } catch (err) {
      restorePage();
      showToast('翻译失败：' + (err.message || String(err)), true);
    } finally {
      state.busy = false;
    }
  }

  document.addEventListener('mouseup', (event) => {
    if (event.button !== 0) return;
    setTimeout(() => {
      const selection = window.getSelection();
      const text = selection ? selection.toString().trim() : '';
      if (!text) return;
      if (text.length < 2 || text.length > 1000) return;
      if (state.bubble && state.bubble.contains(selection.anchorNode)) return;
      if (state.panel && state.panel.contains(selection.anchorNode)) return;
      showSelectionBubble(text, event.clientX, event.clientY);
    }, 10);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const type = message && message.type;
    if (type === 'toggle-page') {
      toggleFullPage();
      sendResponse({ ok: true });
    } else if (type === 'summarize') {
      summarizePage();
      sendResponse({ ok: true });
    } else if (type === 'translate-selection') {
      const text = String(message.text || '').trim();
      if (text) {
        showSelectionBubble(text, window.innerWidth / 2 - 170, 80);
        sendResponse({ ok: true });
      } else {
        sendResponse({ error: '没有选中文字' });
      }
    } else if (type === 'ping') {
      sendResponse({ ok: true });
    } else {
      return false;
    }
    return true;
  });

  injectStyles();
})();
