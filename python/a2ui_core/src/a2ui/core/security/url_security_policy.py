# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""The URL security policy contract, its baseline, and the permissive policy."""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, fields, replace
import ipaddress
import re
from typing import Final, Literal, Protocol, runtime_checkable
import unicodedata
from urllib.parse import unquote, urlsplit

UrlContext = Literal["media", "navigation", "embed"]
"""How a renderer uses a URL, which decides the rules it is checked against.

- `"media"`: loaded automatically without a click, such as an image, video,
  or audio source.
- `"navigation"`: opened when the user acts, such as a link or `openUrl`.
- `"embed"`: embedded in the surface.
"""

UrlContextAnnotation = Literal["media", "navigation", "embed", "none"]
"""The URL context a catalog property declares with `x-a2ui-url-context`.

`"none"` states that a property is not a URL, even if its name looks like one
or a built-in list would treat it as one.
"""

URL_CONTEXTS: Final[tuple[UrlContext, ...]] = ("media", "navigation", "embed")
"""Every URL context, in a stable order."""

_URL_CONTEXT_ANNOTATIONS: Final[frozenset[str]] = frozenset({*URL_CONTEXTS, "none"})

UrlPropertyMap = Mapping[str, Mapping[str, Mapping[str, UrlContextAnnotation]]]
"""URL properties of catalogs that a host can't annotate itself.

Keyed by catalog ID, then component type, then property name, for example
`{"https://maps.example.com/catalog.json": {"MapTile": {"tileUrl": "media"}}}`.
"""


@dataclass(frozen=True, kw_only=True)
class UrlCheckInfo:
    """Details about where a URL comes from, for logging and per-component rules.

    Contexts fill in what they know: `ComponentContext.sanitize_url` adds the
    surface, catalog, component type, and component ID, and the resolver adds
    the property name.

    Attributes:
        surface_id: Identifier of the surface the URL appears on.
        catalog_id: Identifier of the catalog of the component or function
            using the URL.
        component_type: Type of the component using the URL, such as `"Image"`.
        component_id: Identifier of the component instance using the URL.
        property_name: Name of the property holding the URL. Nested properties
            are written as a path, with `[]` for list items, such as
            `"items[].imageUrl"`.
        function_name: Name of the function using the URL, such as `"openUrl"`.
    """

    surface_id: str | None = None
    catalog_id: str | None = None
    component_type: str | None = None
    component_id: str | None = None
    property_name: str | None = None
    function_name: str | None = None


def merge_url_check_info(
    base: UrlCheckInfo, overrides: UrlCheckInfo | None
) -> UrlCheckInfo:
    """Returns `base` with the fields `overrides` sets replacing its own.

    Package-internal.
    """
    if overrides is None:
        return base
    changes = {
        f.name: getattr(overrides, f.name)
        for f in fields(overrides)
        if getattr(overrides, f.name) is not None
    }
    return replace(base, **changes) if changes else base


@runtime_checkable
class UrlSecurityPolicy(Protocol):
    """Decides which URLs a renderer may load, open, or embed.

    Set one on `MessageProcessorOptions.url_security_policy`. Every URL a
    policy sees has already passed the built-in baseline checks, and whatever
    it returns is checked by the baseline again, so a policy can only narrow
    or rewrite what the baseline allows.

    A policy may also define two optional attributes, which the SDK reads when
    present:

    - `allowed_media_data_types` (`Sequence[str]`): extra `data:` media types
      (such as `"image/svg+xml"`) allowed as `"media"`, matched
      case-insensitively without parameters.
    - `url_properties` (`UrlPropertyMap`): URL properties of catalogs the host
      can't annotate. An entry there wins over a catalog's own
      `x-a2ui-url-context` annotation.
    """

    def sanitize_url(
        self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
    ) -> str | None:
        """Returns the URL to use, possibly rewritten, or None to block it.

        Args:
            url: The URL, exactly as the agent or data model gave it.
            context: How the renderer uses the URL.
            info: Where the URL comes from, when known.

        Returns:
            The URL to use, or None when it is blocked.
        """
        ...


