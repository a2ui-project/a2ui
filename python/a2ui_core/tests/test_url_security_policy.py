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

"""Python-specific tests of the URL security policy.

The shared rules are covered by conformance/core/url_security_policy.yaml;
these tests cover the Python API around them.
"""

import asyncio
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field
import pytest

from a2ui.core import (
    A2uiCatalogError,
    A2uiExpressionError,
    A2uiUrlBlockedError,
    AllowlistUrlSecurityPolicy,
    Catalog,
    DataContext,
    MessageProcessor,
    MessageProcessorOptions,
    PermissiveUrlSecurityPolicy,
    RpcHandler,
    SurfaceModel,
    URL_CONTEXT_KEYWORD,
    UrlCheckInfo,
    UrlContext,
    apply_url_security_policy,
    redact_url,
    resolve_open_url,
    url_context_of,
    url_property,
)
from a2ui.core.basic_catalog import (
    resolve_open_url as basic_resolve_open_url,
    v0_9,
    v1_0,
)
from a2ui.core.catalog import ComponentApi, ModelComponentApi
from a2ui.core.catalog.functions import FunctionImplementation
from a2ui.core.resolution import ComponentContext, GenericBinder
from a2ui.core.schema.v1_0.common_types import ComponentCommon, DynamicString

V10_BASIC_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
V09_BASIC_ID = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"


class ProductCardComponent(ComponentCommon):
    component: Literal["ProductCard"] = "ProductCard"
    image_url: DynamicString = Field(
        ..., alias="imageUrl", json_schema_extra=url_property("media")
    )
    caption: DynamicString | None = Field(default=None)


def _processor(
    catalogs: list[Any], policy: Any = None, **options: Any
) -> MessageProcessor:
    return MessageProcessor(
        catalogs,
        options=MessageProcessorOptions(url_security_policy=policy, **options),
    )


def _create_surface(
    processor: MessageProcessor,
    catalog_id: str,
    components: list[dict[str, Any]],
    **extra: Any,
) -> SurfaceModel:
    processor.process_messages([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": catalog_id,
            "components": components,
            **extra,
        },
    }])
    surface = processor.model.get_surface("main")
    assert surface is not None
    return surface


def _props(surface: SurfaceModel, component_id: str) -> dict[str, Any]:
    binder = GenericBinder(ComponentContext.from_surface(surface, component_id))
    return binder.snapshot


def _record_warnings(surface: SurfaceModel) -> list[dict[str, Any]]:
    warnings: list[dict[str, Any]] = []
    surface.on_warning.subscribe(warnings.append)
    return warnings


def test_url_property_returns_the_keyword() -> None:
    assert url_property("media") == {URL_CONTEXT_KEYWORD: "media"}
    assert url_property("none") == {"x-a2ui-url-context": "none"}
    assert url_context_of({"x-a2ui-url-context": "embed"}) == "embed"
    assert url_context_of({"x-a2ui-url-context": "bogus"}) is None


def test_url_property_rejects_unknown_contexts() -> None:
    with pytest.raises(ValueError, match="Unknown URL context"):
        url_property("script")  # type: ignore[arg-type]


def test_pydantic_component_marked_with_url_property_is_filtered() -> None:
    catalog = Catalog(
        catalog_id="https://example.com/products.json",
        protocol_version="1.0",
        components=[ModelComponentApi(ProductCardComponent)],
    )
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [
            {
                "id": "root",
                "component": "ProductCard",
                "imageUrl": "https://evil.example/a",
            },
        ],
    )
    props = _props(surface, "root")
    assert props["imageUrl"] is None


def test_basic_components_are_filtered_in_a_catalog_with_another_id() -> None:
    basic = v1_0.BasicCatalog()
    catalog = Catalog(
        catalog_id="https://example.com/mine.json",
        protocol_version="1.0",
        components=list(basic.components.values()),
    )
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{"id": "root", "component": "Image", "url": "https://evil.example/a.png"}],
    )
    assert _props(surface, "root")["url"] is None


def test_host_url_properties_win_over_the_built_in_list() -> None:
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={V10_BASIC_ID: {"Image": {"url": "none"}}},
    )
    processor = _processor([v1_0.BasicCatalog()], policy)
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{"id": "root", "component": "Image", "url": "https://evil.example/a.png"}],
    )
    assert _props(surface, "root")["url"] == "https://evil.example/a.png"


def test_host_url_properties_mark_props_of_unannotated_catalogs() -> None:
    catalog = Catalog.from_json({
        "catalogId": "https://maps.example.com/catalog.json",
        "protocolVersion": "1.0",
        "components": {
            "MapTile": {
                "type": "object",
                "properties": {
                    "component": {"const": "MapTile"},
                    "tileUrl": {"$ref": "common_types.json#/$defs/DynamicString"},
                },
                "required": ["component"],
            }
        },
    })
    policy = AllowlistUrlSecurityPolicy(
        media=["tiles.example.com"],
        url_properties={catalog.catalog_id: {"MapTile": {"tileUrl": "media"}}},
    )
    processor = _processor([catalog], policy)
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{
            "id": "root",
            "component": "MapTile",
            "tileUrl": {"@path": "/tile"},
        }],
        dataModel={"tile": "https://evil.example/t.png"},
    )
    assert _props(surface, "root")["tileUrl"] is None


