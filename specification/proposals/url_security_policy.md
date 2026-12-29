# Proposal: URL security policy

_Status: Draft_

_Author: Nan Yu_

_Created: 2026-11-10_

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

The allowed values are `media`, `navigation`, `embed`, and `none`. Catalog loading rejects any other value for `x-a2ui-url-context` (such as `"Media"` or a non-string value), so a typo can never leave a property unchecked. `none` marks a property whose name looks like a URL but whose value isn't one (for example a `urlLabel` text), so tooling that looks for unmarked URL properties can skip it. Note that `media`, `navigation`, and `embed` are distinct contexts with different baseline rules (`navigation` allows `mailto:`/`tel:` while `media` allows `data:`). Because catalog composition via `$ref`, `allOf`, `oneOf`, or `anyOf` can legitimately refine a reusable URL definition (for example, marking a `$ref` to a shared `media` definition as `embed`), conflicting annotations on the same property break ties deterministically (`embed` > `navigation` > `media` > `none`, with any explicit URL context winning over `none`) rather than rejecting composition, and recursive `#/$defs/` cycles are guarded so resolution always terminates. Note that this tie-break is not strictly monotonic across distinct explicit contexts (for example, `navigation` allows `mailto:`/`tel:` and may have a broader host list than `media`), so catalog authors should avoid combining distinct explicit contexts on a single property; evaluating conflicting explicit contexts as an intersection may be considered in a future revision.

The keyword is part of how catalogs are written, not part of the messages an agent sends:

1. The catalog author sets it once per URL property. Each SDK provides schema helpers so authors don't write the keyword by hand.
2. Agents never send it, and their payloads don't change. Agents can see it, though: it appears in the inline catalogs a renderer sends in its capabilities and in prompts that embed the catalog schema (such as the Direct JSON inference format). Agents and models must ignore the keyword and never emit it in a message.
3. Standard JSON Schema Draft 2020-12 validators ignore unknown extension keywords (strict-mode validators such as Ajv strict mode require registering `x-a2ui-url-context` as an allowed annotation keyword), so an SDK that doesn't know the keyword still accepts the catalog. It just doesn't apply the policy to that property.

**Never silently ignore invariant:** every `x-a2ui-url-context` annotation anywhere in a catalog must either be enforced at runtime or rejected loudly at catalog load time. Specifically, `x-a2ui-url-context` is supported on:

- top-level component `properties` (string or string-list such as `DynamicStringList`, where each string element is checked and blocked elements are omitted from the resolved list so non-nullable string-list types remain valid),
- nested `properties`, `items`, `additionalProperties` maps, `allOf`/`oneOf`/`anyOf` branches (including container-level `oneOf` unions combining an array or object schema that contains URL-marked items or properties with `DataBinding` or `FunctionCall`), and local `#/$defs/` `$ref` targets, and
- catalog `theme` properties (such as `$defs.theme.properties.iconUrl` in v0.9/v0.9.1).

Non-string resolved values (such as a number or object in a union with a marked string) are left unchanged, while every direct string element inside a marked string-list or mixed array (such as `[null, "https://attacker.example"]`) is checked (nested arrays are checked recursively only when their nested `items` schema is itself marked); components accepting a marked string property must ignore non-string values rather than coercing them to strings. Catalog loading permits non-`none` marks on schemas whose declared `type` is `"string"`, `"array"`, or a `type` array containing `"string"` or `"array"` (such as `["string", "null"]`), and rejects non-`none` marks placed directly on any other declared `type` (such as `"object"`, `"number"`, `"boolean"`, or `["number", "boolean"]`). A marked `type: "array"` schema is also rejected when its `items` schema declares a `type` that is neither `"string"` nor a `type` array containing `"string"` (`items: {"type": "number"}` is rejected, `items: {"type": ["string", "null"]}` is accepted); for an array of arrays, mark the nested `items` schema instead. Placement and `type` checks run after local `#/$defs/` `$ref` resolution (including when a mark sits beside a local `$ref` whose target declares an unsupported `type` such as `type: "object"`): any non-`none` mark (inline or reached through a local `#/$defs/` `$ref`) under any other JSON Schema keyword or placement (including `patternProperties`, `unevaluatedProperties`, `prefixItems`, `if`/`then`/`else`, `not`, `contains`, `dependentSchemas`, local `$ref`s outside `#/$defs/` such as `#/components/...`, or function `args`) is rejected at catalog load time. Offline loaders do not traverse external `$ref` documents (rejecting marks inside external documents only when resolving an already-bundled document) — only a mark written directly beside a `$ref` in the catalog document itself (such as beside `common_types.json#/$defs/DynamicString`) is enforced.