# ASCII control characters, space, DEL, and backslashes. URL parsers strip or
# ignore controls/whitespace and browsers treat backslashes as path separators,
# either of which can hide a different host from a check.
_ASCII_UNSAFE_CHARACTERS: Final = re.compile(r"[\x00-\x20\x7f\\]")
_PORT_DIGITS: Final = re.compile(r"^(?:0|[1-9][0-9]*)$")
_SCHEME: Final = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.\-]*):")
# `https://` followed by a host, not by another slash (which a URL parser
# would otherwise skip, turning `https:///evil.example` into a host).
_HTTP_WITH_AUTHORITY: Final = re.compile(r"^https?://[^/?#]", re.IGNORECASE)
_DATA_MEDIA_TYPE_WITH_SEP: Final = re.compile(
    r"^data:([a-z0-9!#$&^_.+\-]+/[a-z0-9!#$&^_.+\-]+)[;,]", re.IGNORECASE
)
# Code points a host may not contain once percent-decoded, besides controls.
_FORBIDDEN_HOST_CHARACTERS: Final = re.compile(r"[\x00-\x20\x7f #%/<>?@\[\\\]^|]")
_DEFAULT_PORTS: Final[dict[str, int]] = {"http": 80, "https": 443}
# A last host label that makes URL parsers read the host as an IPv4 number.
_NUMERIC_LABEL: Final = re.compile(r"^(?:[0-9]+|0[xX][0-9a-fA-F]*)$")
# One part of a dotted-decimal IPv4 address: 0 to 255 without leading zeros.
_IPV4_PART: Final = re.compile(r"^(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$")


def _has_unsafe_character(url: str) -> bool:
    """Whether `url` contains a control, whitespace, format (Cf), or backslash."""
    if _ASCII_UNSAFE_CHARACTERS.search(url):
        return True
    if url.isascii():
        return False
    return any(
        ch.isspace() or "\x80" <= ch <= "\x9f" or unicodedata.category(ch) == "Cf"
        for ch in url
    )


BaselineUrlKind = Literal["http", "relative", "data", "mailto", "tel"]
"""The scheme-level kind of a URL that passed the baseline checks."""


def check_url_context(context: object) -> UrlContext:
    """Returns `context` if it names a URL context.

    Package-internal.

    Raises:
        ValueError: If `context` is not `"media"`, `"navigation"`, or `"embed"`.
    """
    if context not in URL_CONTEXTS:
        raise ValueError(
            f"Unknown URL context {context!r}: use 'media', 'navigation', or 'embed'."
        )
    return context


def is_url_context_annotation(value: object) -> bool:
    """Whether a value is `"media"`, `"navigation"`, `"embed"`, or `"none"`.

    Package-internal.
    """
    return isinstance(value, str) and value in _URL_CONTEXT_ANNOTATIONS


def _validate_component_url_properties(
    catalog_id: str,
    component_name: str,
    props: Mapping[str, UrlContextAnnotation],
) -> None:
    for prop_name, url_context in props.items():
        if not is_url_context_annotation(url_context):
            raise ValueError(
                f"Invalid URL context {url_context!r} for"
                f" {catalog_id}/{component_name}.{prop_name}: use"
                " 'media', 'navigation', 'embed', or 'none'."
            )


def validate_url_properties(url_properties: UrlPropertyMap | None) -> None:
    """Validates every URL context annotation in a `url_properties` map.

    Package-internal.
    """
    if not url_properties:
        return
    for catalog_id, components in url_properties.items():
        if not isinstance(components, Mapping):
            continue
        for component_name, props in components.items():
            if isinstance(props, Mapping):
                _validate_component_url_properties(catalog_id, component_name, props)