def test_blocked_url_is_reported_once_and_redacted() -> None:
    processor = _processor(
        [v1_0.BasicCatalog()], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{
            "id": "root",
            "component": "Image",
            "url": "https://user:pw@evil.example:8443/a.png?d=secret#frag",
        }],
    )
    warnings = _record_warnings(surface)
    _props(surface, "root")
    _props(surface, "root")
    assert len(warnings) == 1
    warning = warnings[0]
    assert warning["code"] == "URL_BLOCKED"
    assert warning["redactedUrl"] == "https:"
    assert warning["context"] == "media"
    assert warning["surfaceId"] == "main"
    assert warning["componentId"] == "root"
    assert warning["componentType"] == "Image"
    assert warning["propertyName"] == "url"
    assert "secret" not in str(warning) and "pw" not in str(warning)


def test_reported_blocked_urls_are_bounded() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    warnings = _record_warnings(surface)
    first = "javascript:alert(0)"
    surface.sanitize_url(first, "navigation")
    for i in range(1, 257):
        surface.sanitize_url(f"javascript:alert({i})", "navigation")
    assert len(warnings) == 257
    # The first report was evicted, so it is reported again.
    surface.sanitize_url(first, "navigation")
    assert len(warnings) == 258


def test_reported_blocked_urls_are_keyed_by_length_and_prefix() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    warnings = _record_warnings(surface)
    prefix = "javascript:" + "a" * 4096
    surface.sanitize_url(prefix + "1", "navigation")
    # Same length and first 2048 characters: the same report.
    surface.sanitize_url(prefix + "2", "navigation")
    # Another length: another report.
    surface.sanitize_url(prefix + "22", "navigation")
    assert len(warnings) == 2


@pytest.mark.parametrize("value", ["Media", "", 1, None])
def test_catalog_documents_with_unknown_url_contexts_fail_to_load(value: Any) -> None:
    with pytest.raises(
        A2uiCatalogError, match="'/components/Shape/properties/src/x-a2ui-url-context'"
    ):
        Catalog.from_json({
            "catalogId": "https://example.com/shapes.json",
            "protocolVersion": "1.0",
            "components": {
                "Shape": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Shape"},
                        "src": {"type": "string", "x-a2ui-url-context": value},
                    },
                }
            },
        })


def test_non_string_urls_are_blocked_without_a_warning() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    warnings = _record_warnings(surface)
    for url in (None, 42, ["a"], {"u": 1}):
        assert surface.sanitize_url(url, "media") is None  # type: ignore[arg-type]
        assert DataContext(surface).sanitize_url(url, "media") is None  # type: ignore[arg-type]
    assert warnings == []


def test_data_bound_non_string_url_is_preserved() -> None:
    processor = _processor([v1_0.BasicCatalog()], AllowlistUrlSecurityPolicy())
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{"id": "root", "component": "Image", "url": {"@path": "/img"}}],
        dataModel={"img": {"href": "https://cdn.example.com/a.png"}},
    )
    warnings = _record_warnings(surface)
    assert _props(surface, "root").get("url") == {
        "href": "https://cdn.example.com/a.png"
    }
    assert (
        ComponentContext.from_surface(surface, "root").sanitize_url(
            ["x"], "media"  # type: ignore[arg-type]
        )
        is None
    )
    assert DataContext(surface).sanitize_url({}, "media") is None  # type: ignore[arg-type]
    assert warnings == []


def test_component_context_fills_in_where_the_url_comes_from() -> None:
    seen: list[UrlCheckInfo | None] = []

    class RecordingPolicy:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            seen.append(info)
            return url

    processor = _processor([v1_0.BasicCatalog()], RecordingPolicy())
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{"id": "root", "component": "Text", "text": "hi"}],
    )
    context = ComponentContext.from_surface(surface, "root")
    assert (
        context.sanitize_url(
            "https://a.example/x", "navigation", UrlCheckInfo(property_name="text")
        )
        == "https://a.example/x"
    )
    assert seen[-1] == UrlCheckInfo(
        surface_id="main",
        catalog_id=V10_BASIC_ID,
        component_type="Text",
        component_id="root",
        property_name="text",
    )


def test_data_context_without_a_policy_aware_surface_uses_the_baseline() -> None:
    class LegacySurface:
        data_model = None

    context = DataContext(LegacySurface())  # type: ignore[arg-type]
    assert context.sanitize_url("https://a.example/", "media") == "https://a.example/"
    assert context.sanitize_url("javascript:alert(1)", "navigation") is None


def test_a_policy_that_raises_blocks_the_url() -> None:
    class BrokenPolicy:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            raise RuntimeError("boom")

    assert (
        apply_url_security_policy(BrokenPolicy(), "https://a.example/", "media") is None
    )