The published basic catalogs carry `"x-a2ui-url-context": "media"` directly on `Image.url`, `Video.url`, `AudioPlayer.url`, `Video.posterUrl` (v1), and `$defs.theme.properties.iconUrl` (v0.9/v0.9.1), so composed custom catalogs reusing basic components inherit URL enforcement automatically without hardcoded fallback tables.

## The baseline

Every policy runs a built-in baseline first. A host policy can narrow or rewrite what the baseline allows, but never widen it beyond the two explicit baseline opt-ins (`allowedMediaDataTypes` and `allowRelative`).

The baseline blocks a URL that:

1. Is empty.
2. Contains an ASCII control character (U+0000 to U+001F, U+007F), a C1 control character (U+0080 to U+009F), an ASCII space, any Unicode `White_Space` character, or any Unicode format character (`Cf`, including BOM U+FEFF) anywhere. URL parsers and language trims drop or strip these, which lets `java\tscript:` or leading `\uFEFF` hide a scheme or alter a port. A URL that contains them is blocked rather than cleaned up.
3. Contains a backslash anywhere. Browsers read `\` as `/`, so `/\evil.example` reaches another host.
4. Uses `http:` or `https:` without `//` followed by a non-empty host (such as `https:evil.example` or `https:///evil.example`), or includes userinfo (`@` in the authority, such as `https://user:pass@example.com` or `https://good.example@evil.example`).
5. Starts with `//` (a protocol-relative URL, which reaches another host).
6. Uses `http:` or `https:` with a host that is not either (a) a literal, unencoded RFC 4291 IPv6 address in `[...]` without a zone ID (so percent-encoded brackets such as `https://%5B::1%5D/` and zoned literals such as `[fe80::1%25eth0]` are rejected), or (b) a hostname that, after percent-decoding, has no malformed `%` escapes, no ASCII controls or whitespace, none of the WHATWG forbidden host characters (` `, `#`, `%`, `/`, `:`, `<`, `>`, `?`, `@`, `[`, `\`, `]`, `^`, `|`), and — after dropping at most one trailing dot (and remaining non-empty, so a bare `.` host is rejected) — has no empty labels (such as `.example.com`, `a..b`, or `example.com..`) and no numeric last label (ASCII digits, `0x`/`0X` alone, or `0x`/`0X` followed by hex digits) unless it is a dotted-decimal IPv4 address with four parts from 0 to 255 and no leading zeros; or has an invalid port (an empty port such as `https://example.com:/`, non-ASCII-digit port, leading-zero port such as `:0443` except `:0`, or port above `65535`). IPv4-mapped IPv6 addresses compare and redact in WHATWG hex form (`[::ffff:7f00:1]`) and do not match bare IPv4 entries.
7. Uses `http:` or `https:` with a host that contains a non-ASCII character after percent-decoding, such as `faß.de` or `１２７.１`. Browsers convert such hosts with IDNA rules that SDK URL parsers don't all follow, and some of them (fullwidth digits and dots, soft hyphens) become numeric IPv4 hosts. Write the punycode form (`xn--fa-hia.de`) instead.

Scheme names compare without regard to case. A URL without a scheme (a scheme is ASCII letters `A-Za-z`, ASCII digits `0-9`, `+`, `-`, or `.`, starting with an ASCII letter and followed by `:`) is relative. What passes depends on the context:

| Context      | Allowed                                                                                                                                                                                                                                                                                                                           |
| :----------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media`      | `http(s)` URLs with a host; `data:` URLs containing `,` before any `#` whose media type before the first `;` or `,` (matched case-insensitively as RFC 9110 `type/subtype` tokens excluding `#`) is `image/*`, `audio/*`, or `video/*` (excluding `image/svg+xml`) or explicitly listed in `allowedMediaDataTypes`; relative URLs |
| `navigation` | `http(s)` URLs with a host; `mailto:`; `tel:` (relative URLs are blocked by default unless explicitly opted in via `allowRelative`)                                                                                                                                                                                               |
| `embed`      | `http(s)` URLs with a host                                                                                                                                                                                                                                                                                                        |

