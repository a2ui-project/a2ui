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

"""A URL security policy that limits each URL context to a list of hosts."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
import re
from typing import Final
from urllib.parse import urlsplit

from .url_security_policy import (
    UrlCheckInfo,
    UrlContext,
    UrlPropertyMap,
    check_url_context,
    check_url_baseline,
    classify_baseline_url,
    is_bracketed_host,
    normalize_hostname,
    parse_http_authority,
    validate_url_properties,
)

UrlRewriteHook = Callable[[str, UrlContext, "UrlCheckInfo | None"], "str | None"]
"""Rewrites an allowed URL, for example to route it through a proxy.

Called with the URL, its context, and where it comes from. Returns the URL to
use, or None to block it.
"""

# Characters that can't appear in a bare host entry.
_INVALID_HOST_ENTRY: Final = re.compile(r"[/?#@*%\s\\]")
_PORT_DIGITS: Final = re.compile(r"^(?:0|[1-9][0-9]*)$")


@dataclass(frozen=True)
class _HostMatcher:
    # Exact hosts (or `host:port` pairs).
    exact: frozenset[str]
    # Subdomain suffixes, with a leading dot, for wildcard entries.
    suffixes: tuple[str, ...]
    # Whether an entry has a port, so the comparison also uses `host:port`.
    with_port: bool


class AllowlistUrlSecurityPolicy:
    """A policy that limits each URL context to a list of hosts.

    Host entries are exact hosts (`cdn.example.com`) or subdomain wildcards
    (`*.example.com`, which matches `a.example.com` and `a.b.example.com` but
    not `example.com`), compared case-insensitively. An entry with a port
    (`localhost:8080`) matches only that port; one without matches any port.
    An IPv6 entry (`[::1]`) matches the address written in any valid form.

    Entries must be ASCII: list an internationalized name in its punycode
    form (`xn--bcher-kva.example`). The baseline blocks URLs whose host has
    non-ASCII characters (`bücher.example`), so they never reach the lists.

    Omitted contexts fail closed: leaving out `media`, `navigation`, or
    `embed` defaults to an empty host list, blocking every `http(s)` and
    relative URL in that context (unless `allow_relative` opts in). Only
    `https:` URLs are allowed by default; pass a context in `allow_http` to
    opt into plaintext `http:` for that context. URLs without a host (`data:`
    media, `mailto:` and `tel:` links) make no request to a server, so the
    lists don't apply to them; the baseline still limits them to their
    contexts.

    Example:
        ::

            MessageProcessor(
                [v1_0.BasicCatalog()],
                options=MessageProcessorOptions(
                    url_security_policy=AllowlistUrlSecurityPolicy(
                        media=["cdn.example.com", "*.googleusercontent.com"],
                        navigation=["*.example.com"],
                        rewrite={
                            "media": lambda url, context, info: (
                                "https://proxy.example.com/?u=" + quote(url, safe="")
                            ),
                        },
                    ),
                ),
            )
    """

    def __init__(
        self,
        *,
        media: Sequence[str] | None = None,
        navigation: Sequence[str] | None = None,
        embed: Sequence[str] | None = None,
        allow_relative: Iterable[UrlContext] = (),
        allow_http: Iterable[UrlContext] = (),
        rewrite: Mapping[UrlContext, UrlRewriteHook] | None = None,
        allowed_media_data_types: Sequence[str] | None = None,
        url_properties: UrlPropertyMap | None = None,
    ) -> None:
        """Creates an allowlist policy.

        Args:
            media: Hosts that media URLs may point to. Leaving it out defaults
                to an empty list, blocking every http(s) and relative media URL.
            navigation: Hosts that navigation URLs may point to. Defaults to an
                empty list when omitted.
            embed: Hosts that embed URLs may point to. Defaults to an empty list
                when omitted.
            allow_relative: Contexts that allow relative URLs. Relative URLs
                are blocked in every context by default.
            allow_http: Contexts that allow plaintext `http:` URLs in addition
                to `https:`. Only `https:` is allowed by default.
            rewrite: Hooks that rewrite URLs the lists allowed, per context.
                The rewritten URL still has to pass the baseline checks.
            allowed_media_data_types: Extra `data:` media types allowed as media.
            url_properties: URL properties of catalogs the host can't annotate.

        Raises:
            ValueError: If a host entry is not a host, a host with a port, or a
                `*.` wildcard, or if `allow_relative`, `allow_http`, or
                `rewrite` names an unknown context.
        """
        self.allowed_media_data_types: tuple[str, ...] = tuple(
            allowed_media_data_types or ()
        )
        validate_url_properties(url_properties)
        self.url_properties = url_properties
        self.allow_relative: frozenset[UrlContext] = frozenset(
            check_url_context(context) for context in allow_relative
        )
        self._allow_http: frozenset[UrlContext] = frozenset(
            check_url_context(context) for context in allow_http
        )
        self._rewrite: dict[str, UrlRewriteHook] = {
            check_url_context(context): hook
            for context, hook in (rewrite or {}).items()
        }
        hosts_by_context = {"media": media, "navigation": navigation, "embed": embed}
        self._matchers: dict[str, _HostMatcher] = {
            context: _compile_hosts(() if hosts is None else hosts, context)
            for context, hosts in hosts_by_context.items()
        }

    def sanitize_url(
        self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
    ) -> str | None:
        """See `UrlSecurityPolicy.sanitize_url`."""
        kind = classify_baseline_url(
            url,
            context,
            self.allowed_media_data_types,
            allow_relative=self.allow_relative,
        )
        if kind is None:
            return None
        matcher = self._matchers[context]
        if kind == "relative" and context not in self.allow_relative:
            return None
        if kind == "http":
            if url[:5].lower() == "http:" and context not in self._allow_http:
                return None
            if not _matches_host(matcher, url):
                return None
        hook = self._rewrite.get(context)
        if hook is None:
            return url
        rewritten = hook(url, context, info)
        # Checked here too, for hosts that call the policy directly instead of
        # through `apply_url_security_policy`.
        return check_url_baseline(
            rewritten,
            context,
            self.allowed_media_data_types,
            allow_relative=self.allow_relative,
        )


def _parse_host_entry(entry: object, context: str) -> tuple[str, bool, bool]:
    """Parses one allowlist host entry into `(host, has_port, is_wildcard)`."""
    is_wildcard = isinstance(entry, str) and entry.startswith("*.")
    raw_entry = entry[2:] if isinstance(entry, str) and is_wildcard else entry
    normalized = _normalize_host_entry(raw_entry)
    if normalized is not None and is_wildcard:
        host_only = normalized[0].rsplit(":", 1)[0] if normalized[1] else normalized[0]
        if _is_ip_address(host_only) or "." not in host_only:
            # No subdomain of an IP address or a single-label TLD.
            normalized = None
    if normalized is None:
        raise ValueError(
            f"Invalid {context} host entry {entry!r}: use a host such as"
            " 'cdn.example.com' (punycode for internationalized names), a"
            " host with a port, or a subdomain wildcard such as"
            " '*.example.com'."
        )
    host, has_port = normalized
    return host, has_port, is_wildcard


def _compile_hosts(hosts: Sequence[str], context: str) -> _HostMatcher:
    if isinstance(hosts, str):
        raise ValueError(
            f"The {context} host list must be a list of hosts, not the string"
            f" {hosts!r}."
        )
    exact: set[str] = set()
    suffixes: list[str] = []
    with_port = False
    for entry in hosts:
        host, has_port, is_wildcard = _parse_host_entry(entry, context)
        with_port = with_port or has_port
        if is_wildcard:
            suffixes.append(f".{host}")
        else:
            exact.add(host)
    return _HostMatcher(frozenset(exact), tuple(suffixes), with_port)


def _normalize_host_entry(entry: object) -> tuple[str, bool] | None:
    """Normalizes a host entry the way URL hosts are normalized.

    Returns:
        The host (with `:port` when the entry names a port) and whether it has
        a port, or None if the entry is not a bare host with an optional port.
    """
    if not isinstance(entry, str) or not entry or _INVALID_HOST_ENTRY.search(entry):
        return None
    tail = entry.partition("]")[2] if entry.startswith("[") else entry
    if ":" in tail:
        raw_port = tail.split(":", 1)[1]
        if not _PORT_DIGITS.match(raw_port):
            return None
    try:
        parts = urlsplit(f"https://{entry}")
        hostname = parts.hostname
        port = parts.port
    except ValueError:
        return None
    if not hostname or hostname.endswith("."):
        return None
    host = normalize_hostname(hostname, bracketed=is_bracketed_host(parts.netloc))
    if host is None or host.startswith(".") or "*" in host:
        # A leading dot or a `*` (even percent-encoded) would never match.
        return None
    # A port limits matches to that port, even the scheme's default one.
    if port is None:
        return host, False
    return f"{host}:{port}", True


def _is_ip_address(host: str) -> bool:
    return host.startswith("[") or host.replace(".", "").isdigit()


def _matches_host(matcher: _HostMatcher, url: str) -> bool:
    authority = parse_http_authority(url)
    if authority is None:
        return False
    host, port = authority
    candidates = [host]
    if matcher.with_port:
        candidates.append(f"{host}:{port}")
    return any(
        candidate in matcher.exact
        or any(candidate.endswith(suffix) for suffix in matcher.suffixes)
        for candidate in candidates
    )