def test_a_policy_returning_a_non_string_blocks_the_url() -> None:
    class OddPolicy:

        def sanitize_url(self, url: str, context: UrlContext, info: Any = None) -> Any:
            return 42

    assert apply_url_security_policy(OddPolicy(), "https://a.example/", "media") is None


def test_unknown_contexts_raise() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    with pytest.raises(ValueError, match="Unknown URL context"):
        surface.sanitize_url("https://a.example/", "script")  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "hosts",
    [["https://cdn.example.com"], ["cdn.example.com/path"], ["*"], [""], [42]],
)
def test_allowlist_rejects_invalid_host_entries(hosts: list[Any]) -> None:
    with pytest.raises(ValueError, match="Invalid media host entry"):
        AllowlistUrlSecurityPolicy(media=hosts)


def test_allowlist_rejects_a_string_host_list() -> None:
    with pytest.raises(ValueError, match="must be a list"):
        AllowlistUrlSecurityPolicy(media="cdn.example.com")


def test_allowlist_rejects_unknown_contexts() -> None:
    with pytest.raises(ValueError, match="Unknown URL context"):
        AllowlistUrlSecurityPolicy(allow_relative=["script"])  # type: ignore[list-item]
    with pytest.raises(ValueError, match="Unknown URL context"):
        AllowlistUrlSecurityPolicy(rewrite={"script": lambda u, c, i: u})  # type: ignore[dict-item]


def test_allowlist_normalizes_percent_encoded_hosts() -> None:
    policy = AllowlistUrlSecurityPolicy(
        media=["xn--bcher-kva.example", "cdn.example.com"]
    )
    assert apply_url_security_policy(policy, "https://xn--bcher-kva.example/a", "media")
    assert apply_url_security_policy(policy, "https://cdn%2Eexample.com/a", "media")
    assert apply_url_security_policy(policy, "https://cdn.example.com./a", "media")


@pytest.mark.parametrize(
    "url",
    [
        "https://bücher.example/a",
        # Percent-encoded `ü`, which browsers decode before converting.
        "https://b%C3%BCcher.example/a",
        # Full-width letters, which browsers map to `fass.de`.
        "https://ＦＡＳＳ.de/a",
        # Characters that browsers map to a numeric IPv4 host.
        "https://１２７.１/a",
        "https://127。1/a",
        "https://127.1\u00ad/a",
    ],
)
def test_non_ascii_hosts_are_blocked(url: str) -> None:
    policy = AllowlistUrlSecurityPolicy(
        media=["xn--bcher-kva.example", "bcher.example", "fass.de"]
    )
    assert apply_url_security_policy(policy, url, "media") is None
    assert (
        apply_url_security_policy(PermissiveUrlSecurityPolicy(), url, "media") is None
    )


@pytest.mark.parametrize(
    "entry",
    [
        "bücher.example",
        "*.bücher.example",
        "127.1",
        ".example.com",
        "%2a.example.com",
        "ex%61mple.com",
        "*.127.0.0.1",
        "*.10.0.0.1:8080",
        "*.[::1]",
        "*.com",
        "*.*.example.com",
        "example.com.",
        "example.com:",
        "example.com:0080",
        "::1",
        "[v1.x]",
    ],
)
def test_allowlist_rejects_entries_that_could_never_match(entry: str) -> None:
    with pytest.raises(ValueError, match="Invalid media host entry"):
        AllowlistUrlSecurityPolicy(media=[entry])


@pytest.mark.parametrize(
    ("url", "allowed"),
    [
        # Browsers percent-decode and drop one trailing dot before reading a
        # host as an IPv4 number.
        ("https://127.1./a", False),
        ("https://127%2E1/a", False),
        ("https://%31%32%37.1/a", False),
        ("https://good.example@127.1:443/a", False),
        ("https://0x/a", False),
        ("https://1.2.3.04/a", False),
        ("https://127.0.0.1./a", True),
        ("https://1.2.3.4../a", False),
        ("https://.example.com/a", False),
        ("https://a..b/a", False),
        ("https://a.1b/a", True),
        # Leading-zero and empty ports are rejected.
        ("https://example.com:080/a", False),
        ("https://example.com:/a", False),
        # Non-ASCII Unicode whitespace is rejected.
        ("\u00a0https://example.com/a", False),
        ("https://example.com/a\u00a0b", False),
        # Comma-less data: URLs are rejected.
        ("data:image/png;base64", False),
        # Only an IPv6 address may be written in brackets.
        ("https://[v1.x]/a", False),
        ("https://[cdn.example.com]/a", False),
        ("https://[::%31]/a", False),
        ("https://[::1]/a", True),
        # A port out of range makes the URL invalid, without raising.
        ("https://a.example:99999999999999999999/a", False),
        ("https://a.example:65536/a", False),
        # Escapes that don't decode as UTF-8 make the host invalid.
        ("https://b%FCcher.example/a", False),
    ],
)
def test_numeric_host_edge_forms(url: str, allowed: bool) -> None:
    result = apply_url_security_policy(PermissiveUrlSecurityPolicy(), url, "media")
    assert (result is not None) is allowed