def _normalize_ipv6_host(host: str) -> str | None:
    try:
        address = ipaddress.IPv6Address(host)
    except ValueError:
        return None
    mapped = address.ipv4_mapped
    if mapped is not None:
        # Written in hex, as browsers do; newer Pythons use dotted decimal.
        n = int(mapped)
        return f"[::ffff:{n >> 16:x}:{n & 0xFFFF:x}]"
    return f"[{address.compressed}]"


def _normalize_ascii_host(host: str) -> str | None:
    host = host.lower()
    if host.endswith("."):
        host = host[:-1]
    if not host:
        return None
    labels = host.split(".")
    if any(not label for label in labels):
        return None
    if _NUMERIC_LABEL.match(labels[-1]) and not (
        len(labels) == 4 and all(_IPV4_PART.match(label) for label in labels)
    ):
        return None
    return host


def normalize_hostname(hostname: str, *, bracketed: bool = False) -> str | None:
    """Normalizes a hostname for comparison and logging.

    Percent-decodes it, lowercases it, and drops a trailing dot. An IPv6
    address is written in its compressed form inside brackets, so every valid
    form of an address compares equal. A host whose last label is a number
    is valid only as a dotted-decimal IPv4 address (`127.0.0.1`): URL parsers
    disagree on shorthand, octal, and hexadecimal forms such as `127.1` or
    `0x7f.0.0.1`. A host with non-ASCII characters is invalid: browsers map
    it to ASCII with IDNA, which can turn `１２７.１` into `127.0.0.1`, and
    SDK URL parsers don't all follow those rules.

    Package-internal.

    Args:
        hostname: The hostname, without the brackets of an IP literal.
        bracketed: Whether the URL wrote the host in brackets, which only an
            IPv6 address may use (`[v1.x]` is not a valid host).

    Returns:
        The normalized hostname, or None if it is not a valid host.
    """
    if bracketed and "%" in hostname:
        # Browsers forbid percent-encoding inside bracketed IPv6 hosts.
        return None
    try:
        # Browsers reject a host whose escapes don't decode as UTF-8.
        host = unquote(hostname, errors="strict")
    except UnicodeDecodeError:
        return None
    if not host or not host.isascii() or _FORBIDDEN_HOST_CHARACTERS.search(host):
        return None
    if bracketed != (":" in host):
        return None
    return _normalize_ipv6_host(host) if bracketed else _normalize_ascii_host(host)


def is_bracketed_host(netloc: str) -> bool:
    """Whether an authority writes its host in brackets. Package-internal."""
    return netloc.rpartition("@")[2].startswith("[")


def parse_http_authority(url: str) -> tuple[str, int] | None:
    """Returns the normalized hostname and effective port of an http(s) URL.

    URLs with userinfo (`@` in the authority) are rejected.

    Package-internal.

    Returns:
        The hostname and port (the scheme's default when the URL names none),
        or None when the URL has no valid host or contains userinfo.
    """
    try:
        parts = urlsplit(url)
        hostname = parts.hostname
        port = parts.port
    except ValueError:
        return None
    if not hostname or "@" in parts.netloc:
        return None
    tail = (
        parts.netloc.partition("]")[2] if parts.netloc.startswith("[") else parts.netloc
    )
    if ":" in tail:
        raw_port = tail.split(":", 1)[1]
        if not _PORT_DIGITS.match(raw_port):
            return None
    host = normalize_hostname(hostname, bracketed=is_bracketed_host(parts.netloc))
    if host is None:
        return None
    return host, port if port is not None else _DEFAULT_PORTS[parts.scheme.lower()]


def _is_allowed_data_media_url(
    url: str, allowed_media_data_types: Sequence[str] | None
) -> bool:
    if "," not in url:
        return False
    match = _DATA_MEDIA_TYPE_WITH_SEP.match(url)
    if match is None:
        return False
    media_type = match.group(1).lower()
    if allowed_media_data_types and any(
        t.lower() == media_type for t in allowed_media_data_types
    ):
        return True
    return (
        media_type.startswith(("image/", "audio/", "video/"))
        and media_type != "image/svg+xml"
    )


