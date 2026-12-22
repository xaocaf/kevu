import { h, ib, icon } from './dom';

export function pwField(id: string, placeholder: string, autocomplete: string): HTMLElement {
  const input = h('input', { class: 'field', id, type: 'password', placeholder, 'aria-label': placeholder, autocomplete, spellcheck: 'false', required: true });
  const toggle: HTMLButtonElement = ib('eye', 'Show password', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    toggle.setAttribute('data-tip', show ? 'Hide' : 'Show');
    toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
  }, 'ghost');
  toggle.setAttribute('data-tip', 'Show');
  return h('div', { class: 'pw-box' }, input, toggle);
}

/** Runs a one-shot animation class again, even when it is already set. */
export function replay(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