def test_allowlist_matches_ipv4_mapped_ipv6_addresses_in_any_form() -> None:
    policy = AllowlistUrlSecurityPolicy(media=["[::ffff:7f00:1]"])
    assert apply_url_security_policy(policy, "https://[::ffff:127.0.0.1]/a", "media")
    assert apply_url_security_policy(policy, "https://[::FFFF:7F00:0001]/a", "media")


def test_redact_url_forms() -> None:
    assert redact_url("https://CDN.example.com:443/a?q=1") == "https://cdn.example.com"
    assert redact_url("http://[::1]:8080/a") == "http://[::1]:8080"
    assert redact_url("data:IMAGE/PNG;base64,AAAA") == "data:image/png"
    assert redact_url("data:secret/token") == "data:"
    assert redact_url("data:,hello") == "data:"
    assert redact_url("https://[::ffff:127.0.0.1]/a?x=1") == "https://[::ffff:7f00:1]"
    assert redact_url("https:evil.example/a") == "https:"
    assert redact_url("/a/b?secret=1") == "relative"
    assert redact_url("javascript:alert(1)") == "javascript:"


def _component_props(catalog_json: dict[str, Any], name: str) -> dict[str, Any]:
    comp = catalog_json["components"][name]
    if "properties" in comp:
        return dict(comp["properties"])
    props: dict[str, Any] = {}
    for branch in comp.get("allOf", ()):
        props.update(branch.get("properties", {}))
    return props


def test_basic_catalog_schemas_declare_url_context_annotations() -> None:
    v09_schema = v0_9.BasicCatalog().to_json()
    v10_schema = v1_0.BasicCatalog().to_json()
    assert _component_props(v09_schema, "Image")["url"]["x-a2ui-url-context"] == "media"
    assert _component_props(v09_schema, "Video")["url"]["x-a2ui-url-context"] == "media"
    assert (
        _component_props(v09_schema, "AudioPlayer")["url"]["x-a2ui-url-context"]
        == "media"
    )
    v09_theme = v0_9.BasicCatalog().theme_schema
    assert v09_theme is not None
    assert v09_theme["properties"]["iconUrl"]["x-a2ui-url-context"] == "media"
    assert _component_props(v10_schema, "Image")["url"]["x-a2ui-url-context"] == "media"
    assert _component_props(v10_schema, "Video")["url"]["x-a2ui-url-context"] == "media"
    assert (
        _component_props(v10_schema, "Video")["posterUrl"]["x-a2ui-url-context"]
        == "media"
    )
    assert (
        _component_props(v10_schema, "AudioPlayer")["url"]["x-a2ui-url-context"]
        == "media"
    )


@pytest.mark.parametrize(
    ("policy", "expected_theme", "warning_count"),
    [
        (AllowlistUrlSecurityPolicy(media=["cdn.example.com"]), {}, 1),
        (
            AllowlistUrlSecurityPolicy(
                media=["evil.example"],
                rewrite={"media": lambda url, context, info: "https://proxy.example/i"},
            ),
            {"iconUrl": "https://proxy.example/i"},
            0,
        ),
        (PermissiveUrlSecurityPolicy(), {"iconUrl": "https://evil.example/i.png"}, 0),
    ],
)
def test_v09_theme_icon_url_goes_through_the_policy(
    policy: Any, expected_theme: dict[str, Any], warning_count: int
) -> None:
    warnings: list[dict[str, Any]] = []
    processor = MessageProcessor(
        [v0_9.BasicCatalog()],
        options=MessageProcessorOptions(url_security_policy=policy),
    )
    processor.model.on_surface_created.subscribe(
        lambda surface: surface.on_warning.subscribe(warnings.append)
    )
    processor.process_messages([{
        "version": "v0.9",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": V09_BASIC_ID,
            "theme": {"iconUrl": "https://evil.example/i.png"},
        },
    }])
    surface = processor.model.get_surface("main")
    assert surface is not None
    assert surface.theme == expected_theme
    assert len(warnings) == warning_count


def test_blocked_theme_icon_url_runs_the_policy_once() -> None:
    calls: list[str] = []

    class CountingPolicy:

        def sanitize_url(self, url: str, context: Any, info: Any = None) -> None:
            calls.append(url)
            return None

    warnings: list[dict[str, Any]] = []
    processor = MessageProcessor(
        [v0_9.BasicCatalog()],
        options=MessageProcessorOptions(url_security_policy=CountingPolicy()),
    )
    processor.model.on_surface_created.subscribe(
        lambda surface: surface.on_warning.subscribe(warnings.append)
    )
    processor.process_messages([{
        "version": "v0.9",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": V09_BASIC_ID,
            "theme": {"iconUrl": "https://evil.example/i.png"},
        },
    }])
    assert calls == ["https://evil.example/i.png"]
    assert [w["code"] for w in warnings] == ["URL_BLOCKED"]


