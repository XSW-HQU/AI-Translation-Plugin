'use strict';

const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  targetLang: 'auto',
};

function normalizeBaseUrl(input) {
  let url = String(input || '').trim().replace(/\/+$/, '');
  if (!url) throw new Error('请填写 Base URL');
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  url = url.replace(/\/chat\/completions$/i, '');
  return url;
}

function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
      resolve({ ...DEFAULT_SETTINGS, ...items });
    });
  });
}

async function callOpenAI({ apiKey, baseUrl, model, messages, temperature = 0.2, maxTokens = 2048 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('请先在插件设置中填写 API Key');
  if (!model) throw new Error('请先在插件设置中填写模型名称');

  const url = normalizeBaseUrl(baseUrl) + '/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
      }),
      signal: controller.signal,
    });

    const raw = await response.text();
    if (!response.ok) {
      let detail = raw.slice(0, 200);
      try {
        const parsed = JSON.parse(raw);
        detail = (parsed.error && parsed.error.message) || detail;
      } catch (_) {
        // keep raw text
      }
      if (response.status === 401) {
        throw new Error('API Key 无效或已过期，请检查密钥：' + detail);
      }
      if (response.status === 429) {
        throw new Error('请求过于频繁或额度不足：' + detail);
      }
      throw new Error('API 请求失败 (' + response.status + ')：' + detail);
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch (_) {
      throw new Error('API 返回格式错误: ' + raw.slice(0, 300));
    }

    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('API 返回内容为空: ' + JSON.stringify(data).slice(0, 300));
    }
    return content;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('API 请求超时（90 秒）');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function buildTranslatePrompt(texts, targetLang) {
  const direction = targetLang === 'auto'
    ? 'For each item, detect its language: translate Simplified Chinese into English, and English into Simplified Chinese. Other languages should be translated into Simplified Chinese.'
    : targetLang === 'zh'
      ? 'Translate every item into Simplified Chinese.'
      : 'Translate every item into natural English.';

  return [
    'You are a professional translator.',
    direction,
    'Preserve line breaks, punctuation, URLs, code identifiers, numbers and placeholders exactly.',
    'Do not add explanations, notes or extra text.',
    'Return ONLY a valid JSON array of strings, with exactly the same length and order as the input.',
    '',
    'Input: ' + JSON.stringify(texts),
    'Output:',
  ].join('\n');
}

function parseJsonArray(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item));
  } catch (_) {
    // fall through to bracket extraction
  }

  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed.map((item) => String(item));
    } catch (_) {
      // ignore
    }
  }
  throw new Error('无法解析翻译结果，请重试');
}

async function handleTranslate(payload = {}) {
  const settings = payload.settings || await getSettings();
  const texts = (payload.texts || []).map((item) => String(item));
  if (!texts.length) return { translations: [] };

  try {
    const raw = await callOpenAI({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages: [{ role: 'user', content: buildTranslatePrompt(texts, settings.targetLang) }],
      temperature: 0.2,
      maxTokens: Math.min(8192, 1024 + texts.join('').length * 2),
    });
    const arr = parseJsonArray(raw);
    return {
      translations: texts.map((original, i) => (typeof arr[i] === 'string' ? arr[i] : original)),
    };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

async function handleSummarize(payload = {}) {
  const settings = payload.settings || await getSettings();
  const text = String(payload.text || '').slice(0, 20000);
  if (!text.trim()) return { error: '页面没有可总结的内容' };

  const language = settings.targetLang === 'en' ? 'English' : 'Simplified Chinese';
  try {
    const summary = await callOpenAI({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages: [
        { role: 'system', content: `You are a skilled web content summarizer. Always answer in ${language}.` },
        {
          role: 'user',
          content:
            'Summarize the following web page content concisely with clear bullet points. ' +
            'Keep the key facts, numbers and conclusions. Output only the summary.\n\n---\n' +
            text +
            '\n---',
        },
      ],
      temperature: 0.3,
      maxTokens: 2048,
    });
    return { summary };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

async function handleCheck(payload = {}) {
  const settings = payload.settings || await getSettings();
  try {
    const raw = await callOpenAI({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      temperature: 0,
      maxTokens: 16,
    });
    return { ok: true, preview: raw.trim().slice(0, 100) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handlers = {
    'ai-translate': handleTranslate,
    'ai-summarize': handleSummarize,
    'ai-check': handleCheck,
  };
  const type = message && message.type;
  if (handlers[type]) {
    handlers[type](message.payload || message)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err && err.message ? err.message : String(err) }));
    return true;
  }
  if (type === 'get-settings') {
    getSettings().then(sendResponse);
    return true;
  }
  return false;
});

async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      return { error: '无法在当前页面运行，请刷新页面后重试' };
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  [
    { id: 'ai-translate-selection', title: 'AI 翻译选中文字', contexts: ['selection'] },
    { id: 'ai-translate-page', title: 'AI 翻译 / 还原整个页面', contexts: ['page'] },
    { id: 'ai-summarize-page', title: 'AI 总结当前网页', contexts: ['page'] },
  ].forEach((item) => chrome.contextMenus.create(item));
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'ai-translate-selection') {
    await sendToTab(tab.id, { type: 'translate-selection', text: info.selectionText || '' });
  } else if (info.menuItemId === 'ai-translate-page') {
    await sendToTab(tab.id, { type: 'toggle-page' });
  } else if (info.menuItemId === 'ai-summarize-page') {
    await sendToTab(tab.id, { type: 'summarize' });
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab || !tab.id) return;
  if (command === 'translate-page') await sendToTab(tab.id, { type: 'toggle-page' });
  if (command === 'summarize-page') await sendToTab(tab.id, { type: 'summarize' });
});
