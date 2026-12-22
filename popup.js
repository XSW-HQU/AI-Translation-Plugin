'use strict';

const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-flash',
  sourceLang: 'auto',
  targetLang: 'auto',
};

const elements = {
  baseUrl: document.getElementById('base-url'),
  apiKey: document.getElementById('api-key'),
  model: document.getElementById('model'),
  langGroup: document.getElementById('lang-group'),
  status: document.getElementById('status'),
  toggleKey: document.getElementById('toggle-key'),
  translate: document.getElementById('btn-translate'),
  summarize: document.getElementById('btn-summarize'),
  save: document.getElementById('btn-save'),
  test: document.getElementById('btn-test'),
  dashboard: document.getElementById('btn-dashboard'),
};

let currentLang = DEFAULT_SETTINGS.targetLang;

function setStatus(message, type = '') {
  elements.status.textContent = message;
  elements.status.className = 'status' + (type ? ' ' + type : '');
}

function collectSettings() {
  return {
    apiKey: elements.apiKey.value.trim(),
    baseUrl: elements.baseUrl.value.trim(),
    model: elements.model.value.trim(),
    targetLang: currentLang,
  };
}

function renderSettings(settings) {
  elements.apiKey.value = settings.apiKey || '';
  elements.baseUrl.value = settings.baseUrl || DEFAULT_SETTINGS.baseUrl;
  elements.model.value = settings.model || DEFAULT_SETTINGS.model;
  currentLang = settings.targetLang || 'auto';
  updateLangButtons();
}

function updateLangButtons() {
  elements.langGroup.querySelectorAll('.seg').forEach((button) => {
    button.classList.toggle('active', button.dataset.lang === currentLang);
  });
}

async function init() {
  const settings = await new Promise((resolve) => chrome.storage.sync.get(DEFAULT_SETTINGS, resolve));
  renderSettings({ ...DEFAULT_SETTINGS, ...settings });

  elements.langGroup.addEventListener('click', (event) => {
    const button = event.target.closest('.seg');
    if (!button) return;
    currentLang = button.dataset.lang;
    updateLangButtons();
    chrome.storage.sync.set({ targetLang: currentLang }, () => setStatus('翻译方向已保存', 'ok'));
  });

  elements.toggleKey.addEventListener('click', () => {
    const show = elements.apiKey.type === 'password';
    elements.apiKey.type = show ? 'text' : 'password';
    elements.toggleKey.textContent = show ? '隐藏' : '显示';
  });

  elements.save.addEventListener('click', () => {
    const settings = collectSettings();
    if (!settings.apiKey) return setStatus('请先填写 API Key', 'error');
    if (!settings.baseUrl) return setStatus('请先填写 Base URL', 'error');
    if (!settings.model) return setStatus('请先填写模型名称', 'error');
    chrome.storage.sync.set(settings, () => setStatus('设置已保存', 'ok'));
  });

  elements.test.addEventListener('click', async () => {
    setStatus('正在测试连接…');
    elements.test.disabled = true;
    try {
      const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'ai-check', payload: collectSettings() }, resolve);
      });
      if (response && response.ok) setStatus('连接成功：' + (response.preview || 'OK'), 'ok');
      else setStatus('连接失败：' + ((response && response.error) || '未知错误'), 'error');
    } catch (err) {
      setStatus('连接失败：' + err.message, 'error');
    } finally {
      elements.test.disabled = false;
    }
  });

  async function runOnPage(type, successMessage) {
    setStatus('正在执行…');
    try {
      const [tab] = await new Promise((resolve) => chrome.tabs.query({ active: true, currentWindow: true }, resolve));
      if (!tab || !tab.id) throw new Error('没有找到当前标签页');
      const response = await chrome.tabs.sendMessage(tab.id, { type });
      if (response && response.error) throw new Error(response.error);
      setStatus(successMessage, 'ok');
    } catch (err) {
      setStatus('执行失败：' + err.message + '（请确认页面已刷新）', 'error');
    }
  }

  elements.translate.addEventListener('click', () => runOnPage('toggle-page', '已向页面发送翻译指令'));
  elements.summarize.addEventListener('click', () => runOnPage('summarize', '已向页面发送总结指令'));
  elements.dashboard.addEventListener('click', () => chrome.runtime.openOptionsPage());
}

init();
