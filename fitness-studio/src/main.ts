import './ui/styles.css';
import { validateMap } from './domain/content';
import { detectStore } from './persistence/save_store';
import { App } from './ui/app';

try {
  const errs = validateMap();
  if (errs.length) throw new Error(errs.join('；'));
  const params = new URLSearchParams(location.search);
  new App(detectStore(), params.get('seed') ?? `up-${Date.now().toString(36)}`);
} catch (e) {
  const pre = document.createElement('p');
  pre.style.cssText = 'color:#fff8ea;padding:24px;font:16px sans-serif';
  pre.textContent = `遊戲沒有載入成功：${e instanceof Error ? e.message : String(e)}`;
  document.body.replaceChildren(pre);
  throw e;
}
