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

import {
  checkUrlBaseline,
  classifyBaselineUrl,
  validatePolicyOptIns,
  type UrlCheckInfo,
  type UrlContext,
  type UrlSecurityPolicy,
  type UrlSecurityPolicyOptions,
} from './url_security_policy.js';

/**
 * Rewrites an allowed URL, for example to route it through a proxy. Returns
 * the URL to use, or `null` / `undefined` to block it.
 */
export type UrlRewriteHook = (
  url: string,
  context: UrlContext,
  info?: UrlCheckInfo,
) => string | null | undefined;

/** Options of {@link AllowlistUrlSecurityPolicy}. */
export interface AllowlistUrlSecurityPolicyOptions extends UrlSecurityPolicyOptions {
  /**
   * Hosts that `media` URLs may point to. Leaving it out fails closed (blocks
   * every `http(s)` and relative `media` URL unless `allowRelative` opts in).
   */
  readonly media?: readonly string[];
  /** Hosts that `navigation` URLs may point to. Leaving it out fails closed. */
  readonly navigation?: readonly string[];
  /** Hosts that `embed` URLs may point to. Leaving it out fails closed. */
  readonly embed?: readonly string[];
  /**
   * Contexts that allow relative URLs (`'media'` or `'navigation'`; `'embed'`
   * is rejected). Relative URLs are blocked by default in every context of an
   * allowlist policy.
   */
  readonly allowRelative?: readonly Exclude<UrlContext, 'embed'>[];
  /**
   * Contexts that allow plaintext `http:` URLs to match the host list. By
   * default, allowlist policies match `https:` URLs only.
   */
  readonly allowHttp?: readonly UrlContext[];
  /**
   * Hooks that rewrite URLs the lists allowed, per context. The rewritten URL
   * still has to pass the baseline checks.
   */
  readonly rewrite?: Partial<Readonly<Record<UrlContext, UrlRewriteHook>>>;
}

interface HostMatcher {
  /** Exact hosts, or subdomain suffixes (with a leading dot) for wildcards. */
  readonly exact: ReadonlySet<string>;
  readonly suffixes: readonly string[];
  /** Whether an entry has a port, so the comparison uses `host:port`. */
  readonly withPort: boolean;
}

/**
 * A policy that limits each URL context to a list of hosts.
 *
 * Host entries are exact hosts (`cdn.example.com`) or subdomain wildcards
 * (`*.example.com`, which matches `a.example.com` and `a.b.example.com` but
 * not `example.com`), compared case-insensitively. An entry with a port
 * (`localhost:8080`) matches only that port; one without matches any port.
 * Entries and hosts are ASCII: list an internationalized name in its punycode
 * form (`xn--bcher-kva.example`), since the baseline blocks URLs that write
 * their host with non-ASCII characters. An IPv6 entry (`[::1]`) matches any form of the
 * address.
 *
 * Relative URLs are blocked in every context unless that context is listed in
 * `allowRelative` (`'embed'` can never opt in). URLs without a host (`data:`
 * media, `mailto:` and `tel:` links) make no request to a server, so the lists
 * don't apply to them; the baseline still limits them to their contexts.
 *
 * @example
 * ```ts
 * new MessageProcessor([basicCatalog], undefined, {
 *   urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
 *     media: ['cdn.example.com', '*.googleusercontent.com'],
 *     navigation: ['*.example.com'],
 *     rewrite: {media: url => `https://proxy.example.com/?u=${encodeURIComponent(url)}`},
 *   }),
 * });
 * ```
 */
export class AllowlistUrlSecurityPolicy implements UrlSecurityPolicy {
  readonly allowRelative: readonly Exclude<UrlContext, 'embed'>[];
  readonly allowedMediaDataTypes: readonly string[];
  private readonly mediaMatcher: HostMatcher;
  private readonly navigationMatcher: HostMatcher;
  private readonly embedMatcher: HostMatcher;
  private readonly allowRelativeSet: ReadonlySet<UrlContext>;
  private readonly allowHttp: ReadonlySet<UrlContext>;
  private readonly mediaRewrite?: UrlRewriteHook;
  private readonly navigationRewrite?: UrlRewriteHook;
  private readonly embedRewrite?: UrlRewriteHook;

