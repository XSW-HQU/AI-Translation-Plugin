'use strict';

const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-flash',
  sourceLang: 'auto',
  targetLang: 'auto',
};

const $ = (id) => document.getElementById(id);

function send(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => resolve(response || {}));
  });
}

function setStatus(element, message, type = '') {
  element.textContent = message;
  element.className = 'status' + (type ? ' ' + type : '');
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function languageLabel(code) {
  if (code === 'zh') return '简体中文';
  if (code === 'en') return 'English';
  return '自动';
}

function directionText(source, target) {
  if (source === 'auto' && target === 'auto') return '自动检测语言，在中英之间互译';
  if (target === 'auto') return languageLabel(source) + ' → 自动互译（中英切换）';
  if (source === 'auto') return '自动检测源语言 → ' + languageLabel(target);
  if (source === target) return languageLabel(source) + ' → ' + languageLabel(target) + '（仅润色措辞）';
  return languageLabel(source) + ' → ' + languageLabel(target);
}

let historyCache = [];

function renderHistory(items) {
  const list = $('history-list');
  if (!items.length) {
    list.innerHTML = '<div class="empty-state">暂无记录</div>';
    return;
  }

  list.innerHTML = items.map((item) => {
    const time = new Date(item.timestamp).toLocaleString('zh-CN', { hour12: false });
    const typeLabel = item.type === 'summarize' ? '网页总结' : '翻译';
    const direction = directionText(item.sourceLang, item.targetLang);
    const tokens = item.usage || {};
    return `
      <div class="history-item">
        <div class="history-meta">
          <span class="history-type ${escapeHtml(item.type)}">${escapeHtml(typeLabel)}</span>
          <span class="history-time">${escapeHtml(time)}</span>
          <span class="history-dir">${escapeHtml(direction)}</span>
        </div>
        <div class="history-text">
          <div><span>原文</span><p>${escapeHtml(item.text)}</p></div>
          <div><span>结果</span><p>${escapeHtml(item.translated)}</p></div>
        </div>
        <div class="history-tokens">模型 ${escapeHtml(item.model || '-')} · 输入 ${tokens.promptTokens || 0} / 输出 ${tokens.completionTokens || 0} / 合计 ${tokens.totalTokens || 0} tokens</div>
      </div>`;
  }).join('');
}

function filterHistory() {
  const keyword = $('history-search').value.trim().toLowerCase();
  const filter = $('history-filter').value;
  const items = historyCache.filter((item) => {
    if (filter !== 'all' && item.type !== filter) return false;
    if (!keyword) return true;
    return (item.text || '').toLowerCase().includes(keyword) || (item.translated || '').toLowerCase().includes(keyword);
  });
  renderHistory(items);
}

async function loadHistory() {
  const response = await send('get-history');
  historyCache = response.history || [];
  filterHistory();
}

function renderStats(stats) {
  $('stat-requests').textContent = stats.requests || 0;
  $('stat-total').textContent = (stats.totalTokens || 0).toLocaleString();
  $('stat-prompt').textContent = (stats.totalPrompt || 0).toLocaleString();
  $('stat-completion').textContent = (stats.totalCompletion || 0).toLocaleString();

  const chart = $('usage-chart');
  const days = Object.keys(stats.byDay || {}).sort().reverse();
  if (!days.length) {
    chart.innerHTML = '<div class="empty-state">暂无数据</div>';
    return;
  }

  const max = Math.max.apply(null, days.map((day) => stats.byDay[day].tokens || 0)) || 1;
  chart.innerHTML = days.map((day) => {
    const entry = stats.byDay[day];
    const width = Math.max(3, Math.round(((entry.tokens || 0) / max) * 100));
    return `
      <div class="chart-row">
        <span class="chart-day">${escapeHtml(day)}</span>
        <div class="chart-bar-wrap"><div class="chart-bar" style="width:${width}%"></div></div>
        <span class="chart-value">${(entry.tokens || 0).toLocaleString()} · ${entry.requests || 0} 次</span>
      </div>`;
  }).join('');
}

async function loadStats() {
  const response = await send('get-stats');
  renderStats(response.stats || {});
}

async function init() {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((item) => item.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.remove('active'));
      button.classList.add('active');
      $('panel-' + button.dataset.tab).classList.add('active');
    });
  });

  const settings = await new Promise((resolve) => chrome.storage.sync.get(DEFAULT_SETTINGS, resolve));
  const current = { ...DEFAULT_SETTINGS, ...settings };

  $('base-url').value = current.baseUrl;
  $('api-key').value = current.apiKey;
  $('model').value = current.model;
  $('source-lang').value = current.sourceLang || 'auto';
  $('target-lang').value = current.targetLang || 'auto';
  $('lang-preview').textContent = directionText($('source-lang').value, $('target-lang').value);

  $('toggle-key').addEventListener('click', () => {
    const show = $('api-key').type === 'password';
    $('api-key').type = show ? 'text' : 'password';
    $('toggle-key').textContent = show ? '隐藏' : '显示';
  });

  async function saveSettings() {
    const values = {
      apiKey: $('api-key').value.trim(),
      baseUrl: $('base-url').value.trim(),
      model: $('model').value.trim(),
    };
    if (!values.apiKey) return setStatus($('config-status'), '请先填写 API Key', 'error');
    if (!values.baseUrl) return setStatus($('config-status'), '请先填写 Base URL', 'error');
    if (!values.model) return setStatus($('config-status'), '请先填写模型名称', 'error');
    const response = await send('save-settings', values);
    if (response.error) setStatus($('config-status'), '保存失败：' + response.error, 'error');
    else setStatus($('config-status'), '配置已保存', 'ok');
  }

  $('btn-save').addEventListener('click', saveSettings);

  $('btn-test').addEventListener('click', async () => {
    setStatus($('config-status'), '正在测试连接…');
    $('btn-test').disabled = true;
    try {
      const response = await send('ai-check', {
        apiKey: $('api-key').value.trim(),
        baseUrl: $('base-url').value.trim(),
        model: $('model').value.trim(),
      });
      if (response.ok) setStatus($('config-status'), '连接成功：' + (response.preview || 'OK'), 'ok');
      else setStatus($('config-status'), '连接失败：' + (response.error || '未知错误'), 'error');
    } catch (err) {
      setStatus($('config-status'), '连接失败：' + err.message, 'error');
    } finally {
      $('btn-test').disabled = false;
    }
  });

  function updatePreview() {
    $('lang-preview').textContent = directionText($('source-lang').value, $('target-lang').value);
  }
  $('source-lang').addEventListener('change', updatePreview);
  $('target-lang').addEventListener('change', updatePreview);

  $('btn-save-lang').addEventListener('click', async () => {
    const values = { sourceLang: $('source-lang').value, targetLang: $('target-lang').value };
    const response = await send('save-settings', values);
    if (response.error) setStatus($('lang-status'), '保存失败：' + response.error, 'error');
    else setStatus($('lang-status'), '语言设置已保存：' + directionText(values.sourceLang, values.targetLang), 'ok');
  });

  $('history-search').addEventListener('input', filterHistory);
  $('history-filter').addEventListener('change', filterHistory);
  $('btn-clear-history').addEventListener('click', async () => {
    if (!window.confirm('确定清空全部翻译历史吗？')) return;
    await send('clear-history');
    await loadHistory();
  });

  $('btn-reset-stats').addEventListener('click', async () => {
    if (!window.confirm('确定重置全部 Token 统计吗？')) return;
    await send('reset-stats');
    await loadStats();
  });

  $('btn-open-popup').addEventListener('click', async () => {
    try {
      await chrome.action.openPopup();
    } catch (err) {
      window.alert('请点击浏览器工具栏中的插件图标打开快捷面板。');
    }
  });

  await loadHistory();
  await loadStats();
}

init();
