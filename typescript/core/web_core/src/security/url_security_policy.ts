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

/**
 * How a renderer uses a URL, which decides the rules it is checked against.
 *
 * - `media`: loaded automatically without a click, such as an image, video,
 *   or audio source.
 * - `navigation`: opened when the user acts, such as a link or `openUrl`.
 * - `embed`: embedded in the surface.
 */
export type UrlContext = 'media' | 'navigation' | 'embed';

/**
 * The URL context a catalog property declares with `x-a2ui-url-context`.
 * `'none'` states that a property is not a URL, even if its name looks like
 * one, so tooling that audits unmarked URL properties can skip it.
 */
export type UrlContextAnnotation = UrlContext | 'none';

/** Every URL context, in a stable order. */
export const URL_CONTEXTS: readonly UrlContext[] = Object.freeze(['media', 'navigation', 'embed']);

/** The catalog JSON Schema keyword that marks a property as a URL. */
export const URL_CONTEXT_KEYWORD = 'x-a2ui-url-context';

/**
 * Details about where a URL comes from, for logging and per-component rules.
 *
 * Contexts fill in what they know: `ComponentContext.sanitizeUrl` adds the
 * surface, catalog, component type, and component ID, and the resolver adds
 * the property name.
 */
export interface UrlCheckInfo {
  /** Identifier of the surface the URL appears on. */
  readonly surfaceId?: string;
  /** Identifier of the catalog of the component or function using the URL. */
  readonly catalogId?: string;
  /** Type of the component using the URL, such as `'Image'`. */
  readonly componentType?: string;
  /** Identifier of the component instance using the URL. */
  readonly componentId?: string;
  /**
   * Name of the property holding the URL. Nested properties are written as
   * a path, with `[]` for list items, such as `'items[].imageUrl'`.
   */
  readonly propertyName?: string;
  /** Name of the function using the URL, such as `'openUrl'`. */
  readonly functionName?: string;
}

/**
 * Decides which URLs a renderer may load, open, or embed.
 *
 * Set one on `MessageProcessorOptions.urlSecurityPolicy`. Every URL a policy
 * sees has already passed the built-in baseline checks, and whatever it
 * returns is checked by the baseline again, so a policy can only narrow or
 * rewrite what the baseline allows.
 *
 * Wrapper policies that delegate to an inner `UrlSecurityPolicy` should also
 * forward its `allowRelative` and `allowedMediaDataTypes` properties so
 * baseline opt-ins are not silently lost.
 */
export interface UrlSecurityPolicy {
  /**
   * Returns the URL to use, possibly rewritten (for example through a media
   * proxy), or nullish (`null` or `undefined`) to block it.
   *
   * @param url The URL, exactly as the agent or data model gave it.
   * @param context How the renderer uses the URL.
   * @param info Where the URL comes from, when known.
   * @return The URL to use, or `null` / `undefined` when it is blocked.
   */
  sanitizeUrl(url: string, context: UrlContext, info?: UrlCheckInfo): string | null | undefined;
  /**
   * Contexts that allow relative URLs (`'media'` or `'navigation'`; `'embed'`
   * can never opt in). By default, the baseline allows relative URLs only for
   * `media` and blocks them for `navigation` and `embed`. Listing `'navigation'`
   * here opts into relative `navigation` URLs.
   */
  readonly allowRelative?: readonly Exclude<UrlContext, 'embed'>[];
  /**
   * Extra `data:` media types (such as `'image/svg+xml'`) allowed as `media`,
   * matched case-insensitively without parameters.
   */
  readonly allowedMediaDataTypes?: readonly string[];
}

/** Options shared by the built-in policies. */
export interface UrlSecurityPolicyOptions {
  /**
   * Contexts that allow relative URLs (`'media'` or `'navigation'`).
   */
  readonly allowRelative?: readonly Exclude<UrlContext, 'embed'>[];
  /**
   * Extra `data:` media types (such as `'image/svg+xml'`) allowed as `media`,
   * matched case-insensitively without parameters.
   */
  readonly allowedMediaDataTypes?: readonly string[];
}

