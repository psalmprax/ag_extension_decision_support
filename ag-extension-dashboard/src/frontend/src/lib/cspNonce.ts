/**
 * The page's style nonce. The web server writes a fresh one into a meta tag and into the
 * security policy on every page load; the policy refuses inline style elements without it.
 * None where no server adds one (the dev server, the mobile app), which have no such policy.
 */
export function cspNonce(): string | undefined {
  const value = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
  return value && /^[\w-]{16,}$/.test(value) ? value : undefined;
}

/** A style element the app writes itself, carrying the nonce so the policy applies it. */
export function nonceStyleElement(id: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.id = id;
  const nonce = cspNonce();
  if (nonce) style.setAttribute('nonce', nonce);
  return style;
}