def _open_url_surface(calls: list[tuple[str, UrlCheckInfo]]) -> SurfaceModel:
    from a2ui.core.catalog.functions import FunctionImplementation

    catalog = v1_0.BasicCatalog()
    base_fn = catalog.functions["openUrl"]

    def _custom_open_url(
        args: dict[str, Any], context: Any = None, *_rest: Any
    ) -> None:
        url = args.get("url")
        if not isinstance(url, str) or not url:
            return
        info = UrlCheckInfo(surface_id="main", function_name="openUrl")
        allowed = context.sanitize_url(url, "navigation", info)
        if allowed is not None:
            calls.append((allowed, info))

    catalog.functions["openUrl"] = FunctionImplementation(
        name=base_fn.name,
        return_type=base_fn.return_type,
        schema=base_fn.schema,
        execute=_custom_open_url,
        allowed_callers=base_fn.allowed_callers,
        requires_user_activation=base_fn.requires_user_activation,
        description=base_fn.description,
        is_definition=base_fn.is_definition,
        from_document=base_fn.from_document,
    )
    processor = _processor(
        [catalog],
        AllowlistUrlSecurityPolicy(navigation=["*.example.com"]),
    )
    return _create_surface(
        processor,
        V10_BASIC_ID,
        [{"id": "root", "component": "Text", "text": "hi"}],
    )


def test_open_url_can_be_overridden_on_catalog() -> None:
    calls: list[tuple[str, UrlCheckInfo]] = []
    surface = _open_url_surface(calls)
    DataContext(surface).resolve_action({
        "functionCall": {"call": "openUrl", "args": {"url": "https://a.example.com/p"}}
    })
    assert calls == [(
        "https://a.example.com/p",
        UrlCheckInfo(surface_id="main", function_name="openUrl"),
    )]


def test_allowlist_checks_rewritten_urls_when_called_directly() -> None:
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        rewrite={"media": lambda url, context, info: "javascript:alert(1)"},
    )
    assert policy.sanitize_url("https://cdn.example.com/a.png", "media") is None


_MARKED = {
    "$ref": "common_types.json#/$defs/DynamicString",
    "x-a2ui-url-context": "media",
}
_MARKED_STATIC = {"type": "string", "x-a2ui-url-context": "media"}


def _replace_evil(value: Any, evil: str) -> Any:
    if value == "EVIL":
        return evil
    if isinstance(value, dict):
        return {k: _replace_evil(v, evil) for k, v in value.items()}
    return value


@pytest.mark.parametrize(
    ("schema", "value", "read"),
    [
        # A mark on a union branch next to `null`.
        ({"anyOf": [_MARKED_STATIC, {"type": "null"}]}, "EVIL", lambda p: p),
        # A mark on one `allOf` branch, another only adding a description.
        (
            {"allOf": [_MARKED, {"description": "Hero image"}]},
            {"@path": "/evil"},
            lambda p: p,
        ),
        # Object variants, each with a marked property.
        (
            {
                "oneOf": [
                    {
                        "type": "object",
                        "properties": {"kind": {"const": "a"}, "url": _MARKED},
                    },
                    {
                        "type": "object",
                        "properties": {
                            "kind": {"const": "b"},
                            "url": _MARKED,
                            "alt": {"type": "string"},
                        },
                    },
                ]
            },
            {"kind": "b", "url": "EVIL", "alt": "x"},
            lambda p: p["url"],
        ),
        # Two marks on one property: the stricter one applies.
        (
            {
                "anyOf": [
                    _MARKED_STATIC,
                    {**_MARKED_STATIC, "x-a2ui-url-context": "embed"},
                ]
            },
            # Allowed as media, blocked as an iframe.
            "data:image/png;base64,AAAA",
            lambda p: p,
        ),
    ],
)
def test_url_marks_survive_unions_and_intersections(
    schema: dict[str, Any], value: Any, read: Any
) -> None:
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/shapes.json",
        "protocolVersion": "1.0",
        "components": {
            "Shape": {
                "type": "object",
                "properties": {"component": {"const": "Shape"}, "src": schema},
                "required": ["component"],
            }
        },
    })
    evil = "https://evil.example/x.png?d=secret"
    raw = _replace_evil(value, evil)
    processor = _processor(
        [catalog],
        AllowlistUrlSecurityPolicy(media=["cdn.example.com"]),
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{"id": "root", "component": "Shape", "src": raw}],
        dataModel={"evil": evil},
    )
    assert read(_props(surface, "root")["src"]) is None


@pytest.mark.parametrize("keyword", ["patternProperties", "unevaluatedProperties"])
def test_catalog_documents_marking_map_values_fail_to_load(keyword: str) -> None:
    values = {"^img": _MARKED} if keyword == "patternProperties" else _MARKED
    with pytest.raises(A2uiCatalogError, match="unsupported schema keyword"):
        Catalog.from_json({
            "catalogId": "https://example.com/shapes.json",
            "protocolVersion": "1.0",
            "components": {
                "Shape": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Shape"},
                        "gallery": {
                            "type": "array",
                            "items": {"type": "object", keyword: values},
                        },
                    },
                }
            },
        })


class GalleryComponent(ComponentCommon):
    component: Literal["Gallery"] = "Gallery"
    images: dict[
        str, Annotated[DynamicString, Field(json_schema_extra=url_property("media"))]
    ]