// Control characters (C0, DEL, C1), spaces, Unicode whitespace, Unicode format
// characters (Cf, including BOM U+FEFF), and backslashes. Browsers and parsers
// strip or ignore some of them and treat backslashes as path separators,
// either of which can hide a different host or scheme from a check.
// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const UNSAFE_CHARACTERS = /[\u0000-\u0020\u007f-\u009f\\\s\p{White_Space}\p{Cf}]/u;
const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
// `https://` followed by a host, not by another slash (which the URL parser
// would otherwise skip, turning `https:///evil.example` into a host).
const HTTP_WITH_AUTHORITY = /^https?:\/\/[^/?#]/i;
// RFC 9110 token chars excluding `#` (which starts a URL fragment).
const DATA_MEDIA_TYPE_TOKEN = /^[a-z0-9!$%&'*+.^_`|~-]+\/[a-z0-9!$%&'*+.^_`|~-]+$/i;
const DATA_MEDIA_TYPE = /^data:([a-z0-9!$%&'*+.^_`|~-]+\/[a-z0-9!$%&'*+.^_`|~-]+)[;,]/i;
const KNOWN_REDACT_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'file',
  'blob',
  'ftp',
  'mailto',
  'tel',
]);

/**
 * Validates `allowRelative` and `allowedMediaDataTypes` at policy construction.
 *
 * Package-internal.
 */
export function validatePolicyOptIns(options: UrlSecurityPolicyOptions): {
  readonly allowRelative: readonly Exclude<UrlContext, 'embed'>[];
  readonly allowedMediaDataTypes: readonly string[];
} {
  const rawAllowRelative = options.allowRelative;
  if (rawAllowRelative !== undefined && !Array.isArray(rawAllowRelative)) {
    throw new TypeError('Invalid allowRelative option: expected an array of URL contexts.');
  }
  const allowRelative: Exclude<UrlContext, 'embed'>[] = [];
  for (const ctx of rawAllowRelative ?? []) {
    if (ctx !== 'media' && ctx !== 'navigation') {
      throw new TypeError(
        `Invalid allowRelative context ${JSON.stringify(ctx)}: only 'media' and 'navigation' are allowed.`,
      );
    }
    allowRelative.push(ctx);
  }
  const rawAllowedMediaDataTypes = options.allowedMediaDataTypes;
  if (rawAllowedMediaDataTypes !== undefined && !Array.isArray(rawAllowedMediaDataTypes)) {
    throw new TypeError('Invalid allowedMediaDataTypes option: expected an array of media types.');
  }
  const allowedMediaDataTypes: string[] = [];
  for (const mediaType of rawAllowedMediaDataTypes ?? []) {
    if (typeof mediaType !== 'string' || !DATA_MEDIA_TYPE_TOKEN.test(mediaType)) {
      throw new TypeError(
        `Invalid allowedMediaDataTypes entry ${JSON.stringify(mediaType)}: expected RFC 9110 'type/subtype' without parameters or '#'.`,
      );
    }
    allowedMediaDataTypes.push(mediaType);
  }
  return {allowRelative, allowedMediaDataTypes};
}

/**
 * Validates that a configured `urlSecurityPolicy` is an object implementing
 * `sanitizeUrl` and that its opt-in arrays are well-formed.
 *
 * Package-internal.
 */
export function assertValidUrlSecurityPolicy(policy: unknown): asserts policy is UrlSecurityPolicy {
  if (
    !policy ||
    typeof policy !== 'object' ||
    typeof (policy as {sanitizeUrl?: unknown}).sanitizeUrl !== 'function'
  ) {
    throw new TypeError(
      'Invalid urlSecurityPolicy: expected an object implementing sanitizeUrl(url, context, info).',
    );
  }
  validatePolicyOptIns(policy as UrlSecurityPolicy);
}

export function sanitizeCustomOptIns(policy: UrlSecurityPolicy): {
  readonly allowRelative: readonly UrlContext[] | undefined;
  readonly allowedMediaDataTypes: readonly string[] | undefined;
} {
  const rawAllowRelative = policy.allowRelative;
  const allowRelative = Array.isArray(rawAllowRelative)
    ? rawAllowRelative.filter(ctx => ctx === 'media' || ctx === 'navigation')
    : undefined;
  const rawAllowedMediaDataTypes = policy.allowedMediaDataTypes;
  const allowedMediaDataTypes = Array.isArray(rawAllowedMediaDataTypes)
    ? rawAllowedMediaDataTypes.filter(t => typeof t === 'string' && DATA_MEDIA_TYPE_TOKEN.test(t))
    : undefined;
  return {allowRelative, allowedMediaDataTypes};
}