Everything else is blocked, including `javascript:`, `vbscript:`, `file:`, `blob:`, relative URLs in `navigation` (without `allowRelative`) and `embed`, and `data:` URLs outside `media`. SVG `data:` URLs are blocked by default because SVG can carry script and links.

An allowed URL is returned exactly as written. The policy doesn't trim, normalize, or re-serialize it.

## Policies

Each core SDK provides two ready-made policies.

The permissive policy is the default. It allows every URL the baseline allows. It accepts two optional baseline opt-ins:

- `allowedMediaDataTypes`: opts into specific additional `data:` media types (such as `image/svg+xml`) in the `media` context, matched case-insensitively without parameters; invalid media-type entries (not `type/subtype` tokens excluding `#`) are rejected at policy construction. Hosts should only list media types safe to render in passive media elements and avoid active document types such as `text/html`.
- `allowRelative`: lists contexts (`media` and/or `navigation`) that opt into relative URLs (`navigation` is blocked by default; `media` is already allowed in the permissive baseline; `embed` never allows relative URLs and passing `embed` in `allowRelative` is rejected at policy construction). Note that `catalogs/basic/v1/catalog.json` keeps `format: "uri"` on `openUrl.args.url`, so literal relative `navigation` URLs require a catalog schema allowing `uri-reference` while data-bound relative URLs work with `allowRelative: ["navigation"]`.

The allowlist policy adds a host list per context, defaults to HTTPS-only and fail-closed for omitted contexts, and accepts `allowedMediaDataTypes` and `allowRelative` too:

1. An omitted context defaults to an empty host list (`[]`), failing closed for `http(s)` and relative URLs in that context so configuring `media` never accidentally leaves `navigation` or `embed` open.
2. An `http(s)` URL passes only if its host matches an entry in that context's list **and** its scheme is `https:` (or `http:` when that context is listed in `allowHttp`). An empty list matches nothing.
3. An entry is a hostname (satisfying the baseline hostname rules, with no `*` and no trailing dot), a `*.domain` wildcard (single leading `*.` followed by a suffix satisfying the baseline hostname rules: at least two non-empty ASCII labels, no `*`, no leading or trailing dot, and no numeric last label), an IPv4 address, or a bracketed IPv6 address, each optionally followed by `:port` (ASCII digits `0` to `65535` without leading zeros except `0`). Matching strips one trailing dot from the URL host; trailing dots on entries are rejected.
   1. A hostname entry matches that host on any port.
   2. A `host:port` entry matches only that host and port, even when the port is the scheme's default: `example.com:443` matches `https://example.com/` but not `http://example.com/`.
   3. `*.example.com` matches subdomains at any depth (`a.example.com`, `a.b.example.com`) but not `example.com` itself, and not hosts such as `evil-example.com` or `example.com.evil.com`. Hosts should avoid wildcarding public suffixes or multi-tenant hosting domains (such as `*.co.uk`, `*.github.io`, or `*.appspot.com`), where third parties control subdomains.
   4. Hosts compare without regard to case.
   5. Entries match hosts written in ASCII only. A host with non-ASCII characters never matches an entry; the baseline already blocks it (item 7). Hosts that need an internationalized name list and use its punycode form. A policy rejects an entry with non-ASCII characters when it is created. Hosts are percent-decoded before matching.
   6. An IPv6 entry such as `[::1]` matches the same address written in any valid form, such as `[0:0::1]`.
   7. A policy rejects, when it is created, an entry that can never match a URL the baseline allows: a URL or path instead of a host, userinfo, a percent-escape, a leading dot, a bare or mid-label `*` (`*`, `foo*.example.com`), a numeric host the baseline blocks (`127.1`), a wildcard over an IP address or numeric last label (`*.10.0.0.1`, `*.example.123`), or a port that isn't a number from 0 to 65535 written in ASCII digits.
