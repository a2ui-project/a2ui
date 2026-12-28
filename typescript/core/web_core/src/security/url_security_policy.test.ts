/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as assert from 'node:assert';
import {describe, it} from 'node:test';

import {
  AllowlistUrlSecurityPolicy,
  PermissiveUrlSecurityPolicy,
  type UrlCheckInfo,
  type UrlContext,
  type UrlSecurityPolicy,
} from '../index.js';
import {
  applyUrlSecurityPolicy,
  checkUrlBaseline,
  DEFAULT_URL_SECURITY_POLICY,
  redactUrl,
  URL_CONTEXTS,
} from './url_security_policy.js';

describe('URL baseline', () => {
  const allowed: Array<[string, UrlContext]> = [
    ['https://example.com/a.png', 'media'],
    ['http://example.com/a.png', 'media'],
    ['HTTPS://EXAMPLE.COM/a.png', 'media'],
    ['https://[::1]/a', 'embed'],
    ['https://127.0.0.1/a.png', 'media'],
    ['https://example.com./a.png', 'media'],
    ['https://v2.example.com3a/a.png', 'media'],
    ['https://127.0.0.1./a.png', 'media'],
    ['https://a.1b/a.png', 'media'],
    ['/assets/logo.png', 'media'],
    ['assets/logo.png', 'media'],
    ['data:image/png;base64,AAAA', 'media'],
    ['DATA:Video/MP4;base64,AAAA', 'media'],
    ['data:audio/mpeg,abc', 'media'],
    ['mailto:someone@example.com', 'navigation'],
    ['tel:+15551234567', 'navigation'],
  ];
  for (const [url, context] of allowed) {
    it(`allows ${JSON.stringify(url)} as ${context}, unchanged`, () => {
      assert.strictEqual(checkUrlBaseline(url, context), url);
    });
  }

  const blocked: Array<[unknown, UrlContext]> = [
    [undefined, 'media'],
    [123, 'media'],
    ['', 'media'],
    [' https://example.com/a.png', 'media'],
    ['https://example.com/a b.png', 'media'],
    ['https://example.com/a.png\n', 'media'],
    ['/\t/evil.example/a.png', 'media'],
    ['https\t:evil.example/a.png', 'media'],
    ['/\\evil.example/a.png', 'media'],
    ['../logo.png', 'navigation'],
    ['?q=1', 'navigation'],
    ['https://evil.example\\@good.example/', 'navigation'],
    ['\u0000https://example.com', 'media'],
    ['https://example.com/\u007f', 'media'],
    ['//evil.example/a.png', 'media'],
    ['https:evil.example/a.png', 'media'],
    ['http:evil.example/a.png', 'navigation'],
    ['https:///evil.example/a.png', 'media'],
    ['https://', 'media'],
    ['javascript:alert(1)', 'navigation'],
    ['JaVaScRiPt:alert(1)', 'navigation'],
    ['vbscript:msgbox(1)', 'navigation'],
    ['file:///etc/passwd', 'media'],
    ['blob:https://example.com/123', 'media'],
    ['data:image/svg+xml;base64,PHN2Zz4=', 'media'],
    ['DATA:IMAGE/SVG+XML,<svg/>', 'media'],
    ['data:text/html,<script>alert(1)</script>', 'media'],
    ['data:,x', 'media'],
    ['data:image/png;base64,AAAA', 'navigation'],
    ['mailto:someone@example.com', 'media'],
    ['tel:+15551234567', 'embed'],
    ['/relative/page.html', 'embed'],
    ['https://127.1/a.png', 'media'],
    ['https://0x7f.0.0.1/a.png', 'media'],
    ['https://0X7F.0.0.1/a.png', 'media'],
    ['https://0177.0.0.1/a.png', 'media'],
    ['https://08.0.0.1/a.png', 'media'],
    ['https://2130706433/a.png', 'media'],
    ['https://256.0.0.1/a.png', 'media'],
    ['https://1.2.3.4.5/a.png', 'media'],
    ['https://127.1./a.png', 'media'],
    ['https://1.2.3.4../a.png', 'media'],
    ['https://.example.com/a.png', 'media'],
    ['https://a..b/a.png', 'media'],
    ['https://example.com:0443/a.png', 'media'],
    ['https://example.com:/a.png', 'media'],
    ['\u00a0javascript:alert(1)', 'navigation'],
    ['https://example.com/a\u00a0b.png', 'media'],
    ['data:image/png;base64', 'media'],
    ['https://1.2.3.04/a.png', 'media'],
    ['https://0x/a.png', 'media'],
    ['https://%31%32%37.1/a.png', 'media'],
    ['https://foo.0x10/a.png', 'media'],
    ['https://foo.0x/a.png', 'media'],
    ['https://example.123./page', 'navigation'],
    ['https://127%2E1/a.png', 'media'],
    ['https://good.example@127.1:443/a.png', 'media'],
    // Userinfo in http(s) URLs is blocked.
    ['https://user@example.com:8443/a?b#c', 'navigation'],
    ['https://user:secret@10.0.0.255:8080/page', 'navigation'],
    ['http://user@example.com/a.png', 'media'],
    // The host follows the last `@`, as the URL parser reads it.
    ['https://u@x:p@127.1/a.png', 'media'],
    ['https://u@x:p@fa%C3%9F.de/a.png', 'media'],
    // Non-ASCII hosts, including characters the URL parser maps to digits
    // and dots, or drops.
    ['https://faß.de/a.png', 'media'],
    ['https://b%C3%BCcher.example/a.png', 'media'],
    ['https://\uff11\uff12\uff17.\uff11/a.png', 'media'],
    ['https://127\uff0e1/a.png', 'media'],
    ['https://127\u30021/a.png', 'media'],
    ['https://127.1\u00ad/a.png', 'media'],
    ['https://2130706433\u00ad/a.png', 'media'],
    ['https://127.0.0.\uff11/a.png', 'media'],
  ];
  for (const [url, context] of blocked) {
    it(`blocks ${JSON.stringify(url)} as ${context}`, () => {
      assert.strictEqual(checkUrlBaseline(url, context), undefined);
    });
  }

  it('allows SVG data URLs as media only when opted in', () => {
    const svg = 'data:image/svg+xml;base64,PHN2Zz4=';
    assert.strictEqual(checkUrlBaseline(svg, 'media', ['image/svg+xml']), svg);
    assert.strictEqual(checkUrlBaseline(svg, 'navigation', ['image/svg+xml']), undefined);
  });
});