function hasDataCommaBeforeFragment(url: string): boolean {
  const comma = url.indexOf(',');
  if (comma === -1) return false;
  const hash = url.indexOf('#');
  return hash === -1 || comma < hash;
}

function isAllowedDataMediaUrl(url: string, allowedMediaDataTypes?: readonly string[]): boolean {
  if (!hasDataCommaBeforeFragment(url)) return false;
  const mediaType = DATA_MEDIA_TYPE.exec(url)?.[1]?.toLowerCase();
  if (!mediaType) return false;
  if (allowedMediaDataTypes?.some(t => t.toLowerCase() === mediaType)) return true;
  return (
    (mediaType.startsWith('image/') ||
      mediaType.startsWith('audio/') ||
      mediaType.startsWith('video/')) &&
    mediaType !== 'image/svg+xml'
  );
}

/**
 * The scheme-level kind of a URL that passed the baseline checks.
 */
export type BaselineUrlKind = 'http' | 'relative' | 'data' | 'mailto' | 'tel';

/**
 * Runs the built-in baseline checks every URL passes before and after a
 * policy, whatever the policy is.
 *
 * - Control characters, spaces, and backslashes are rejected anywhere in the
 *   URL, including at its ends.
 * - `http:` and `https:` URLs need `//` and a host (`https:evil.example` and
 *   protocol-relative `//evil.example` are rejected). A host ending in a
 *   number must be a dotted-decimal IPv4 address (`127.1`, `0x7f.0.0.1`,
 *   and `256.0.0.1` are rejected), and a host with non-ASCII characters
 *   (`faß.de`, also when percent-encoded) is rejected; use its punycode form.
 * - `data:` URLs are allowed only as `media`, only with an `image/*`,
 *   `audio/*`, or `video/*` type (excluding `image/svg+xml` unless opted in
 *   via `allowedMediaDataTypes`), or another type listed in
 *   `allowedMediaDataTypes`.
 * - `mailto:` and `tel:` are allowed only as `navigation`.
 * - Relative URLs are allowed as `media`, blocked as `navigation` unless
 *   `allowRelative` includes `'navigation'`, and always blocked as `embed`.
 * - Every other scheme (`javascript:`, `file:`, `blob:`, and so on) is rejected.
 *
 * @param url The URL to check.
 * @param context How the renderer uses the URL.
 * @param allowedMediaDataTypes Extra `data:` media types allowed as `media`.
 * @param allowRelative Contexts that opt into relative URLs.
 * @return The kind of URL, or `undefined` when the baseline rejects it.
 */
export function classifyBaselineUrl(
  url: unknown,
  context: UrlContext,
  allowedMediaDataTypes?: readonly string[],
  allowRelative?: readonly UrlContext[],
): BaselineUrlKind | undefined {
  if (context !== 'media' && context !== 'navigation' && context !== 'embed') return undefined;
  if (typeof url !== 'string' || !url || UNSAFE_CHARACTERS.test(url)) return undefined;

  const scheme = SCHEME.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    if (url.startsWith('//')) return undefined;
    if (context === 'media') return 'relative';
    if (context === 'navigation' && allowRelative?.includes('navigation')) return 'relative';
    return undefined;
  }
  switch (scheme) {
    case 'http':
    case 'https':
      return HTTP_WITH_AUTHORITY.test(url) && hasUnambiguousHost(url) ? 'http' : undefined;
    case 'data':
      if (context !== 'media') return undefined;
      return isAllowedDataMediaUrl(url, allowedMediaDataTypes) ? 'data' : undefined;
    case 'mailto':
    case 'tel':
      return context === 'navigation' ? scheme : undefined;
    default:
      return undefined;
  }
}

/**
 * Returns the URL if it passes the baseline checks of
 * {@link classifyBaselineUrl}, or `undefined` if it does not.
 *
 * @param url The URL to check.
 * @param context How the renderer uses the URL.
 * @param allowedMediaDataTypes Extra `data:` media types allowed as `media`.
 * @param allowRelative Contexts opted into relative URLs.
 */