def test_code_defined_record_values_keep_their_url_marks() -> None:
    catalog = Catalog(
        catalog_id="https://example.com/gallery.json",
        protocol_version="1.0",
        components=[ModelComponentApi(GalleryComponent)],
    )
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{
            "id": "root",
            "component": "Gallery",
            "images": {
                "a": "https://evil.example/a.png",
                "b": {"@path": "/b"},
                "c": "https://cdn.example.com/c.png",
            },
        }],
        dataModel={"b": "https://evil.example/b.png"},
    )
    images = _props(surface, "root")["images"]
    assert {k: images[k] for k in "abc"} == {
        "a": None,
        "b": None,
        "c": "https://cdn.example.com/c.png",
    }


def test_blocked_open_url_is_reported_once_as_an_error() -> None:
    processor = _processor(
        [v1_0.BasicCatalog()],
        AllowlistUrlSecurityPolicy(navigation=["*.example.com"]),
    )
    surface = _create_surface(
        processor, V10_BASIC_ID, [{"id": "root", "component": "Text", "text": "hi"}]
    )
    warnings = _record_warnings(surface)
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)
    DataContext(surface).resolve_action(
        {"functionCall": {"call": "openUrl", "args": {"url": "https://evil.test/p"}}}
    )
    assert not warnings
    assert [e.get("code") for e in errors] == ["URL_BLOCKED"]


def test_a_mark_on_a_list_applies_to_its_items() -> None:
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/shapes.json",
        "protocolVersion": "1.0",
        "components": {
            "Shape": {
                "type": "object",
                "properties": {
                    "component": {"const": "Shape"},
                    "srcs": {
                        "type": "array",
                        "items": {"type": "string"},
                        "x-a2ui-url-context": "media",
                    },
                },
                "required": ["component"],
            }
        },
    })
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [
            {
                "id": "list",
                "component": "Shape",
                "srcs": ["https://evil.example/a.png", "https://cdn.example.com/b.png"],
            },
            {
                "id": "single",
                "component": "Shape",
                "srcs": "https://evil.example/a.png",
            },
        ],
    )
    assert _props(surface, "list")["srcs"] == ["https://cdn.example.com/b.png"]
    assert _props(surface, "single")["srcs"] is None


def test_a_data_bound_list_of_urls_is_filtered_item_by_item() -> None:
    common_types = "https://a2ui.org/specification/v1_0/json/common_types.json"
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/shapes.json",
        "protocolVersion": "1.0",
        "components": {
            "Shape": {
                "type": "object",
                "properties": {
                    "component": {"const": "Shape"},
                    "srcs": {
                        "$ref": f"{common_types}#/$defs/DynamicStringList",
                        "x-a2ui-url-context": "media",
                    },
                },
                "required": ["component"],
            }
        },
    })
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{"id": "list", "component": "Shape", "srcs": {"@path": "/srcs"}}],
        dataModel={"srcs": ["https://evil.example/a.png"]},
    )
    warnings = _record_warnings(surface)
    binder = GenericBinder(ComponentContext.from_surface(surface, "list"))
    assert binder.snapshot["srcs"] == []
    processor.process_messages([{
        "version": "1.0",
        "updateDataModel": {
            "surfaceId": "main",
            "path": "/srcs",
            "value": ["https://cdn.example.com/b.png", "https://evil.example/c.png"],
        },
    }])
    assert binder.snapshot["srcs"] == ["https://cdn.example.com/b.png"]
    assert [w["propertyName"] for w in warnings] == ["srcs[]", "srcs[]"]


def test_root_catchall_and_allof_keep_url_marks_and_skip_envelope_keys() -> None:
    catalog = Catalog(
        catalog_id="https://example.com/extras.json",
        protocol_version="1.0",
        components=[
            ComponentApi(
                "Extras",
                {
                    "type": "object",
                    "properties": {"component": {"const": "Extras"}},
                    "additionalProperties": {
                        "type": "string",
                        "x-a2ui-url-context": "media",
                    },
                },
            ),
            ComponentApi(
                "AllOfExtras",
                {
                    "allOf": [
                        {
                            "type": "object",
                            "properties": {"component": {"const": "AllOfExtras"}},
                        },
                        {
                            "type": "object",
                            "additionalProperties": {
                                "type": "string",
                                "x-a2ui-url-context": "media",
                            },
                        },
                    ]
                },
            ),
            ComponentApi(
                "Rec",
                {
                    "type": "object",
                    "properties": {"component": {"const": "Rec"}},
                    "additionalProperties": {
                        "$ref": "common_types.json#/$defs/DynamicString"
                    },
                },
            ),
        ],
    )
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={catalog.catalog_id: {"Rec": {"src": "media"}}},
    )
    processor = _processor([catalog], policy)
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [
            {
                "id": "root",
                "component": "Extras",
                "logo": "https://evil.example/logo.png",
                "ok": "https://cdn.example.com/ok.png",
            },
            {
                "id": "allof",
                "component": "AllOfExtras",
                "logo": "https://evil.example/logo.png",
            },
            {
                "id": "rec",
                "component": "Rec",
                "src": {"@path": "/bad"},
                "other": {"@path": "/good"},
            },
        ],
        dataModel={
            "bad": "https://evil.example/bad.png",
            "good": "https://cdn.example.com/good.png",
        },
    )
    extras_props = _props(surface, "root")
    assert extras_props["logo"] is None
    assert extras_props["ok"] == "https://cdn.example.com/ok.png"
    assert _props(surface, "allof")["logo"] is None
    rec_props = _props(surface, "rec")
    assert rec_props["src"] is None
    assert rec_props["other"] == "https://cdn.example.com/good.png"


