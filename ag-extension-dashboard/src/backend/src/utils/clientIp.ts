import { BlockList, isIPv4, isIPv6 } from 'node:net';
import type { Request } from 'express';

/**
 * The caller's address as our proxies report it. `req.ip` applies the `trust proxy` rule set
 * in app.ts (trustProxyFor); the raw X-Forwarded-For header is whatever the client chose to
 * send, so login history and sessions never read it directly.
 */
export function clientIpOf(req: Request): string | null {
    return req.ip || null;
}

// Where our own proxies live (Docker's networks, the host itself): never a visitor's address.
const PRIVATE_NETWORKS = new BlockList();
PRIVATE_NETWORKS.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_NETWORKS.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_NETWORKS.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_NETWORKS.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_NETWORKS.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_NETWORKS.addAddress('::1', 'ipv6');
PRIVATE_NETWORKS.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETWORKS.addSubnet('fe80::', 10, 'ipv6');

export function isPrivateNetworkAddress(address: string): boolean {
    const plain = address.startsWith('::ffff:') && isIPv4(address.slice(7)) ? address.slice(7) : address;
    if (isIPv4(plain)) return PRIVATE_NETWORKS.check(plain, 'ipv4');
    if (isIPv6(plain)) return PRIVATE_NETWORKS.check(plain, 'ipv6');
    return false;
}

/**
 * The `trust proxy` rule: look past the configured number of hops (TRUST_PROXY_HOPS) and past
 * any hop on a private network, where Traefik and the frontend's nginx run. `req.ip` is then the
 * first public address from the right of X-Forwarded-For, so a hop count that is set wrong or an
 * extra proxy in the path no longer turns every visitor into a proxy's internal address.
 * Entries further left are never reached, and Traefik drops any X-Forwarded-For a client sends
 * itself (its default; docker-compose.prod.yml trusts no forwarded headers).
 */
export function trustProxyFor(hops: number): (address: string, hop: number) => boolean {
    return (address, hop) => hop < hops || isPrivateNetworkAddress(address);
}