export function checkUrlBaseline(
  url: unknown,
  context: UrlContext,
  allowedMediaDataTypes?: readonly string[],
  allowRelative?: readonly UrlContext[],
): string | undefined {
  return classifyBaselineUrl(url, context, allowedMediaDataTypes, allowRelative) === undefined
    ? undefined
    : (url as string);
}

/**
 * Returns the host of an `http(s)` URL as written, without user info and
 * port, with percent-escapes decoded as the URL parser decodes them. Unlike
 * `URL.hostname`, it keeps non-ASCII characters and numeric IPv4 forms such
 * as `127.1` as they are, so callers can see what the parser would rewrite.
 *
 * @param url A URL that starts with `http://` or `https://`.
 * @return The host, or `undefined` if it has an invalid percent-escape.
 */
function rawHttpHost(url: string): string | undefined {
  const start = url.indexOf('//') + 2;
  const end = url.slice(start).search(/[/?#]/);
  const authority = end === -1 ? url.slice(start) : url.slice(start, start + end);
  if (authority.includes('@')) return undefined;
  let host: string;
  let portPart = '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) return undefined;
    host = authority.slice(0, close + 1);
    portPart = authority.slice(close + 1);
  } else {
    const colon = authority.indexOf(':');
    host = colon === -1 ? authority : authority.slice(0, colon);
    portPart = colon === -1 ? '' : authority.slice(colon);
  }
  if (portPart) {
    const port = portPart.startsWith(':') ? portPart.slice(1) : '';
    if (!/^(?:0|[1-9]\d{0,4})$/.test(port) || Number(port) > 65535) return undefined;
  }
  try {
    const decoded = decodeURIComponent(host);
    // Reject percent-encoded IPv6 brackets (e.g. `https://%5B::1%5D/`).
    if (!authority.startsWith('[') && (decoded.includes('[') || decoded.includes(']'))) {
      return undefined;
    }
    return decoded;
  } catch {
    return undefined;
  }
}

const DOTTED_DECIMAL_IPV4 =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;
/** Printable ASCII; the URL parser rejects the other ASCII hosts can't hold. */
const ASCII_HOST = /^[\x21-\x7e]+$/;

/**
 * Whether the host of an `http(s)` URL reads the same to every URL parser.
 * A host whose last label is a decimal or `0x` hexadecimal number must be a
 * dotted-decimal IPv4 address (four parts from 0 to 255, no leading zeros).
 * Browsers read shorthand, octal, and hexadecimal forms such as `127.1` as
 * other addresses and reject other hosts ending in a number, while other
 * parsers keep them as they are. A host with a non-ASCII character is
 * blocked too: browsers map some of them to digits and dots (`１２７.１`,
 * `127。1`) or drop them (a soft hyphen), by IDNA rules that other SDKs'
 * parsers don't follow.
 *
 * @param url A URL that starts with `http://` or `https://` and a host.
 * @return Whether the URL parses with a host that passes these checks.
 */
function hasUnambiguousHost(url: string): boolean {
  const host = rawHttpHost(url);
  if (host === undefined) return false;
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  if (!hostname || !ASCII_HOST.test(host)) return false;
  if (host.startsWith('[')) return true;
  // Like the URL parser, ignore one trailing dot (`127.0.0.1.`).
  const name = host.length > 1 && host.endsWith('.') ? host.slice(0, -1) : host;
  const labels = name.split('.');
  if (labels.some(label => label.length === 0)) return false;
  return !NUMERIC_LABEL.test(labels[labels.length - 1]) || DOTTED_DECIMAL_IPV4.test(name);
}

/**
 * The default policy: allows every URL that passes the built-in baseline
 * checks, unchanged.
 *
 * @example
 * ```ts
 * // Same as leaving `urlSecurityPolicy` unset, but also allows SVG data URLs.
 * new MessageProcessor([basicCatalog], undefined, {
 *   urlSecurityPolicy: new PermissiveUrlSecurityPolicy({
 *     allowedMediaDataTypes: ['image/svg+xml'],
 *   }),
 * });
 * ```
 */
export class PermissiveUrlSecurityPolicy implements UrlSecurityPolicy {
  readonly allowRelative: readonly Exclude<UrlContext, 'embed'>[];
  readonly allowedMediaDataTypes: readonly string[];

  /**
   * Creates a permissive policy.
   *
   * @param options Optional relative URL opt-ins and extra `data:` media types.
   */
  constructor(options: UrlSecurityPolicyOptions = {}) {
    const validated = validatePolicyOptIns(options);
    this.allowRelative = Object.freeze([...validated.allowRelative]);
    this.allowedMediaDataTypes = Object.freeze([...validated.allowedMediaDataTypes]);
  }

  /** {@inheritDoc UrlSecurityPolicy.sanitizeUrl} */
  sanitizeUrl(url: string, context: UrlContext, _info?: UrlCheckInfo): string | undefined {
    return checkUrlBaseline(url, context, this.allowedMediaDataTypes, this.allowRelative);
  }
}

/** The policy used where none is configured. */
export const DEFAULT_URL_SECURITY_POLICY: UrlSecurityPolicy = Object.freeze(
  new PermissiveUrlSecurityPolicy(),
);

/**
 * Checks a URL with the baseline, then the policy, then the baseline again on
 * what the policy returned. A policy that throws blocks the URL.
 *
 * Components and functions call `sanitizeUrl` on the context they receive
 * instead, which also reports blocked URLs. This is for code that checks URLs
 * outside a surface, such as an agent checking a payload before sending it.
 *
 * @param policy The policy to apply.
 * @param url The URL to check.
 * @param context How the renderer uses the URL.
 * @param info Where the URL comes from.
 * @return The URL to use, or `undefined` when it is blocked.
 */
export function applyUrlSecurityPolicy(
  policy: UrlSecurityPolicy,
  url: unknown,
  context: UrlContext,
  info?: UrlCheckInfo,
): string | undefined {
  let allowedMediaDataTypes: readonly string[] | undefined;
  let allowRelative: readonly UrlContext[] | undefined;
  try {
    ({allowedMediaDataTypes, allowRelative} = sanitizeCustomOptIns(policy));
  } catch {
    return undefined;
  }
  if (checkUrlBaseline(url, context, allowedMediaDataTypes, allowRelative) === undefined) {
    return undefined;
  }
  let result: unknown;
  try {
    result = policy.sanitizeUrl(url as string, context, info);
  } catch {
    return undefined;
  }
  if (typeof result !== 'string') return undefined;
  return result === url
    ? result
    : checkUrlBaseline(result, context, allowedMediaDataTypes, allowRelative);
}

/**
 * Returns a form of a URL that is safe to log. The path, query, fragment,
 * user info, and `data:` payload, any of which may carry exfiltrated data,
 * are dropped.
 *
 * - An `http(s)` URL whose host passes the baseline checks (and that has no
 *   unsafe characters) becomes `scheme://host[:port]`, with the host written
 *   as allowlists compare it: percent-decoded, lowercase, without one
 *   trailing dot, and IPv6 in compressed form. A default port is left out.
 * - Any other `http(s)` URL becomes its scheme alone, such as `https:`.
 * - A `data:` URL becomes `data:<media type>`, or `data:` without one.
 * - A relative URL becomes `relative`, a known scheme becomes `<scheme>:`, and
 *   any unknown scheme prefix becomes `other:`.
 *
 * @param url The URL to redact.
 */
export function redactUrl(url: string): string {
  const scheme = SCHEME.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined) return 'relative';
  if (scheme === 'data') {
    if (UNSAFE_CHARACTERS.test(url) || !hasDataCommaBeforeFragment(url)) return 'data:';
    const mediaType = DATA_MEDIA_TYPE.exec(url)?.[1];
    return mediaType ? `data:${mediaType.toLowerCase()}` : 'data:';
  }
  // The baseline's host checks keep out hosts that URL parsers read
  // differently (`127.1`, `faß.de`), which would otherwise redact to a host
  // the URL never named.
  if ((scheme === 'http' || scheme === 'https') && classifyBaselineUrl(url, 'navigation')) {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.endsWith('.') ? parsed.hostname.slice(0, -1) : parsed.hostname;
      if (host) return `${scheme}://${host}${parsed.port ? `:${parsed.port}` : ''}`;
    } catch {
      // Falls through to the scheme alone.
    }
  }
  if (scheme === 'http' || scheme === 'https' || KNOWN_REDACT_SCHEMES.has(scheme)) {
    return `${scheme}:`;
  }
  return 'other:';
}
