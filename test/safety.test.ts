import { describe, expect, it } from 'vitest';
import { assertPublicUrl, isPrivateAddress, readCapped, withDeadline } from '../server/util';
import { safeSuggestion } from '../server/suggest';

describe('address guard (image proxy, crawler, quality probe)', () => {
  it('refuses every spelling of loopback, private and metadata addresses', () => {
    for (const ip of [
      '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
      '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1',
      // IPv4-mapped IPv6, both the dotted and the hex spelling (the URL parser produces the latter)
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:101',
      // NAT64 and 6to4 can carry a private IPv4 inside
      '64:ff9b::7f00:1', '2002:7f00:1::',
      'not-an-ip',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it('lets public addresses through', () => {
    for (const ip of ['8.8.8.8', '151.101.1.140', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('rejects private IP literals in URLs, however they are written', async () => {
    for (const u of [
      'http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]:7000/', 'http://[::ffff:7f00:1]/',
      'http://[::ffff:a9fe:a9fe]/latest/meta-data', 'http://2130706433/', 'http://0x7f.1/', 'http://localhost/',
      'http://foo.internal/', 'file:///etc/passwd', 'http://user:pw@example.com/',
    ]) {
      await expect(assertPublicUrl(u), u).rejects.toThrow(/blocked|Invalid URL/);
    }
  });
});

describe('never hang, never buffer forever', () => {
  it('turns a promise that never settles into a timeout', async () => {
    await expect(withDeadline(new Promise(() => {}), 30, 'lane')).rejects.toThrow('timed out (lane)');
  });

  it('passes results and errors through untouched', async () => {
    await expect(withDeadline(Promise.resolve(7), 1000)).resolves.toBe(7);
    await expect(withDeadline(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });

  it('stops reading a body once it passes the cap', async () => {
    const chunk = new Uint8Array(1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        sent++;
        c.enqueue(chunk);
      },
    });
    await expect(readCapped(new Response(endless), 10 * 1024)).rejects.toThrow('too large');
    expect(sent).toBeLessThan(20);
    const small = await readCapped(new Response(new Uint8Array([1, 2, 3])), 10);
    expect([...small]).toEqual([1, 2, 3]);
  });
});

describe('search suggestions are safe for everyone', () => {
  it('drops adult words, hard or soft', () => {
    for (const t of ['nsfw', 'nude', 'nude girl', 'porn', 'pornography', 'hentai', 'naked', 'xxx', 'erotic art', 'sexy', 'lingerie', 'r18', 'nudist', 'nudism']) {
      expect(safeSuggestion(t), t).toBe(false);
    }
  });

  it('keeps ordinary design words, including near misses', () => {
    for (const t of ['nuremberg', 'porcelain', 'portraits', 'henry', 'nsw', 'number', 'essex', 'sussex', 'japanese garden', 'brutalist architecture']) {
      expect(safeSuggestion(t), t).toBe(true);
    }
  });
});

describe('adult magazine scans', () => {
  it('are caught by masthead, not by ordinary words', async () => {
    const { looksMatureText } = await import('../src/lib/webCrawl');
    expect(looksMatureText('Gallery - July 2006: Ashley, Ashlynn Brooke (magazine)')).toBe(true);
    expect(looksMatureText('Playboy cover 1972')).toBe(true);
    for (const ok of ['Gallery of modern art, 2006', 'The Gallery magazine of the Tate, July 2006', 'Knight in armour, 1520', 'Private garden in Kyoto'])
      expect(looksMatureText(ok)).toBe(false);
  });
});