def test_host_url_properties_mark_array_properties_and_catalog_allows_none_in_maps() -> (
    None
):
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/slides-host.json",
        "protocolVersion": "1.0",
        "components": {
            "Slides": {
                "type": "object",
                "properties": {
                    "component": {"const": "Slides"},
                    "srcs": {"type": "array", "items": {"type": "string"}},
                    "extra": {
                        "type": "object",
                        "additionalProperties": {
                            "type": "string",
                            "x-a2ui-url-context": "none",
                        },
                    },
                },
                "required": ["component"],
            }
        },
    })
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={catalog.catalog_id: {"Slides": {"srcs": "media"}}},
    )
    processor = _processor([catalog], policy)
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{
            "id": "root",
            "component": "Slides",
            "srcs": ["https://evil.example/a.png", "https://cdn.example.com/b.png"],
        }],
    )
    assert _props(surface, "root")["srcs"] == ["https://cdn.example.com/b.png"]


def test_rpc_fallback_and_added_catalog_surfaces_apply_the_policy() -> None:
    policy = AllowlistUrlSecurityPolicy(navigation=["*.example.com"])
    rpc = RpcHandler(
        [v1_0.BasicCatalog()],
        url_security_policy=policy,
    )
    fallback_ctx = rpc._ensure_data_context(None, v1_0.BasicCatalog(), "c1")
    assert fallback_ctx is not None
    assert fallback_ctx.sanitize_url("https://evil.test/x", "navigation") is None
    fallback_ctx.resolve_action({
        "functionCall": {"call": "openUrl", "args": {"url": "https://a.example.com/p"}}
    })

    processor = _processor(
        [Catalog(catalog_id="https://example.com/other.json", protocol_version="1.0")],
        AllowlistUrlSecurityPolicy(media=["cdn.example.com"]),
    )
    processor.add_catalog(v1_0.BasicCatalog())
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{"id": "root", "component": "Image", "url": "https://evil.example/a.png"}],
    )
    assert _props(surface, "root")["url"] is None


@pytest.mark.parametrize("url", ["https://u@x:p@127.1/", "https://u@x:p@fa%C3%9F.de/"])
def test_hosts_after_several_at_signs_get_the_host_checks(url: str) -> None:
    assert (
        apply_url_security_policy(PermissiveUrlSecurityPolicy(), url, "media") is None
    )


def test_open_url_checks_rewritten_url_without_error() -> None:
    processor = _processor(
        [v1_0.BasicCatalog()],
        AllowlistUrlSecurityPolicy(
            navigation=["*.example.com"],
            rewrite={
                "navigation": lambda url, context, info: (
                    f"https://go.example.com/?u={len(url)}"
                )
            },
        ),
    )
    surface = _create_surface(
        processor, V10_BASIC_ID, [{"id": "root", "component": "Text", "text": "hi"}]
    )
    DataContext(surface).resolve_action({
        "functionCall": {"call": "openUrl", "args": {"url": "https://a.example.com/p"}}
    })


def test_blocked_url_reports_keep_the_surface_id_and_stop_after_dispose() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    warnings = _record_warnings(surface)
    surface.sanitize_url("javascript:x", "navigation", UrlCheckInfo(surface_id="other"))
    assert [w["surfaceId"] for w in warnings] == ["s"]
    surface.dispose()
    surface.sanitize_url("javascript:y", "navigation")
    assert len(warnings) == 1


def test_blocked_url_reports_are_keyed_by_context_and_location() -> None:
    surface = SurfaceModel("s", None, protocol_version="1.0")
    warnings = _record_warnings(surface)
    url = "javascript:x"
    surface.sanitize_url(url, "media")
    surface.sanitize_url(url, "navigation")
    surface.sanitize_url(
        url, "media", UrlCheckInfo(component_id="a", property_name="u")
    )
    surface.sanitize_url(
        url, "media", UrlCheckInfo(component_id="b", property_name="u")
    )
    surface.sanitize_url(url, "media", UrlCheckInfo(function_name="openUrl"))
    surface.sanitize_url(
        url, "media", UrlCheckInfo(component_id="a", property_name="u")
    )
    assert len(warnings) == 5


def test_resolve_open_url_is_publicly_exported() -> None:
    assert resolve_open_url is basic_resolve_open_url


