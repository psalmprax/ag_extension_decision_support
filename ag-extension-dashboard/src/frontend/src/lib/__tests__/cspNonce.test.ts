import { afterEach, describe, expect, it } from 'vitest';
import { cspNonce, nonceStyleElement } from '../cspNonce';

const setMeta = (content: string) => {
  const meta = document.createElement('meta');
  meta.name = 'csp-nonce';
  meta.content = content;
  document.head.appendChild(meta);
};

afterEach(() => {
  document.head.innerHTML = '';
});

describe('the page’s style nonce', () => {
  it('is read from the server’s meta tag, and ignored while it is still the placeholder', () => {
    expect(cspNonce()).toBeUndefined();
    setMeta('__CSP_NONCE__');
    expect(cspNonce()).toBeUndefined();
    document.head.innerHTML = '';
    setMeta('3f9a1c27b84e4d02a6f1e5c90b7d8e21');
    expect(cspNonce()).toBe('3f9a1c27b84e4d02a6f1e5c90b7d8e21');
  });

  it('goes on the style elements the app writes, and only when there is one', () => {
    expect(nonceStyleElement('theme-css-vars').hasAttribute('nonce')).toBe(false);
    setMeta('3f9a1c27b84e4d02a6f1e5c90b7d8e21');
    const style = nonceStyleElement('theme-css-vars');
    expect(style.id).toBe('theme-css-vars');
    expect(style.getAttribute('nonce')).toBe('3f9a1c27b84e4d02a6f1e5c90b7d8e21');
  });
});