def _classify_schemed_url(
    url: str,
    scheme: str,
    context: UrlContext,
    allowed_media_data_types: Sequence[str] | None,
) -> BaselineUrlKind | None:
    if scheme in ("http", "https"):
        return (
            "http"
            if _HTTP_WITH_AUTHORITY.match(url) and parse_http_authority(url)
            else None
        )
    if scheme == "data":
        if context != "media":
            return None
        return (
            "data"
            if _is_allowed_data_media_url(url, allowed_media_data_types)
            else None
        )
    if scheme == "mailto":
        return "mailto" if context == "navigation" else None
    if scheme == "tel":
        return "tel" if context == "navigation" else None
    return None


def classify_baseline_url(
    url: object,
    context: UrlContext,
    allowed_media_data_types: Sequence[str] | None = None,
    allow_relative: Collection[str] | None = None,
) -> BaselineUrlKind | None:
    """Runs the built-in baseline checks every URL passes, whatever the policy.

    - Control characters (C0, DEL, C1), Unicode whitespace, Unicode format
      characters (`Cf`, including BOM), and backslashes are rejected anywhere
      in the URL, including at its ends.
    - `http:` and `https:` URLs need `//`, a host, and no userinfo (`@` in the
      authority is rejected, as are `https:evil.example` and protocol-relative
      `//evil.example`). The host, once percent-decoded, must be ASCII, and a
      host whose last label is a number must be a dotted-decimal IPv4 address
      (`127.1` is rejected).
    - `data:` URLs are allowed only as `"media"`, only with an `image/*`,
      `audio/*`, or `video/*` type (excluding `image/svg+xml` unless opted in
      via `allowed_media_data_types`), or another type listed in
      `allowed_media_data_types`.
    - `mailto:` and `tel:` are allowed only as `"navigation"`.
    - Relative URLs are allowed as `"media"`, allowed as `"navigation"` only
      when `allow_relative` includes `"navigation"`, and never as `"embed"`.
    - Every other scheme (`javascript:`, `file:`, `blob:`, and so on) is
      rejected.

    Package-internal.

    Args:
        url: The URL to check.
        context: How the renderer uses the URL.
        allowed_media_data_types: Extra `data:` media types allowed as media.
        allow_relative: Contexts that opt into relative URLs.

    Returns:
        The kind of URL, or None when the baseline rejects it.
    """
    if not isinstance(url, str) or not url or _has_unsafe_character(url):
        return None

    match = _SCHEME.match(url)
    if match is None:
        if url.startswith("//"):
            return None
        if context == "media":
            return "relative"
        if (
            context == "navigation"
            and allow_relative
            and "navigation" in allow_relative
        ):
            return "relative"
        return None
    return _classify_schemed_url(
        url, match.group(1).lower(), context, allowed_media_data_types
    )


def check_url_baseline(
    url: object,
    context: UrlContext,
    allowed_media_data_types: Sequence[str] | None = None,
    allow_relative: Collection[str] | None = None,
) -> str | None:
    """Returns the URL if it passes `classify_baseline_url`, or None.

    Package-internal.
    """
    if (
        classify_baseline_url(
            url,
            context,
            allowed_media_data_types,
            allow_relative=allow_relative,
        )
        is None
    ):
        return None
    return url  # type: ignore[return-value]