def test_open_url_rejects_empty_and_non_string_arguments() -> None:
    for bad_args in ({}, {"url": None}, {"url": 123}, {"url": ["https://a.example"]}):
        with pytest.raises(A2uiExpressionError):
            resolve_open_url(bad_args)
    with pytest.raises(A2uiUrlBlockedError, match="relative"):
        resolve_open_url({"url": ""})


def test_data_bound_open_url_in_component_prop_does_not_run_without_user_activation() -> (
    None
):
    opened: list[str] = []
    catalog = v1_0.BasicCatalog()
    base_fn = catalog.functions["openUrl"]

    def _custom_open_url(
        args: dict[str, Any], context: Any = None, *_rest: Any
    ) -> None:
        opened.append(resolve_open_url(args, context))

    catalog.functions["openUrl"] = FunctionImplementation(
        name=base_fn.name,
        return_type=base_fn.return_type,
        schema=base_fn.schema,
        execute=_custom_open_url,
        allowed_callers=base_fn.allowed_callers,
        requires_user_activation=base_fn.requires_user_activation,
        description=base_fn.description,
        is_definition=base_fn.is_definition,
        from_document=base_fn.from_document,
    )
    processor = _processor([catalog], PermissiveUrlSecurityPolicy())
    surface = _create_surface(
        processor,
        V10_BASIC_ID,
        [{
            "id": "root",
            "component": "Text",
            "text": {"@call": "openUrl", "args": {"url": "https://a.example/"}},
        }],
    )
    _props(surface, "root")
    assert opened == []


def test_nested_pydantic_defs_model_filters_urls() -> None:
    class GalleryItem(BaseModel):
        src: DynamicString = Field(..., json_schema_extra=url_property("media"))
        caption: str = ""

    class GalleryCard(ComponentCommon):
        component: Literal["GalleryCard"] = "GalleryCard"
        items: list[GalleryItem]

    catalog = Catalog(
        catalog_id="https://example.com/pydantic_gallery.json",
        protocol_version="1.0",
        components=[ModelComponentApi(GalleryCard)],
    )
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{
            "id": "root",
            "component": "GalleryCard",
            "items": [
                {"src": "https://cdn.example.com/ok.png", "caption": "ok"},
                {"src": "https://evil.example/bad.png", "caption": "bad"},
            ],
        }],
    )
    items = _props(surface, "root")["items"]
    assert [{"src": i["src"], "caption": i["caption"]} for i in items] == [
        {"src": "https://cdn.example.com/ok.png", "caption": "ok"},
        {"src": None, "caption": "bad"},
    ]


def test_nullable_and_mixed_arrays_filter_strings_and_omit_blocked() -> None:
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/nullable_array.json",
        "protocolVersion": "1.0",
        "components": {
            "Carousel": {
                "type": "object",
                "properties": {
                    "component": {"const": "Carousel"},
                    "slides": {
                        "oneOf": [
                            {
                                "type": "array",
                                "items": {
                                    "$ref": "common_types.json#/$defs/DynamicString",
                                    "x-a2ui-url-context": "media",
                                },
                            },
                            {"type": "null"},
                        ]
                    },
                    "boundSlides": {
                        "$ref": "common_types.json#/$defs/DynamicStringList",
                        "x-a2ui-url-context": "media",
                    },
                },
                "required": ["component"],
            }
        },
    })
    processor = _processor(
        [catalog], AllowlistUrlSecurityPolicy(media=["cdn.example.com"])
    )
    surface = _create_surface(
        processor,
        catalog.catalog_id,
        [{
            "id": "root",
            "component": "Carousel",
            "slides": [
                "https://cdn.example.com/1.png",
                "https://evil.example/2.png",
            ],
            "boundSlides": {"@path": "/mixed"},
        }],
        dataModel={
            "mixed": [
                None,
                "https://evil.example/bad.png",
                "https://cdn.example.com/ok.png",
            ]
        },
    )
    props = _props(surface, "root")
    assert props["slides"] == ["https://cdn.example.com/1.png"]
    assert props["boundSlides"] == [None, "https://cdn.example.com/ok.png"]


def test_catalog_rejects_url_context_under_prefix_items() -> None:
    with pytest.raises(A2uiCatalogError):
        Catalog.from_json({
            "catalogId": "https://example.com/prefix_items.json",
            "protocolVersion": "1.0",
            "components": {
                "TupleCard": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "TupleCard"},
                        "pair": {
                            "type": "array",
                            "prefixItems": [
                                {"type": "string", "x-a2ui-url-context": "media"}
                            ],
                        },
                    },
                    "required": ["component"],
                }
            },
        })


def test_relative_navigation_blocked_by_default_and_allowed_via_allow_relative() -> (
    None
):
    assert (
        apply_url_security_policy(PermissiveUrlSecurityPolicy(), "/help", "navigation")
        is None
    )
    assert (
        apply_url_security_policy(
            AllowlistUrlSecurityPolicy(navigation=["example.com"]),
            "/help",
            "navigation",
        )
        is None
    )
    assert (
        apply_url_security_policy(
            AllowlistUrlSecurityPolicy(
                navigation=["example.com"], allow_relative=["navigation"]
            ),
            "/help",
            "navigation",
        )
        == "/help"
    )
