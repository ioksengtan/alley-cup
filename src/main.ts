import './ui/styles.css';
import { getContent } from './domain/content';
import { detectStore } from './persistence/save_store';
import { App } from './ui/app';

function boot(): void {
  const params = new URLSearchParams(location.search);
  const content = getContent();
  const store = detectStore();
  const seed = params.get('seed') ?? `alley-${Date.now().toString(36)}`;
  new App(content, store, { seed, dev: params.has('dev') });
}

try {
  boot();
} catch (e) {
  document.body.innerHTML = `<div style="padding:24px;font:16px sans-serif"><h2>載入失敗</h2><pre style="white-space:pre-wrap">${String(
    e instanceof Error ? e.message : e,
  ).replace(/</g, '&lt;')}</pre></div>`;
  throw e;
}