describe('PermissiveUrlSecurityPolicy', () => {
  it('allows what the baseline allows and nothing else', () => {
    const policy = new PermissiveUrlSecurityPolicy();
    assert.strictEqual(
      policy.sanitizeUrl('https://anywhere.example/a.png', 'media'),
      'https://anywhere.example/a.png',
    );
    assert.strictEqual(policy.sanitizeUrl('javascript:alert(1)', 'navigation'), undefined);
    assert.strictEqual(policy.sanitizeUrl('data:image/svg+xml,<svg/>', 'media'), undefined);
  });

  it('opts into SVG data URLs', () => {
    const policy = new PermissiveUrlSecurityPolicy({allowedMediaDataTypes: ['image/svg+xml']});
    assert.strictEqual(
      policy.sanitizeUrl('data:image/svg+xml,<svg/>', 'media'),
      'data:image/svg+xml,<svg/>',
    );
  });
});

describe('AllowlistUrlSecurityPolicy', () => {
  const policy = new AllowlistUrlSecurityPolicy({
    media: ['cdn.example.com', '*.images.example.com', 'localhost:8080'],
    navigation: ['*.example.com'],
    embed: ['apps.example.com'],
  });

  it('matches exact hosts case-insensitively', () => {
    assert.ok(policy.sanitizeUrl('https://cdn.example.com/a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://CDN.Example.COM/a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://cdn.example.com:9999/a.png', 'media'));
    assert.strictEqual(
      policy.sanitizeUrl('https://cdn.example.com.evil/a.png', 'media'),
      undefined,
    );
    assert.strictEqual(policy.sanitizeUrl('https://evilcdn.example.com/a.png', 'media'), undefined);
  });

  it('requires https by default and allows http only when allowHttp opts in', () => {
    assert.strictEqual(policy.sanitizeUrl('http://cdn.example.com/a.png', 'media'), undefined);
    assert.strictEqual(policy.sanitizeUrl('http://shop.example.com/', 'navigation'), undefined);
    const withHttp = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com', 'localhost:8080'],
      navigation: ['*.example.com'],
      allowHttp: ['media'],
    });
    assert.ok(withHttp.sanitizeUrl('http://cdn.example.com/a.png', 'media'));
    assert.ok(withHttp.sanitizeUrl('http://localhost:8080/a.png', 'media'));
    assert.strictEqual(withHttp.sanitizeUrl('http://shop.example.com/', 'navigation'), undefined);
  });

  it('matches wildcards against subdomains at any depth, but not the apex', () => {
    assert.ok(policy.sanitizeUrl('https://a.images.example.com/x.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://a.b.images.example.com/x.png', 'media'));
    assert.strictEqual(policy.sanitizeUrl('https://images.example.com/x.png', 'media'), undefined);
    assert.strictEqual(
      policy.sanitizeUrl('https://evilimages.example.com/x.png', 'media'),
      undefined,
    );
  });

  it('matches a host written with one trailing dot', () => {
    assert.ok(policy.sanitizeUrl('https://cdn.example.com./a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://a.images.example.com./x.png', 'media'));
  });

  it('compares entries with a port against host and port', () => {
    assert.ok(policy.sanitizeUrl('https://localhost:8080/a.png', 'media'));
    assert.strictEqual(policy.sanitizeUrl('https://localhost:8081/a.png', 'media'), undefined);
    assert.strictEqual(policy.sanitizeUrl('https://localhost/a.png', 'media'), undefined);
  });

  it("keeps an entry's port when it is the default port of https", () => {
    const secure = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com:443', '[::1]:443']});
    assert.ok(secure.sanitizeUrl('https://cdn.example.com/a.png', 'media'));
    assert.ok(secure.sanitizeUrl('https://cdn.example.com:443/a.png', 'media'));
    assert.ok(secure.sanitizeUrl('https://[::1]/a.png', 'media'));
    assert.strictEqual(secure.sanitizeUrl('http://cdn.example.com/a.png', 'media'), undefined);
    assert.strictEqual(
      secure.sanitizeUrl('https://cdn.example.com:8443/a.png', 'media'),
      undefined,
    );
    assert.strictEqual(secure.sanitizeUrl('http://[::1]/a.png', 'media'), undefined);
  });

  it('ignores userinfo that looks like an allowed host', () => {
    assert.strictEqual(
      policy.sanitizeUrl('https://cdn.example.com@evil.example/a.png', 'media'),
      undefined,
    );
  });

  it('keeps each context to its own list', () => {
    assert.strictEqual(policy.sanitizeUrl('https://cdn.example.com/', 'embed'), undefined);
    assert.ok(policy.sanitizeUrl('https://apps.example.com/', 'embed'));
    assert.ok(policy.sanitizeUrl('https://shop.example.com/p/1', 'navigation'));
  });

  it('blocks omitted contexts by default (fail-closed)', () => {
    const mediaOnly = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
    assert.strictEqual(mediaOnly.sanitizeUrl('https://anywhere.example/', 'navigation'), undefined);
    assert.strictEqual(mediaOnly.sanitizeUrl('/page', 'navigation'), undefined);
    assert.strictEqual(mediaOnly.sanitizeUrl('https://anywhere.example/', 'embed'), undefined);
    assert.ok(mediaOnly.sanitizeUrl('mailto:a@example.org', 'navigation'));
  });

  it('blocks every http(s) URL of a context with an empty list', () => {
    const none = new AllowlistUrlSecurityPolicy({media: []});
    assert.strictEqual(none.sanitizeUrl('https://cdn.example.com/a.png', 'media'), undefined);
  });

  it('blocks relative URLs in every context unless opted in', () => {
    assert.strictEqual(policy.sanitizeUrl('/logo.png', 'media'), undefined);
    const relativeOk = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      allowRelative: ['media'],
    });
    assert.strictEqual(relativeOk.sanitizeUrl('/logo.png', 'media'), '/logo.png');
  });

  it('does not apply host lists to URLs without a host', () => {
    assert.ok(policy.sanitizeUrl('data:image/png;base64,AAAA', 'media'));
    assert.ok(policy.sanitizeUrl('mailto:a@example.org', 'navigation'));
    assert.ok(policy.sanitizeUrl('tel:+1555', 'navigation'));
  });

  it('still applies the baseline', () => {
    assert.strictEqual(policy.sanitizeUrl('javascript:alert(1)', 'navigation'), undefined);
    assert.strictEqual(policy.sanitizeUrl('https:cdn.example.com/a.png', 'media'), undefined);
  });

  it('normalizes host entries the way the URL parser normalizes hosts', () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['XN--BCHER-KVA.example', '*.Example.ORG', '[0:0::1]'],
    });
    assert.ok(policy.sanitizeUrl('https://xn--bcher-kva.example/a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://a.example.org/a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://[::1]/a.png', 'media'));
    assert.ok(policy.sanitizeUrl('https://[0::0:1]:8443/a.png', 'media'));
  });

  it('never matches a host written with non-ASCII characters', () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['xn--bcher-kva.example', '*.example.org', 'fass.de'],
    });
    assert.strictEqual(policy.sanitizeUrl('https://bücher.example/a.png', 'media'), undefined);
    assert.strictEqual(policy.sanitizeUrl('https://b%C3%BCcher.example/a.png', 'media'), undefined);
    assert.strictEqual(policy.sanitizeUrl('https://ä.example.org/a.png', 'media'), undefined);
    assert.strictEqual(policy.sanitizeUrl('https://faß.de/a.png', 'media'), undefined);
    // A percent-escaped ASCII host decodes to the listed host, as in browsers.
    assert.ok(policy.sanitizeUrl('https://fass%2Ede/a.png', 'media'));
  });

  it('rejects non-ASCII host entries and numeric hosts the baseline blocks', () => {
    for (const entry of ['bücher.example', '*.bücher.example', 'faß.de', '127.1', '*.0x10']) {
      assert.throws(() => new AllowlistUrlSecurityPolicy({media: [entry]}), TypeError, entry);
    }
  });

  it('rejects malformed host entries', () => {
    for (const entry of [
      'https://cdn.example.com',
      '*',
      '*.',
      'a.*.com',
      'cdn.example.com/x',
      '',
      '.example.com',
      '%2a.example.com',
      'cdn%2Eexample.com',
      '*.[::1]',
      '*.10.0.0.1',
      '*.com',
      'cdn.example.com.',
      'cdn.example.com.:443',
    ]) {
      assert.throws(() => new AllowlistUrlSecurityPolicy({media: [entry]}), TypeError, entry);
    }
  });

  it('checks what a rewrite hook returns when called directly', () => {
    for (const result of [null, 42, '', 'javascript:alert(1)', '//evil.example/x', ' https://a/']) {
      const policy = new AllowlistUrlSecurityPolicy({
        navigation: ['example.com'],
        rewrite: {navigation: () => result as string | undefined},
      });
      assert.strictEqual(
        policy.sanitizeUrl('https://example.com/', 'navigation'),
        undefined,
        String(result),
      );
    }
    const proxy = new AllowlistUrlSecurityPolicy({
      media: ['example.com'],
      rewrite: {media: url => `https://proxy.example.com/?u=${encodeURIComponent(url)}`},
    });
    assert.strictEqual(
      proxy.sanitizeUrl('https://example.com/a.png', 'media'),
      'https://proxy.example.com/?u=https%3A%2F%2Fexample.com%2Fa.png',
    );
  });

  it('rewrites allowed URLs with the context hook', () => {
    const seen: Array<[string, UrlContext, UrlCheckInfo | undefined]> = [];
    const proxy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.other.com'],
      rewrite: {
        media: (url, context, info) => {
          seen.push([url, context, info]);
          return `https://proxy.example.com/?u=${encodeURIComponent(url)}`;
        },
      },
    });
    assert.strictEqual(
      proxy.sanitizeUrl('https://cdn.other.com/a.png', 'media', {componentType: 'Image'}),
      'https://proxy.example.com/?u=https%3A%2F%2Fcdn.other.com%2Fa.png',
    );
    assert.deepStrictEqual(seen, [
      ['https://cdn.other.com/a.png', 'media', {componentType: 'Image'}],
    ]);
    // A URL the list blocks never reaches the hook.
    assert.strictEqual(proxy.sanitizeUrl('https://evil.example/a.png', 'media'), undefined);
    assert.strictEqual(seen.length, 1);
  });
});