class PermissiveUrlSecurityPolicy:
    """The default policy: allows every URL the built-in baseline allows.

    URLs are returned unchanged.

    Example:
        Same as leaving `url_security_policy` unset, but also allows SVG
        `data:` URLs::

            MessageProcessor(
                [v1_0.BasicCatalog()],
                options=MessageProcessorOptions(
                    url_security_policy=PermissiveUrlSecurityPolicy(
                        allowed_media_data_types=["image/svg+xml"]
                    ),
                ),
            )
    """

    def __init__(
        self,
        *,
        allowed_media_data_types: Sequence[str] | None = None,
        url_properties: UrlPropertyMap | None = None,
    ) -> None:
        """Creates a permissive policy.

        Args:
            allowed_media_data_types: Extra `data:` media types allowed as media.
            url_properties: URL properties of catalogs the host can't annotate.
        """
        self.allowed_media_data_types: tuple[str, ...] = tuple(
            allowed_media_data_types or ()
        )
        validate_url_properties(url_properties)
        self.url_properties = url_properties

    def sanitize_url(
        self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
    ) -> str | None:
        """See `UrlSecurityPolicy.sanitize_url`."""
        del info  # Unused.
        return check_url_baseline(url, context, self.allowed_media_data_types)


DEFAULT_URL_SECURITY_POLICY: Final[UrlSecurityPolicy] = PermissiveUrlSecurityPolicy()
"""The policy used where none is configured. Package-internal."""


def apply_url_security_policy(
    policy: UrlSecurityPolicy,
    url: object,
    context: UrlContext,
    info: UrlCheckInfo | None = None,
) -> str | None:
    """Checks a URL with the baseline, then the policy, then the baseline again.

    The second baseline check runs on what the policy returned when it
    rewrote the URL. A policy that raises blocks the URL. These are the exact
    semantics the renderer applies; components and functions call
    `sanitize_url` on the context they receive instead, which also reports
    blocked URLs.

    Args:
        policy: The policy to apply.
        url: The URL to check.
        context: How the renderer uses the URL.
        info: Where the URL comes from.

    Returns:
        The URL to use, or None when it is blocked.

    Raises:
        ValueError: If `context` is not a URL context.
    """
    check_url_context(context)
    allowed_types = getattr(policy, "allowed_media_data_types", None)
    allow_relative = getattr(policy, "allow_relative", None)
    if (
        check_url_baseline(url, context, allowed_types, allow_relative=allow_relative)
        is None
    ):
        return None
    try:
        result = policy.sanitize_url(url, context, info)  # type: ignore[arg-type]
    except Exception:  # pylint: disable=broad-exception-caught
        # A failing policy must never let a URL through.
        return None
    if not isinstance(result, str):
        return None
    return (
        result
        if result == url
        else check_url_baseline(
            result, context, allowed_types, allow_relative=allow_relative
        )
    )


def redact_url(url: str) -> str:
    """Returns a form of a URL that is safe to log.

    That is `scheme://host[:port]` for an `http(s)` URL whose host passes the
    baseline checks (the host written as allowlists compare it, without a
    default port), `data:<media type>` for a `data:` URL, `relative` for a
    relative URL, and `<scheme>:` otherwise. The path, query, fragment, user
    info, and `data:` payload, any of which may carry exfiltrated data, are
    dropped.
    """
    match = _SCHEME.match(url)
    if match is None:
        return "relative"
    scheme = match.group(1).lower()
    if scheme == "data":
        if "," not in url or _has_unsafe_character(url):
            return "data:"
        media_type = _DATA_MEDIA_TYPE_WITH_SEP.match(url)
        return f"data:{media_type.group(1).lower()}" if media_type else "data:"
    # Without `//` (as in `https:evil.example`) a parser could still find a
    # host, but the baseline treats such a URL as having none. A URL with
    # characters the baseline rejects keeps only its scheme, since parsers
    # disagree on its host.
    if (
        scheme in ("http", "https")
        and _HTTP_WITH_AUTHORITY.match(url)
        and not _has_unsafe_character(url)
    ):
        authority = parse_http_authority(url)
        if authority is not None:
            host, port = authority
            suffix = "" if port == _DEFAULT_PORTS[scheme] else f":{port}"
            return f"{scheme}://{host}{suffix}"
    return f"{scheme}:"