4. Relative URLs are blocked in every context unless the host opts in for `media` and/or `navigation` via `allowRelative` (`embed` never allows relative URLs and is rejected at policy construction). Policy-construction validation of malformed `allowedMediaDataTypes` entries and `allowRelative: ["embed"]` is verified by per-SDK unit tests (while `url_policy_entries` in the conformance suite covers host-list entries).
5. `data:`, `mailto:`, and `tel:` URLs have no host, so host lists don't apply to them. They still pass only in the contexts the baseline allows.
6. An optional rewrite per context changes an allowed URL, for example to send media through a proxy. The rewrite hook receives every URL that passed the baseline and host check (including allowed `data:`, `mailto:`, `tel:`, and relative URLs); returning an absent/`null` value or throwing blocks the URL. The baseline then checks the rewritten URL again, so a rewrite can't produce a URL the baseline blocks (because the baseline allows relative URLs in `media`, a relative rewrite output such as `/proxy?u=...` passes in `media` even without `allowRelative: ["media"]`, passes in `navigation` only with `allowRelative: ["navigation"]`, and is blocked in `embed`).

**Custom `UrlSecurityPolicy` contract:** Hosts may also supply a custom `UrlSecurityPolicy` implementation (for example, wrapping `AllowlistUrlSecurityPolicy`). Every SDK enforces the policy through a central `applyUrlSecurityPolicy` wrapper that:

1. Runs the built-in baseline first (reading any optional `allowedMediaDataTypes` and `allowRelative` opt-ins from the policy; as with the built-in policies, a policy whose `allowRelative` contains `"embed"` or whose `allowedMediaDataTypes` contains a malformed entry is rejected when the message processor is created, so a custom policy can never widen the baseline),
2. Calls the policy's sanitize method and treats a thrown exception or non-string / absent return as blocked, and
3. Re-runs the built-in baseline on the returned URL whenever it differs from the input, guaranteeing a custom policy can never widen the baseline.

The order for every URL is: baseline, then the policy (host check, then rewrite), then the baseline again on a rewritten URL.

## How SDKs apply the policy

1. The host app sets one policy on the message processor. Every surface the processor creates uses it (across v0.9, v0.9.1, and v1.0 surfaces), and leaving it unset means the permissive policy (kept as the default for backward compatibility with existing renderers; hosts must configure an allowlist policy to block arbitrary-host exfiltration).
2. When the resolver resolves a property marked with `x-a2ui-url-context`, it passes the final value through the policy before the component sees it. Values built from data bindings or `formatString` are checked after they resolve, and checked again whenever they change.
3. A blocked URL resolves to no value (or is omitted from the containing array whenever either the array schema — such as `DynamicStringList` — or its `items` schema is marked). Components show their empty state without making a request. The policy never substitutes a placeholder such as `about:blank`.
4. A URL is checked once. When both an array schema and its `items` schema carry `x-a2ui-url-context`, the resolver merges them via the tie-break order (`embed` > `navigation` > `media` > `none`) so each string element is checked once. A value the resolver already checked isn't checked again by component code, so a rewritten URL that points at a proxy doesn't need the proxy's host on the list.
5. After the user-activation check passes, `openUrl` checks its resolved string URL in the `navigation` context before calling the host's open-URL handler (missing or non-string values fail as invalid arguments). A blocked URL fails with the error code `URL_BLOCKED` and never reaches the host's open-URL handler. The handler only sees allowed URLs and is for presentation, such as a confirmation dialog, not for security decisions.
6. Components and functions that build a URL themselves, such as a Markdown renderer or a chart that loads data, call the policy through the context object they already receive.
7. When a v0.9 or v0.9.1 `createSurface` supplies a `theme` object and the surface's catalog declares a `theme` schema, properties marked with `x-a2ui-url-context` (for example `$defs.theme.properties.iconUrl` marked `media`) are checked against the policy before the surface exposes `theme`. A blocked theme URL property is omitted from the resolved `theme` (it does not reject `createSurface`) and emits a local-only `URL_BLOCKED` warning. v1.0 surfaces have no `theme`, so this step does not apply to them.

## Reporting blocked URLs

A blocked component-prop or theme URL produces a **local-only** `URL_BLOCKED` warning on the surface warning channel (never sent as an outbound wire error to the agent, as v1.0 wire errors have no warning severity). A blocked `openUrl` call produces a `URL_BLOCKED` error on the surface error channel (and if a host forwards local function failures to the agent over the v1.0 wire error channel, it reports `EXECUTION_ERROR` per `a2ui_protocol.md`). Neither channel ever carries the raw URL itself, only a redacted form:

