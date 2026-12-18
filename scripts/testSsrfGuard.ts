/**
 * Automated SSRF guard & DOI validation verification suite for Papyr.
 * Run with: npm run test:ssrf
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  assertSafePublicUrl,
  buildDoiUrl,
  createGuardedLookup,
  isBlockedIp,
  isBlockedIPv4,
  isBlockedIPv6,
  isNonStandardPortAllowed,
  MAX_DOI_LENGTH,
  normalizeDoi,
  validatePublicUrlSyntax,
} from '../server/ssrfGuard.ts';
import { safeFetch } from '../server/scraper.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.stack || err.message : err);
  }
}

async function main(): Promise<void> {
  console.log('\nRunning Papyr SSRF Guard & DOI Security Tests...\n');

  const savedPortEnv = process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;

  try {
    await test('blocks private, loopback, metadata, CGNAT, benchmarking, test-net, and reserved IPv4 ranges', () => {
      const blocked = [
        '0.0.0.0',
        '0.1.2.3',
        '10.0.0.1',
        '10.255.255.254',
        '100.64.0.1',
        '100.127.255.254',
        '127.0.0.1',
        '127.255.255.254',
        '169.254.169.254',
        '172.16.0.1',
        '172.31.255.254',
        '192.0.0.1',
        '192.0.2.1',
        '192.168.0.1',
        '198.18.0.1',
        '198.19.255.254',
        '198.51.100.1',
        '203.0.113.1',
        '224.0.0.1',
        '240.0.0.1',
        '255.255.255.255',
        '999.1.1.1',
        'not-an-ip',
      ];
      for (const ip of blocked) {
        assert.equal(isBlockedIPv4(ip), true, `Expected IPv4 ${ip} to be blocked`);
      }

      const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '198.20.0.1', '100.128.0.1'];
      for (const ip of allowed) {
        assert.equal(isBlockedIPv4(ip), false, `Expected public IPv4 ${ip} to be allowed`);
      }
    });

    await test('blocks loopback, ULA, link-local, site-local, multicast, hex IPv4-mapped, NAT64, and 6to4 IPv6', () => {
      const blocked = [
        '::',
        '::1',
        '[::1]',
        '::127.0.0.1',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '::ffff:10.0.0.1',
        '64:ff9b::169.254.169.254',
        '64:ff9b::a9fe:a9fe',
        '64:ff9b:1::1',
        '2002:7f00:1::',
        '2002:a9fe:a9fe::1',
        '100::1',
        '2001:db8::1',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%eth0',
        'fec0::1',
        'ff02::1',
        'not-ipv6',
      ];
      for (const ip of blocked) {
        assert.equal(isBlockedIPv6(ip), true, `Expected IPv6 ${ip} to be blocked`);
      }

      const allowed = [
        '2606:2800:220:1:248:1893:25c8:1946',
        '2001:4860:4860::8888',
        '::ffff:93.184.216.34',
        '64:ff9b::93.184.216.34',
        '2002:5db8:d822::1',
      ];
      for (const ip of allowed) {
        assert.equal(isBlockedIPv6(ip), false, `Expected public IPv6 ${ip} to be allowed`);
      }
    });

    await test('blocks forbidden hosts, schemes, embedded credentials, and private literal URLs', () => {
      delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
      const blockedUrls = [
        'http://localhost/admin',
        'http://sub.localhost/admin',
        'http://service.internal/metrics',
        'http://printer.local/',
        'http://metadata.google.internal/computeMetadata/v1/',
        'file:///etc/passwd',
        'ftp://example.com/paper.pdf',
        'http://user:pass@example.com/paper.pdf',
        'https://user@example.com/paper.pdf',
        'http://127.0.0.1/',
        'http://10.0.0.1/',
        'http://169.254.169.254/latest/meta-data/',
        'http://198.18.0.1/',
        'http://[::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://[::ffff:7f00:1]/',
        'http://[64:ff9b::a9fe:a9fe]/',
        'http://[2002:7f00:1::]/',
        'http://[fe80::1]/',
        'http://0.0.0.0/',
      ];
      for (const u of blockedUrls) {
        assert.throws(() => validatePublicUrlSyntax(u), `Expected ${u} to be rejected`);
      }
    });

    await test('accepts valid public article URLs syntactically without network calls', () => {
      delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
      const allowed = [
        'https://doi.org/10.1000/xyz',
        'https://arxiv.org/abs/1706.03762',
        'https://example.com:443/paper.pdf',
        'http://example.com:80/paper.html',
      ];
      for (const u of allowed) {
        const parsed = validatePublicUrlSyntax(u);
        assert.ok(parsed instanceof URL);
      }
    });

    await test('enforces outbound port lock by default and honors PAPYR_ALLOW_NONSTANDARD_PORTS=true while keeping private IPs blocked', () => {
      delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
      assert.equal(isNonStandardPortAllowed(), false);

      assert.throws(
        () => validatePublicUrlSyntax('https://example.com:8080/paper.pdf'),
        /PAPYR_ALLOW_NONSTANDARD_PORTS/
      );

      // Standard ports explicitly written are normalized by WHATWG URL and always allowed
      assert.equal(validatePublicUrlSyntax('https://example.com:443/paper.pdf').port, '');
      assert.equal(validatePublicUrlSyntax('http://example.com:80/paper.pdf').port, '');

      // Advanced override: unlocks non-standard ports on public hosts only
      process.env.PAPYR_ALLOW_NONSTANDARD_PORTS = 'true';
      assert.equal(isNonStandardPortAllowed(), true);
      assert.equal(validatePublicUrlSyntax('https://example.com:8080/paper.pdf').port, '8080');

      // Private/loopback/metadata hosts MUST stay blocked even with the lock disabled
      for (const blocked of [
        'http://127.0.0.1:8080/',
        'http://[::1]:8080/',
        'http://169.254.169.254:8080/',
        'http://localhost:8080/',
        'http://10.0.0.5:8080/',
      ]) {
        assert.throws(
          () => validatePublicUrlSyntax(blocked),
          `Expected ${blocked} to stay blocked when PAPYR_ALLOW_NONSTANDARD_PORTS=true`
        );
      }

      delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
    });

    await test('createGuardedLookup blocks DNS rebinding to private IPs with EADDRNOTAVAIL', async () => {
      const rebindingLookup = createGuardedLookup((_host, _opts, cb) => {
        cb(null, [{ address: '127.0.0.1', family: 4 }]);
      });

      await new Promise<void>((resolve, reject) => {
        rebindingLookup('rebind.attacker.test', {}, (err) => {
          try {
            assert.ok(err, 'Expected error when DNS resolves to 127.0.0.1');
            assert.equal(err.code, 'EADDRNOTAVAIL');
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });

      const mixedLookup = createGuardedLookup((_host, _opts, cb) => {
        cb(null, [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ]);
      });

      await new Promise<void>((resolve, reject) => {
        mixedLookup('mixed.attacker.test', { all: true }, (err) => {
          try {
            assert.ok(err, 'Expected error when any DNS record is private/metadata');
            assert.equal(err.code, 'EADDRNOTAVAIL');
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });

      const publicLookup = createGuardedLookup((_host, _opts, cb) => {
        cb(null, [{ address: '93.184.216.34', family: 4 }]);
      });

      await new Promise<void>((resolve, reject) => {
        publicLookup('example.com', {}, (err, addr, family) => {
          try {
            assert.equal(err, null);
            assert.equal(addr, '93.184.216.34');
            assert.equal(family, 4);
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });
    });

    await test('assertSafePublicUrl rejects domains whose DNS resolves to private IPs', async () => {
      await assert.rejects(
        () => assertSafePublicUrl('https://internal-alias.test/doc', async () => [{ address: '10.0.0.42', family: 4 }]),
        /interno não permitido/
      );

      const ok = await assertSafePublicUrl('https://public-paper.test/doc', async () => [
        { address: '93.184.216.34', family: 4 },
      ]);
      assert.equal(ok.hostname, 'public-paper.test');
    });

    await test('safeFetch rejects loopback server and redirect targets pointing to 127.0.0.1', async () => {
      let receivedRequests = 0;
      const server = http.createServer((_req, res) => {
        receivedRequests++;
        res.statusCode = 302;
        res.setHeader('Location', 'http://127.0.0.1/secret');
        res.end();
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const localUrl = `http://127.0.0.1:${addr.port}/start`;

      try {
        process.env.PAPYR_ALLOW_NONSTANDARD_PORTS = 'true';
        await assert.rejects(() => safeFetch(localUrl), /bloqueado|não permitido/);
        assert.equal(receivedRequests, 0, 'Loopback server must never be contacted');

        // Redirect hop resolved against a public base URL pointing to 127.0.0.1 must also be blocked
        const redirectTarget = new URL('http://127.0.0.1/secret', 'https://example.com/paper').toString();
        await assert.rejects(() => assertSafePublicUrl(redirectTarget), /bloqueado|não permitido/);
      } finally {
        delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    await test('normalizeDoi and buildDoiUrl enforce strict DOI syntax and constant doi.org host', () => {
      assert.equal(normalizeDoi('doi:10.1234/abc'), '10.1234/abc');
      assert.equal(normalizeDoi('https://dx.doi.org/10.1234/abc'), '10.1234/abc');
      assert.equal(normalizeDoi('https://doi.org/10.48550/arXiv.1706.03762'), '10.48550/arXiv.1706.03762');

      const invalidDois = [
        '',
        'evil.com',
        '10.1/x',
        '10.1234/with space',
        '10.1234/../etc/passwd',
        '10.1234/foo@evil.com',
        '10.1234/foo\\bar',
        `10.1234/${'a'.repeat(MAX_DOI_LENGTH)}`,
      ];
      for (const bad of invalidDois) {
        assert.equal(normalizeDoi(bad), '', `Expected invalid DOI "${bad}" to normalize to empty`);
        assert.equal(buildDoiUrl(bad), null, `Expected invalid DOI "${bad}" to produce null URL`);
      }

      const built = buildDoiUrl('doi:10.48550/arXiv.1706.03762');
      assert.equal(built, 'https://doi.org/10.48550/arXiv.1706.03762');
      assert.equal(new URL(built!).hostname, 'doi.org');
      assert.equal(isBlockedIp('93.184.216.34'), false);
    });
  } finally {
    if (savedPortEnv === undefined) {
      delete process.env.PAPYR_ALLOW_NONSTANDARD_PORTS;
    } else {
      process.env.PAPYR_ALLOW_NONSTANDARD_PORTS = savedPortEnv;
    }
  }

  console.log(`\nSSRF Guard tests finished: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