describe('applyUrlSecurityPolicy', () => {
  it('runs the baseline before a custom policy sees the URL', () => {
    const seen: string[] = [];
    const policy: UrlSecurityPolicy = {
      sanitizeUrl: url => {
        seen.push(url);
        return url;
      },
    };
    assert.strictEqual(
      applyUrlSecurityPolicy(policy, 'javascript:alert(1)', 'navigation'),
      undefined,
    );
    assert.deepStrictEqual(seen, []);
  });

  it('runs the baseline again on what a policy returns', () => {
    const rewriteToScript: UrlSecurityPolicy = {sanitizeUrl: () => 'javascript:alert(1)'};
    assert.strictEqual(
      applyUrlSecurityPolicy(rewriteToScript, 'https://example.com/', 'navigation'),
      undefined,
    );
    const rewriteToProxy: UrlSecurityPolicy = {sanitizeUrl: () => 'https://proxy.example.com/x'};
    assert.strictEqual(
      applyUrlSecurityPolicy(rewriteToProxy, 'https://example.com/', 'media'),
      'https://proxy.example.com/x',
    );
  });

  it('blocks the URL when a policy throws or returns a non-string', () => {
    const throwing: UrlSecurityPolicy = {
      sanitizeUrl: () => {
        throw new Error('boom');
      },
    };
    assert.strictEqual(
      applyUrlSecurityPolicy(throwing, 'https://example.com/', 'media'),
      undefined,
    );
    const nonString = {sanitizeUrl: () => 42} as unknown as UrlSecurityPolicy;
    assert.strictEqual(
      applyUrlSecurityPolicy(nonString, 'https://example.com/', 'media'),
      undefined,
    );
  });

  it("honors a custom policy's SVG opt-in in the baseline", () => {
    const svg = 'data:image/svg+xml,<svg/>';
    const optIn: UrlSecurityPolicy = {
      sanitizeUrl: url => url,
      allowedMediaDataTypes: ['image/svg+xml'],
    };
    assert.strictEqual(applyUrlSecurityPolicy(optIn, svg, 'media'), svg);
    const noOptIn: UrlSecurityPolicy = {sanitizeUrl: url => url};
    assert.strictEqual(applyUrlSecurityPolicy(noOptIn, svg, 'media'), undefined);
  });

  it('rejects embed in allowRelative and malformed allowedMediaDataTypes at construction', () => {
    const invalidEmbed = ['embed'] as unknown as Array<'media' | 'navigation'>;
    assert.throws(() => new PermissiveUrlSecurityPolicy({allowRelative: invalidEmbed}), TypeError);
    assert.throws(() => new AllowlistUrlSecurityPolicy({allowRelative: invalidEmbed}), TypeError);
    for (const bad of ['', 'image/', '/png', 'image/png;charset=utf-8', 'image/png,x', 'a/b#c']) {
      assert.throws(
        () => new PermissiveUrlSecurityPolicy({allowedMediaDataTypes: [bad]}),
        TypeError,
        `expected PermissiveUrlSecurityPolicy to reject ${JSON.stringify(bad)}`,
      );
      assert.throws(
        () => new AllowlistUrlSecurityPolicy({allowedMediaDataTypes: [bad]}),
        TypeError,
        `expected AllowlistUrlSecurityPolicy to reject ${JSON.stringify(bad)}`,
      );
    }
  });

  it("ignores embed in a custom policy's allowRelative and malformed allowedMediaDataTypes", () => {
    const custom: UrlSecurityPolicy = {
      sanitizeUrl: url => url,
      allowRelative: ['embed', 'navigation'] as unknown as Array<'media' | 'navigation'>,
      allowedMediaDataTypes: ['image/svg+xml', 'not-a-mime-type'],
    };
    assert.strictEqual(applyUrlSecurityPolicy(custom, '/app/frame', 'embed'), undefined);
    assert.strictEqual(applyUrlSecurityPolicy(custom, '/docs/help', 'navigation'), '/docs/help');
    assert.strictEqual(
      applyUrlSecurityPolicy(custom, 'data:image/svg+xml,<svg/>', 'media'),
      'data:image/svg+xml,<svg/>',
    );
  });

  it('redacts unknown scheme prefixes to other: and fragments before comma in data: URLs', () => {
    assert.strictEqual(redactUrl('sk-live-abc123:secret'), 'other:');
    assert.strictEqual(redactUrl('javascript:alert(1)'), 'javascript:');
    assert.strictEqual(redactUrl('data:image/svg+xml#SECRET,x'), 'data:');
    assert.strictEqual(
      redactUrl('https://example.com:0/path?token=secret'),
      'https://example.com:0',
    );
    assert.strictEqual(
      redactUrl('https://example.com:443/path?token=secret'),
      'https://example.com',
    );
  });

  it('blocks when AllowlistUrlSecurityPolicy rewrite throws on direct call', () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      rewrite: {
        media: () => {
          throw new Error('rewrite failed');
        },
      },
    });
    assert.strictEqual(policy.sanitizeUrl('https://cdn.example.com/a.png', 'media'), undefined);
  });

  it('rejects non-array host lists and invalid or non-array allowHttp options', () => {
    assert.throws(
      () => new AllowlistUrlSecurityPolicy({media: 'localhost' as unknown as string[]}),
      TypeError,
    );
    assert.throws(
      () => new AllowlistUrlSecurityPolicy({allowHttp: 'media' as unknown as UrlContext[]}),
      TypeError,
    );
    assert.throws(
      () => new AllowlistUrlSecurityPolicy({allowHttp: ['Media' as unknown as UrlContext]}),
      TypeError,
    );
    assert.throws(
      () => new AllowlistUrlSecurityPolicy({media: null as unknown as string[]}),
      TypeError,
    );
    assert.throws(
      () =>
        new AllowlistUrlSecurityPolicy({
          rewrite: 'https://proxy.example/' as unknown as Record<string, never>,
        }),
      TypeError,
    );
    assert.throws(
      () =>
        new AllowlistUrlSecurityPolicy({
          rewrite: {Media: (u: string) => u} as unknown as Record<string, never>,
        }),
      TypeError,
    );
    assert.throws(
      () =>
        new AllowlistUrlSecurityPolicy({
          rewrite: {media: 'https://proxy.example/'} as unknown as Record<string, never>,
        }),
      TypeError,
    );
  });

  it('blocks when a rewrite hook returns null directly', () => {
    const policy = new AllowlistUrlSecurityPolicy({
      navigation: ['example.com'],
      rewrite: {navigation: () => null},
    });
    assert.strictEqual(policy.sanitizeUrl('https://example.com/', 'navigation'), undefined);
  });

  it('fails closed when a custom policy throws from an opt-in getter', () => {
    const badPolicy: UrlSecurityPolicy = {
      get allowRelative(): readonly Exclude<UrlContext, 'embed'>[] {
        throw new Error('getter boom');
      },
      sanitizeUrl: url => url,
    };
    assert.strictEqual(
      applyUrlSecurityPolicy(badPolicy, 'https://example.com/a.png', 'media'),
      undefined,
    );
  });

  it('rejects unknown URL contexts at runtime instead of allowing http(s)', () => {
    const bogus = 'iframe' as unknown as UrlContext;
    assert.strictEqual(checkUrlBaseline('https://example.com/a.png', bogus), undefined);
    assert.strictEqual(
      new PermissiveUrlSecurityPolicy().sanitizeUrl('https://example.com/a.png', bogus),
      undefined,
    );
  });

  it('supports prototype-defined rewrite hooks using `this` and freezes default policy and URL_CONTEXTS', () => {
    class RewriteHooks {
      #base = 'https://proxy.example/?u=';
      media(url: string) {
        return `${this.#base}${encodeURIComponent(url)}`;
      }
    }
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      rewrite: new RewriteHooks(),
    });
    assert.strictEqual(
      policy.sanitizeUrl('https://cdn.example.com/a.png', 'media'),
      'https://proxy.example/?u=https%3A%2F%2Fcdn.example.com%2Fa.png',
    );
    assert.ok(Object.isFrozen(DEFAULT_URL_SECURITY_POLICY));
    assert.ok(Object.isFrozen(DEFAULT_URL_SECURITY_POLICY.allowedMediaDataTypes));
    assert.ok(Object.isFrozen(DEFAULT_URL_SECURITY_POLICY.allowRelative));
    assert.ok(Object.isFrozen(URL_CONTEXTS));
  });
});
