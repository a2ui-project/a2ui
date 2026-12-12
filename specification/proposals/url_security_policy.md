# Proposal: URL security policy

_Status: Draft_

_Tracking issue: [#4045](https://github.com/a2ui-project/a2ui/issues/4045)_

## Problem

A renderer loads, opens, or embeds URLs that an agent supplies. `Image`, `Video`, and `AudioPlayer` fetch their URL as soon as they render, `openUrl` opens a page after a click, and custom components can do either. Today each SDK checks only the URL scheme, and each path does it separately. An agent that has been prompt-injected can therefore put data from the data model into a URL on any host, and the renderer sends it there.

This proposal defines one URL security policy that every core SDK applies the same way. The conformance suite [`conformance/core/url_security_policy.yaml`](../../conformance/core/url_security_policy.yaml) is the executable form of the rules below.

## URL contexts

Each URL is checked in one of three contexts, which describe how the renderer uses it:

1. `media`: loaded automatically, without a user action. Examples are `Image.url`, `Video.url`, `Video.posterUrl`, and `AudioPlayer.url`.
2. `navigation`: opened after a user action. `openUrl` checks its URL in this context.
3. `embed`: embedded in the surface.

## Marking URL properties in a catalog

A catalog marks a component property that holds a URL with the `x-a2ui-url-context` keyword, next to the property's type:

```json
"imageUrl": {
  "$ref": "common_types.json#/$defs/DynamicString",
  "x-a2ui-url-context": "media"
}
```

The allowed values are `media`, `navigation`, `embed`, and `none`. Catalog loading rejects any other value for `x-a2ui-url-context` (such as `"Media"`), so a typo can never leave a property unchecked. `none` marks a property whose name looks like a URL but whose value isn't one (for example a `urlLabel` text), so tooling that looks for unmarked URL properties can skip it. When a property combines multiple schemas via `$ref`, `allOf`, `oneOf`, or `anyOf`, the strictest declared context applies (`embed` > `navigation` > `media` > `none`), and recursive `#/$defs/` cycles are guarded so resolution always terminates. Derived catalogs (such as `Catalog.derive()` on a basic catalog) retain the basic catalog's built-in URL marks.

The keyword is part of how catalogs are written, not part of the messages an agent sends:

1. The catalog author sets it once per URL property. Each SDK provides schema helpers so authors don't write the keyword by hand.
2. Agents never send it, and their payloads don't change.
3. JSON Schema validators ignore keywords that start with `x-`, so an SDK that doesn't know the keyword still accepts the catalog. It just doesn't apply the policy to that property.

The keyword can mark a string property, a string-list property (such as `DynamicStringList`, where each string element is checked and a blocked element resolves to `null` at its index), or a property nested inside objects, arrays (`items`), maps (`additionalProperties`), `allOf`/`oneOf`/`anyOf` branches, and local `#/$defs/` references. Non-string resolved values (other than lists of strings) are left unchanged so union properties combining a marked URL string with a non-string variant keep their non-string values; components accepting a marked string property must ignore non-string values rather than coercing them to strings. The published basic catalogs don't carry the keyword yet. Until they do, each SDK treats the basic catalog's `Image.url`, `Video.url`, `Video.posterUrl`, and `AudioPlayer.url` as `media` through a built-in list.

## The baseline

Every policy runs a built-in baseline first. A host policy can narrow or rewrite what the baseline allows, but never widen it.

The baseline blocks a URL that:

1. Is empty.
2. Contains an ASCII control character (U+0000 to U+001F, U+007F), an ASCII space, or any Unicode whitespace character anywhere. URL parsers drop or trim these, which lets `java\tscript:` or leading whitespace hide a scheme or alter a port. A URL that contains them is blocked rather than cleaned up.
3. Contains a backslash anywhere. Browsers read `\` as `/`, so `/\evil.example` reaches another host.
4. Uses `http:` or `https:` without `//` followed by a non-empty host (such as `https:evil.example` or `https:///evil.example`), or includes userinfo (`@` in the authority, such as `https://user:pass@example.com` or `https://good.example@evil.example`).
5. Starts with `//` (a protocol-relative URL, which reaches another host).
6. Uses `http:` or `https:` with a host that is not either (a) a literal, unencoded RFC 4291 IPv6 address in `[...]` without a zone ID (so percent-encoded brackets such as `https://%5B::1%5D/` and zoned literals such as `[fe80::1%25eth0]` are rejected), or (b) a hostname that, after percent-decoding, has no malformed `%` escapes, no ASCII controls or whitespace, none of the WHATWG forbidden host characters (` `, `#`, `%`, `/`, `:`, `<`, `>`, `?`, `@`, `[`, `\`, `]`, `^`, `|`), no empty labels (such as `.example.com`, `a..b`, or `example.com..`), and no numeric last label (after dropping at most one trailing dot: ASCII digits, `0x`/`0X` alone, or `0x`/`0X` followed by hex digits) unless it is a dotted-decimal IPv4 address with four parts from 0 to 255 and no leading zeros; or has an invalid port (an empty port such as `https://example.com:/`, non-ASCII-digit port, leading-zero port such as `:0443` except `:0`, or port above `65535`). IPv4-mapped IPv6 addresses compare and redact in WHATWG hex form (`[::ffff:7f00:1]`) and do not match bare IPv4 entries.
7. Uses `http:` or `https:` with a host that contains a non-ASCII character after percent-decoding, such as `faß.de` or `１２７.１`. Browsers convert such hosts with IDNA rules that SDK URL parsers don't all follow, and some of them (fullwidth digits and dots, soft hyphens) become numeric IPv4 hosts. Write the punycode form (`xn--fa-hia.de`) instead.

Scheme names compare without regard to case. A URL without a scheme (a scheme is letters, digits, `+`, `-`, or `.`, starting with a letter and followed by `:`) is relative. What passes depends on the context:

| Context      | Allowed                                                                                                                                                                                                                                                                                           |
| :----------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `media`      | `http(s)` URLs with a host; `data:` URLs containing `,` whose media type before the first `;` or `,` (matched case-insensitively as `type/subtype` with non-empty tokens) is `image/*`, `audio/*`, or `video/*`, except `image/svg+xml` unless `allowedMediaDataTypes` includes it; relative URLs |
| `navigation` | `http(s)` URLs with a host; `mailto:`; `tel:`; relative URLs                                                                                                                                                                                                                                      |
| `embed`      | `http(s)` URLs with a host                                                                                                                                                                                                                                                                        |

Everything else is blocked, including `javascript:`, `vbscript:`, `file:`, `blob:`, and `data:` URLs outside `media`. SVG `data:` URLs are blocked by default because SVG can carry script and links. Note that `catalogs/basic/v1/catalog.json` currently constrains literal `openUrl.args.url` to `format: "uri"`; relaxing it to `format: "uri-reference"` for literal relative URLs is planned alongside the `x-a2ui-url-context` catalog update.

An allowed URL is returned exactly as written. The policy doesn't trim, normalize, or re-serialize it.

## Policies

Each core SDK provides two ready-made policies.

The permissive policy is the default. It allows every URL the baseline allows. Its one option, `allowedMediaDataTypes`, opts into specific additional `data:` media types (such as `image/svg+xml`) in the `media` context, matched case-insensitively without parameters; hosts should only list media types safe to render in passive media elements and avoid active document types such as `text/html`.

The allowlist policy adds a host list per context, defaults to HTTPS-only and fail-closed for omitted contexts, and accepts `allowedMediaDataTypes` too:

1. An omitted context defaults to an empty host list (`[]`), failing closed for `http(s)` and relative URLs in that context so configuring `media` never accidentally leaves `navigation` or `embed` open.
2. An `http(s)` URL passes only if its host matches an entry in that context's list **and** its scheme is `https:` (or `http:` when that context is listed in `allowHttp`). An empty list matches nothing.
3. An entry is a hostname, a `*.domain` wildcard (single leading `*.` followed by at least two non-empty ASCII labels, with no other `*`), an IPv4 address, or a bracketed IPv6 address, each optionally followed by `:port` (ASCII digits `0` to `65535` without leading zeros except `0`). Matching strips one trailing dot from the URL host; trailing dots on entries are rejected.
   1. A hostname entry matches that host on any port.
   2. A `host:port` entry matches only that host and port, even when the port is the scheme's default: `example.com:443` matches `https://example.com/` but not `http://example.com/`.
   3. `*.example.com` matches subdomains at any depth (`a.example.com`, `a.b.example.com`) but not `example.com` itself, and not hosts such as `evil-example.com` or `example.com.evil.com`.
   4. Hosts compare without regard to case.
   5. Entries match hosts written in ASCII only. A host with non-ASCII characters never matches an entry; the baseline already blocks it (item 7). Hosts that need an internationalized name list and use its punycode form. A policy rejects an entry with non-ASCII characters when it is created. Hosts are percent-decoded before matching.
   6. An IPv6 entry such as `[::1]` matches the same address written in any valid form, such as `[0:0::1]`.
   7. A policy rejects, when it is created, an entry that can never match a URL the baseline allows: a URL or path instead of a host, userinfo, a percent-escape, a leading dot, a numeric host the baseline blocks (`127.1`), a wildcard over an IP address (`*.10.0.0.1`), or a port that isn't a number from 0 to 65535 written in ASCII digits.
4. Relative URLs are blocked in every context unless the host opts in for that context via `allowRelative`.
5. `data:`, `mailto:`, and `tel:` URLs have no host, so host lists don't apply to them. They still pass only in the contexts the baseline allows.
6. An optional rewrite per context changes an allowed URL, for example to send media through a proxy. The rewrite runs after the host check, and the baseline then checks the rewritten URL again, so a rewrite can't produce a URL the baseline blocks.

The order for every URL is: baseline, then the policy (host check, then rewrite), then the baseline again on a rewritten URL.

## How SDKs apply the policy

1. The host app sets one policy on the message processor. Every surface the processor creates uses it (across v0.9, v0.9.1, and v1.0 surfaces), and leaving it unset means the permissive policy (kept as the default for backward compatibility with existing renderers; hosts must configure an allowlist policy to block arbitrary-host exfiltration).
2. When the resolver resolves a property marked with `x-a2ui-url-context`, it passes the final value through the policy before the component sees it. Values built from data bindings or `formatString` are checked after they resolve, and checked again whenever they change.
3. A blocked URL resolves to no value (or `null` at that element's index inside a string list). Components show their empty state without making a request. The policy never substitutes a placeholder such as `about:blank`.
4. A URL is checked once. A value the resolver already checked isn't checked again by component code, so a rewritten URL that points at a proxy doesn't need the proxy's host on the list.
5. After the user-activation check passes, `openUrl` checks its resolved string URL in the `navigation` context before calling the host's open-URL handler (missing or non-string values fail as invalid arguments). A blocked URL fails with the error code `URL_BLOCKED` and never reaches the host's open-URL handler. The handler only sees allowed URLs and is for presentation, such as a confirmation dialog, not for security decisions.
6. Components and functions that build a URL themselves, such as a Markdown renderer or a chart that loads data, call the policy through the context object they already receive.

## Reporting blocked URLs

A blocked URL produces a local-only `URL_BLOCKED` diagnostic on the surface warning channel (not sent outbound to the agent), or for `openUrl` a `URL_BLOCKED` error, that never carries the URL itself, only a redacted form:

1. An `http(s)` URL with no unsafe characters (baseline items 2 and 3, anywhere in the URL) that starts with `scheme://`, has no `@` userinfo in the authority, and whose host and optional numeric port (`0` to `65535`, without empty or leading-zero ports) pass the baseline checks redacts to lowercase `scheme://host[:port]`. The host is written as the allowlist compares it: percent-decoded, lowercase, with one trailing dot dropped, and IPv6 addresses in compressed form (IPv4-mapped IPv6 in WHATWG hex form). A default port (`80` for `http`, `443` for `https`) is left out.
2. Any other `http(s)` URL redacts to its lowercase scheme alone (`http:` or `https:`).
3. A `data:` URL with no unsafe characters anywhere in the URL, containing `,`, and starting with a valid RFC 9110 `type/subtype` token pair terminated by `;` or `,` redacts to lowercase `data:type/subtype`; any other `data:` URL redacts to `data:`. Other schemes redact to lowercase `scheme:`, and any input without a leading scheme (including empty strings, `//...`, or inputs with leading whitespace) redacts to `relative`.

Userinfo, path, query, fragment, and `data:` payloads never appear in a report.

## Out of scope

1. Data sent back to the agent the app already talks to (actions, data model sync, agent function calls).
2. URLs a component fetches without going through a property or the policy, such as a third-party SDK that loads its own resources. A platform Content Security Policy is the backstop for those.
3. Disabling hostless baseline schemes (`mailto:`, `tel:`, `data:`) in `AllowlistUrlSecurityPolicy`. Host lists govern network hosts; hosts that want to disable `mailto:`, `tel:`, or `data:` completely can wrap `AllowlistUrlSecurityPolicy` in a custom `UrlSecurityPolicy`.