  /**
   * Creates an allowlist policy.
   *
   * @param options Host lists per context, plus relative URL, plaintext HTTP,
   *   rewrite, and media data type options.
   * @throws {TypeError} If a host entry or option is invalid.
   */
  constructor(options: AllowlistUrlSecurityPolicyOptions = {}) {
    const validated = validatePolicyOptIns(options);
    this.allowRelative = Object.freeze([...validated.allowRelative]);
    this.allowedMediaDataTypes = Object.freeze([...validated.allowedMediaDataTypes]);
    this.allowRelativeSet = new Set(this.allowRelative);
    const rawAllowHttp = options.allowHttp;
    if (rawAllowHttp !== undefined && !Array.isArray(rawAllowHttp)) {
      throw new TypeError('Invalid allowHttp option: expected an array of URL contexts.');
    }
    const allowHttp = new Set<UrlContext>();
    for (const ctx of rawAllowHttp ?? []) {
      if (ctx !== 'media' && ctx !== 'navigation' && ctx !== 'embed') {
        throw new TypeError(
          `Invalid allowHttp context ${JSON.stringify(ctx)}: expected 'media', 'navigation', or 'embed'.`,
        );
      }
      allowHttp.add(ctx);
    }
    this.allowHttp = allowHttp;
    const rawRewrite = options.rewrite;
    let mediaRewrite: UrlRewriteHook | undefined;
    let navigationRewrite: UrlRewriteHook | undefined;
    let embedRewrite: UrlRewriteHook | undefined;
    if (rawRewrite !== undefined) {
      if (typeof rawRewrite !== 'object' || rawRewrite === null || Array.isArray(rawRewrite)) {
        throw new TypeError(
          'Invalid rewrite option: expected an object mapping URL contexts to functions.',
        );
      }
      for (const key of Object.keys(rawRewrite)) {
        if (key !== 'media' && key !== 'navigation' && key !== 'embed') {
          throw new TypeError(
            `Invalid rewrite context ${JSON.stringify(key)}: expected 'media', 'navigation', or 'embed'.`,
          );
        }
      }
      const checkHook = (fn: unknown, ctx: UrlContext): UrlRewriteHook | undefined => {
        if (fn === undefined) return undefined;
        if (typeof fn !== 'function') {
          throw new TypeError(`Invalid rewrite hook for '${ctx}': expected a function.`);
        }
        return (fn as UrlRewriteHook).bind(rawRewrite);
      };
      mediaRewrite = checkHook(rawRewrite.media, 'media');
      navigationRewrite = checkHook(rawRewrite.navigation, 'navigation');
      embedRewrite = checkHook(rawRewrite.embed, 'embed');
    }
    this.mediaRewrite = mediaRewrite;
    this.navigationRewrite = navigationRewrite;
    this.embedRewrite = embedRewrite;
    this.mediaMatcher = compileHosts(options.media === undefined ? [] : options.media, 'media');
    this.navigationMatcher = compileHosts(
      options.navigation === undefined ? [] : options.navigation,
      'navigation',
    );
    this.embedMatcher = compileHosts(options.embed === undefined ? [] : options.embed, 'embed');
  }

  private matcherFor(context: UrlContext): HostMatcher {
    switch (context) {
      case 'media':
        return this.mediaMatcher;
      case 'navigation':
        return this.navigationMatcher;
      case 'embed':
        return this.embedMatcher;
    }
  }

  private rewriteFor(context: UrlContext): UrlRewriteHook | undefined {
    switch (context) {
      case 'media':
        return this.mediaRewrite;
      case 'navigation':
        return this.navigationRewrite;
      case 'embed':
        return this.embedRewrite;
    }
  }

  /** {@inheritDoc UrlSecurityPolicy.sanitizeUrl} */
  sanitizeUrl(url: string, context: UrlContext, info?: UrlCheckInfo): string | undefined {
    const kind = classifyBaselineUrl(url, context, this.allowedMediaDataTypes, this.allowRelative);
    if (kind === undefined) return undefined;
    if (kind === 'relative' && !this.allowRelativeSet.has(context)) return undefined;
    if (kind === 'http') {
      if (/^http:/i.test(url) && !this.allowHttp.has(context)) return undefined;
      if (!matchesHost(this.matcherFor(context), url)) return undefined;
    }
    const rewrite = this.rewriteFor(context);
    if (!rewrite) return url;
    // Check the rewritten URL here too, for hosts that call the policy
    // directly instead of through a surface.
    let rewritten: unknown;
    try {
      rewritten = rewrite(url, context, info);
    } catch {
      return undefined;
    }
    return rewritten === url
      ? url
      : checkUrlBaseline(rewritten, context, this.allowedMediaDataTypes, this.allowRelative);
  }
}

