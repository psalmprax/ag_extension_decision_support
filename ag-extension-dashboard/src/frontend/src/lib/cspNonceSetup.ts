/**
 * Imported first in main.tsx, before any toast code: react-hot-toast styles toasts through
 * goober, which puts window.__nonce__ on its style element (it writes some of its rules as
 * soon as it is loaded).
 */
import { cspNonce } from './cspNonce';

(window as Window & { __nonce__?: string }).__nonce__ = cspNonce();
