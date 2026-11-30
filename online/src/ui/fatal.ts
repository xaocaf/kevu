import { h, icon } from './dom';

/** Why this browser or page cannot run kevu, or null when it can. */
export function environmentProblem(): { title: string; text: string } | null {
  if (!window.isSecureContext) {
    return {
      title: 'This page isn’t secure',
      text: 'kevu encrypts everything in your browser, and browsers only allow that on a secure page. Open it from an https address, or from localhost. A file opened from disk, or an address like http://192.168.0.5, won’t work.',
    };
  }
  if (!window.crypto?.subtle) return { title: 'Encryption isn’t available', text: 'This browser doesn’t offer the Web Crypto API that kevu needs. Try an up-to-date Chrome, Firefox, Safari or Edge.' };
  if (!('indexedDB' in window)) return { title: 'Storage isn’t available', text: 'This browser blocks the storage kevu keeps your encrypted vault in. Turn off private browsing or allow site data, then reload.' };
  if (typeof WebAssembly !== 'object') return { title: 'WebAssembly isn’t available', text: 'kevu needs WebAssembly to derive your encryption key. Try an up-to-date browser.' };
  return null;
}

/** Replaces the page with a message. Used so a failure can never leave the screen empty. */
export function showFatal(title: string, text: string): void {
  const root = document.getElementById('app');
  if (!root) return;
  root.replaceChildren(h('div', { class: 'gate' },
    h('div', { class: 'gate-inner centered' },
      h('div', { class: 'gate-mark' }, icon('logo')),
      h('h1', { class: 'gate-title' }, title),
      h('p', { class: 'muted gate-text', role: 'alert' }, text))));
}
