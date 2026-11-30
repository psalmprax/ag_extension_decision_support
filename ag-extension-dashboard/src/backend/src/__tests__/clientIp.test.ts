import express from 'express';
import request from 'supertest';
import { isPrivateNetworkAddress, trustProxyFor } from '@/utils/clientIp';

// supertest connects from 127.0.0.1, standing in for a proxy on the server.
function ipSeen(hops: number, forwardedFor: string): Promise<string> {
    const app = express();
    app.set('trust proxy', trustProxyFor(hops));
    app.get('/ip', (req, res) => res.json({ ip: req.ip }));
    return request(app).get('/ip').set('X-Forwarded-For', forwardedFor).then(res => res.body.ip as string);
}

describe('client address behind our proxies', () => {
    it('takes the address Traefik reports', async () => {
        await expect(ipSeen(1, '203.0.113.7')).resolves.toBe('203.0.113.7');
    });

    it('looks past a second proxy on the Docker network (Traefik, then nginx)', async () => {
        // With a plain hop count of 1 this was Traefik's own address, 172.18.0.3.
        await expect(ipSeen(1, '203.0.113.7, 172.18.0.3')).resolves.toBe('203.0.113.7');
    });

    it('still finds the visitor when the hop count is set too low', async () => {
        await expect(ipSeen(0, '203.0.113.7')).resolves.toBe('203.0.113.7');
    });

    it('never believes entries further left than the first public address', async () => {
        await expect(ipSeen(1, '198.51.100.9, 203.0.113.7, 172.18.0.3')).resolves.toBe('203.0.113.7');
    });

    it('reports the internal address when no public one reached the app', async () => {
        await expect(ipSeen(1, '172.18.0.1')).resolves.toBe('172.18.0.1');
    });

    it('knows private network addresses from public ones', () => {
        for (const address of ['10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.1.5', '127.0.0.1', '169.254.1.1', '::1', 'fd12::1', 'fe80::1', '::ffff:172.18.0.2']) {
            expect(isPrivateNetworkAddress(address)).toBe(true);
        }
        for (const address of ['172.32.0.1', '8.8.8.8', '203.0.113.7', '2a01:4f8::1', '::ffff:8.8.8.8', 'not-an-address']) {
            expect(isPrivateNetworkAddress(address)).toBe(false);
        }
    });
});