function compileHosts(hosts: readonly string[], context: UrlContext): HostMatcher {
  if (!Array.isArray(hosts)) {
    throw new TypeError(`Invalid ${context} host list: expected an array of host entries.`);
  }
  const exact = new Set<string>();
  const suffixes: string[] = [];
  let withPort = false;
  for (const entry of hosts) {
    const isWildcard = typeof entry === 'string' && entry.startsWith('*.');
    const host = normalizeHostEntry(isWildcard ? entry.slice(2) : entry);
    const hostname = host?.startsWith('[')
      ? host.slice(0, host.indexOf(']') + 1)
      : host?.split(':', 1)[0];
    if (host === undefined || (isWildcard && (isIpAddress(host) || !hostname?.includes('.')))) {
      throw new TypeError(
        `Invalid ${context} host entry '${String(entry)}': use a host such as ` +
          "'cdn.example.com', a host with a port, or a subdomain wildcard such as '*.example.com'. " +
          'List internationalized names in their punycode form.',
      );
    }
    if (host.includes(':') && !host.endsWith(']')) withPort = true;
    if (isWildcard) suffixes.push(`.${host}`);
    else exact.add(host);
  }
  return {exact, suffixes, withPort};
}

/**
 * Normalizes a host entry the way the URL parser normalizes hosts (lower
 * case, no trailing dot, IPv6 addresses in canonical form), or returns
 * `undefined` if the entry is not a bare ASCII host with an optional port, or
 * is a host the baseline blocks (such as the IPv4 shorthand `127.1`). Percent
 * escapes and a leading dot are rejected, since such entries never match.
 * Internationalized names are listed in their punycode form.
 */
function normalizeHostEntry(entry: unknown): string | undefined {
  if (
    typeof entry !== 'string' ||
    !/^[\x21-\x7e]+$/.test(entry) ||
    /[/?#@*%\\]/.test(entry) ||
    entry.startsWith('.') ||
    entry.endsWith('.') ||
    entry.includes('.:')
  ) {
    return undefined;
  }
  // An entry the baseline would block as a URL host, such as the IPv4
  // shorthand `127.1`, could never match anything.
  if (classifyBaselineUrl(`https://${entry}/`, 'navigation') !== 'http') return undefined;
  let parsed: URL;
  try {
    parsed = new URL(`https://${entry}`);
  } catch {
    return undefined;
  }
  const hostname = stripTrailingDot(parsed.hostname);
  if (!hostname) return undefined;
  // `URL.port` is empty when the entry names the parser's default port (443
  // for the `https:` used here), but the entry still limits the port.
  const port = parsed.port || (/:\d+$/.test(entry) ? '443' : '');
  return port ? `${hostname}:${port}` : hostname;
}

/** Whether a normalized host entry is an IP address, which has no subdomains. */
function isIpAddress(host: string): boolean {
  return host.startsWith('[') || /^[\d.]+(?::\d+)?$/.test(host);
}

function stripTrailingDot(host: string): string {
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/**
 * Whether an `http(s)` URL that passed the baseline has a host on the list.
 * The baseline already blocked hosts with non-ASCII characters, which the URL
 * parser would convert to punycode.
 */
function matchesHost(matcher: HostMatcher, rawUrl: string): boolean {
  const url = new URL(rawUrl);
  const hostname = stripTrailingDot(url.hostname);
  const candidates = [hostname];
  if (matcher.withPort) {
    // `URL.port` is empty for the scheme's default port.
    const port = url.port || (url.protocol === 'http:' ? '80' : '443');
    candidates.push(`${hostname}:${port}`);
  }
  return candidates.some(
    candidate =>
      matcher.exact.has(candidate) || matcher.suffixes.some(suffix => candidate.endsWith(suffix)),
  );
}