1. An `http(s)` URL with no unsafe characters (baseline items 2 and 3, anywhere in the URL) that starts with `scheme://`, has no `@` userinfo in the authority, and whose host and optional numeric port (`0` to `65535`, without empty ports or leading zeros except `:0`) pass the baseline checks redacts to lowercase `scheme://host[:port]`. The host is written as the allowlist compares it: percent-decoded, lowercase, with one trailing dot dropped, and IPv6 addresses in compressed form (IPv4-mapped IPv6 in WHATWG hex form). A default port (`80` for `http`, `443` for `https`) is left out.
2. Any other `http(s)` URL redacts to its lowercase scheme alone (`http:` or `https:`).
3. A `data:` URL with no unsafe characters anywhere in the URL, containing `,` before any `#`, and starting with a valid RFC 9110 `type/subtype` token pair (excluding `#`) terminated by `;` or `,` redacts to lowercase `data:type/subtype`; any other `data:` URL redacts to `data:`. Known non-`http(s)`/`data:` schemes (`javascript`, `vbscript`, `file`, `blob`, `ftp`, `mailto`, `tel`) redact to lowercase `scheme:`. Any other leading scheme-like prefix (`[A-Za-z][A-Za-z0-9+.-]*:`) redacts to `other:` (so a prompt-injected binding like `${/token}:x` cannot echo a secret prefix into warning logs), and any input without a leading scheme (including empty strings, `//...`, or inputs with leading whitespace) redacts to `relative`.

Userinfo, path, query, fragment, and `data:` payloads never appear in a report. Note that the normalized host and `data:` media type still come from the blocked URL (and could carry bound values such as `https://${/token}.evil.example/` or `data:${/a}/${/b},x`), so hosts should treat `URL_BLOCKED` warning and error messages as untrusted text.

## Compatibility and rollout

The default permissive policy runs the built-in baseline, which tightens legacy behaviors (behaviors that `catalogs/basic/{v1,v0_9,v0_9_1}/basic_catalog_implementation_guide.md` prescribed before this proposal, and others that the SDK media sanitizers accepted):

- Leading/trailing whitespace and unencoded spaces, control characters, backslashes, and userinfo are blocked rather than trimmed or passed through.
- `data:` URLs are limited to safe `image/*` (excluding `image/svg+xml`), `audio/*`, and `video/*` in `media` unless opted in via `allowedMediaDataTypes`.
- Non-ASCII hosts must be Punycode-encoded (ASCII), shorthand numeric hosts (`127.1`) are blocked, and empty or leading-zero ports (except `:0`) are blocked.
- Relative `openUrl` URLs are blocked unless opted in via `allowRelative: ["navigation"]` (and `mailto:`/`tel:` are now allowed by baseline in `navigation`).

Hosts using strict JSON Schema validators (such as Ajv strict mode) should register `x-a2ui-url-context` as an allowed annotation keyword. The three basic catalog implementation guides now follow this proposal for URL validation; they describe the rules the SDKs enforce once the policy implementation lands. `catalogs/foundation/v1/catalog.json` is not marked yet, which is tracked under #4045, so the Foundation catalog's `Image.url` is not checked until then. Any other catalog needs its own marks: a URL property without a mark is not checked.

## Out of scope

1. Deprecated v0.8 catalogs and surfaces (v0.8 catalogs carry no `x-a2ui-url-context` marks; hosts requiring URL allowlisting should not register v0.8 catalogs).
2. Data sent back to the agent the app already talks to (actions, data model sync, agent function calls).
3. URLs a component fetches without going through a property or the policy, such as a third-party SDK that loads its own resources. A platform Content Security Policy is the backstop for those.
4. Disabling hostless baseline schemes (`mailto:`, `tel:`, `data:`) in `AllowlistUrlSecurityPolicy`. Host lists govern network hosts; hosts that want to disable `mailto:`, `tel:`, or `data:` completely can wrap `AllowlistUrlSecurityPolicy` in a custom `UrlSecurityPolicy`.
5. Open redirects or fetch-through/proxy endpoints on allowlisted hosts. Policy checks inspect only the initial URL before the request or navigation begins, so an allowlisted host that redirects to an untrusted origin is not blocked by the policy.
