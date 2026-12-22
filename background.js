'use strict';

const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-flash',
  sourceLang: 'auto',
  targetLang: 'auto',
};

const HISTORY_LIMIT = 200;

function emptyStats() {
  return { totalPrompt: 0, totalCompletion: 0, totalTokens: 0, requests: 0, byDay: {} };
}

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

function getHistory() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ translationHistory: [] }, (items) => resolve(items.translationHistory || []));
  });
}

function getStats() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ tokenStats: emptyStats() }, (items) => resolve({ ...emptyStats(), ...(items.tokenStats || {}) }));
  });
}

async function recordUsage(usage, model) {
  if (!usage || !usage.totalTokens) return;
  const stats = await getStats();
  stats.totalPrompt += usage.promptTokens || 0;
  stats.totalCompletion += usage.completionTokens || 0;
  stats.totalTokens += usage.totalTokens || 0;
  stats.requests += 1;
  const day = new Date().toISOString().slice(0, 10);
  if (!stats.byDay[day]) stats.byDay[day] = { tokens: 0, requests: 0 };
  stats.byDay[day].tokens += usage.totalTokens || 0;
  stats.byDay[day].requests += 1;
  await chrome.storage.local.set({ tokenStats: stats });
}

async function addHistory(entry) {
  const history = await getHistory();
  history.unshift({
    id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
    timestamp: Date.now(),
    model: '',
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    ...entry,
  });
  await chrome.storage.local.set({ translationHistory: history.slice(0, HISTORY_LIMIT) });
}

function isDeepSeekModel(model) {
  return /deepseek/i.test(String(model || ''));
}

async function callOpenAI({ apiKey, baseUrl, model, messages, temperature = 0.2, maxTokens = 2048 }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('请先在插件设置中填写 API Key');
  if (!model) throw new Error('请先在插件设置中填写模型名称');

  const url = normalizeBaseUrl(baseUrl) + '/chat/completions';
  const baseBody = { model, messages, temperature, max_tokens: maxTokens, stream: false };

  // DeepSeek V4 默认开启思考模式，token 可能被 reasoning_content 耗尽导致正文为空。
  // 优先用官方参数关闭思考；若服务不支持该参数（400）则退回普通请求。
  const bodies = isDeepSeekModel(model)
    ? [{ ...baseBody, thinking: { type: 'disabled' } }, baseBody]
    : [baseBody];

  let lastError = null;
  for (const body of bodies) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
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
        const error = new Error(
          response.status === 401
            ? 'API Key 无效或已过期，请检查密钥：' + detail
            : response.status === 429
              ? '请求过于频繁或额度不足：' + detail
              : 'API 请求失败 (' + response.status + ')：' + detail
        );
        error.status = response.status;
        throw error;
      }

      let data;
      try {
        data = JSON.parse(raw);
      } catch (_) {
        throw new Error('API 返回格式错误: ' + raw.slice(0, 300));
      }

      const message = data && data.choices && data.choices[0] && data.choices[0].message;
      let content = message && message.content;
      if (typeof content !== 'string' || !content.trim()) {
        // 思考模式下正文可能在 reasoning_content 中，作为兜底使用
        if (message && typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) {
          content = message.reasoning_content;
        } else {
          lastError = new Error('API 返回内容为空（可能是 max_tokens 过小或模型仅输出思考内容）');
          continue;
        }
      }

      const usage = data.usage || {};
      return {
        content,
        usage: {
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
          totalTokens: usage.total_tokens || 0,
        },
      };
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('API 请求超时（90 秒）');
      if (err && err.status === 400 && body.thinking) {
        lastError = err;
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('API 请求失败');
}

function languageName(code) {
  if (code === 'zh') return 'Simplified Chinese';
  if (code === 'en') return 'English';
  return 'the source language';
}

function buildTranslatePrompt(texts, sourceLang, targetLang) {
  const source = sourceLang || 'auto';
  const target = targetLang || 'auto';

  let direction;
  if (target === 'auto' && source === 'auto') {
    direction = 'For each item, detect its language: translate Simplified Chinese into English, and English into Simplified Chinese. Other languages should be translated into Simplified Chinese.';
  } else if (target === 'auto') {
    direction = `For each item, if it is ${languageName(source)} translate it into the other language (Chinese <-> English); otherwise translate it into Simplified Chinese.`;
  } else if (source === 'auto') {
    direction = `Detect the language of each item and translate it into ${languageName(target)}.`;
  } else if (source === target) {
    direction = `Keep each item in ${languageName(target)} and polish its wording without changing the meaning.`;
  } else {
    direction = `Translate each item from ${languageName(source)} into ${languageName(target)}.`;
  }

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

  const sourceLang = payload.sourceLang !== undefined ? payload.sourceLang : settings.sourceLang;
  const targetLang = payload.targetLang !== undefined ? payload.targetLang : settings.targetLang;

  try {
    const { content, usage } = await callOpenAI({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages: [{ role: 'user', content: buildTranslatePrompt(texts, sourceLang, targetLang) }],
      temperature: 0.2,
      maxTokens: Math.min(8192, 1024 + texts.join('').length * 2),
    });
    const arr = parseJsonArray(content);
    const translations = texts.map((original, i) => (typeof arr[i] === 'string' ? arr[i] : original));

    await recordUsage(usage, settings.model);
    await addHistory({
      type: 'translate',
      sourceLang,
      targetLang,
      text: texts.join('\n').slice(0, 300),
      translated: translations.join('\n').slice(0, 300),
      model: settings.model,
      usage,
    });

    return { translations };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

async function handleSummarize(payload = {}) {
  const settings = payload.settings || await getSettings();
  const text = String(payload.text || '').slice(0, 20000);
  if (!text.trim()) return { error: '页面没有可总结的内容' };

  const targetLang = payload.targetLang !== undefined ? payload.targetLang : settings.targetLang;
  const language = targetLang === 'en' ? 'English' : 'Simplified Chinese';
  try {
    const { content, usage } = await callOpenAI({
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

    await recordUsage(usage, settings.model);
    await addHistory({
      type: 'summarize',
      sourceLang: 'auto',
      targetLang: targetLang === 'en' ? 'en' : 'zh',
      text: text.slice(0, 300),
      translated: content.slice(0, 300),
      model: settings.model,
      usage,
    });

    return { summary: content };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

async function handleCheck(payload = {}) {
  const settings = payload.settings || await getSettings();
  try {
    const { content, usage } = await callOpenAI({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      temperature: 0,
      maxTokens: 16,
    });
    await recordUsage(usage, settings.model);
    return { ok: true, preview: content.trim().slice(0, 100) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handlers = {
    'ai-translate': handleTranslate,
    'ai-summarize': handleSummarize,
    'ai-check': handleCheck,
    'get-history': async () => ({ history: await getHistory() }),
    'clear-history': async () => {
      await chrome.storage.local.set({ translationHistory: [] });
      return { ok: true };
    },
    'get-stats': async () => ({ stats: await getStats() }),
    'reset-stats': async () => {
      await chrome.storage.local.set({ tokenStats: emptyStats() });
      return { ok: true };
    },
    'save-settings': async (payload) => {
      await chrome.storage.sync.set(payload);
      return { ok: true };
    },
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
    { id: 'ai-open-dashboard', title: '打开管理面板', contexts: ['page'] },
  ].forEach((item) => chrome.contextMenus.create(item));
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'ai-open-dashboard') {
    chrome.runtime.openOptionsPage();
    return;
  }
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
