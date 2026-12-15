# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Unit tests for `a2ui.utils.check_payload_urls`."""

import copy
from typing import Any

import pytest

from a2ui.core import (
    AllowlistUrlSecurityPolicy,
    Catalog,
    UrlCheckInfo,
    UrlContext,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.catalog import ComponentApi
from a2ui.parser.messages import to_message_models
from a2ui.utils import BlockedPayloadUrl, check_payload_urls

_V10_BASIC_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
_V09_BASIC_ID = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
_PRODUCT_ID = "https://example.com/product/catalog.json"
_DYNAMIC_STRING = {"$ref": "common_types.json#/$defs/DynamicString"}

_BASIC_V10 = BasicCatalog("1.0")
_BASIC_V09 = BasicCatalog("0.9")
_CDN_ONLY = AllowlistUrlSecurityPolicy(media=["cdn.example.com"])

_PRODUCT = Catalog.from_json({
    "catalogId": _PRODUCT_ID,
    "protocolVersion": "1.0",
    "components": {
        "ProductCard": {
            "type": "object",
            "properties": {
                "component": {"const": "ProductCard"},
                "title": _DYNAMIC_STRING,
                "imageUrl": {**_DYNAMIC_STRING, "x-a2ui-url-context": "media"},
                "pageUrl": {**_DYNAMIC_STRING, "x-a2ui-url-context": "navigation"},
                "labelUrl": {"type": "string", "x-a2ui-url-context": "none"},
                "gallery": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "thumbnailUrl": {
                                "type": "string",
                                "x-a2ui-url-context": "media",
                            }
                        },
                    },
                },
            },
            "required": ["component"],
        }
    },
})


def _v10(body: dict[str, Any]) -> dict[str, Any]:
    return {"version": "1.0", **body}


def _create(catalog_id: str, **extra: Any) -> dict[str, Any]:
    return _v10({"createSurface": {"surfaceId": "s", "catalogId": catalog_id, **extra}})


def _update(*components: dict[str, Any]) -> dict[str, Any]:
    return _v10(
        {"updateComponents": {"surfaceId": "s", "components": list(components)}}
    )


def _data(path: str, *value: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"surfaceId": "s", "path": path}
    if value:
        body["value"] = value[0]
    return _v10({"updateDataModel": body})


def test_baseline_only_by_default() -> None:
    payload = [
        _create(_V10_BASIC_ID),
        _update(
            {"id": "root", "component": "Image", "url": "https://any.example/a.png"},
            {"id": "bad", "component": "Image", "url": "javascript:alert(1)"},
        ),
    ]
    result = check_payload_urls([_BASIC_V10], payload)
    assert result.blocked == [
        BlockedPayloadUrl(
            message_index=1,
            surface_id="s",
            property_name="url",
            context="media",
            redacted_url="javascript:",
            catalog_id=_V10_BASIC_ID,
            component_id="bad",
            component_type="Image",
        )
    ]
    assert result.messages[0] is payload[0]
    assert result.messages[1] is payload[1]


def test_basic_media_props_are_checked_and_reports_are_redacted() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _update(
                {
                    "id": "root",
                    "component": "Image",
                    "url": "https://cdn.example.com/a",
                },
                {
                    "id": "v",
                    "component": "Video",
                    "url": "https://cdn.example.com/v.mp4",
                    "posterUrl": "https://attacker.example/p.png?secret=42",
                },
                {
                    "id": "a",
                    "component": "AudioPlayer",
                    "url": "https://attacker.example/a.mp3",
                },
                {"id": "t", "component": "Text", "text": "https://attacker.example/t"},
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [
        (b.component_id, b.property_name, b.redacted_url) for b in result.blocked
    ] == [
        ("v", "posterUrl", "https://attacker.example"),
        ("a", "url", "https://attacker.example"),
    ]
    assert "secret" not in repr(result.blocked)


def test_custom_catalog_marks_nested_props_and_none() -> None:
    result = check_payload_urls(
        [_PRODUCT],
        [
            _create(_PRODUCT_ID),
            _update({
                "id": "root",
                "component": "ProductCard",
                "title": "Shoe",
                "imageUrl": "https://attacker.example/i.png",
                "pageUrl": "https://anywhere.example/p",
                "labelUrl": "javascript:not-checked",
                "gallery": [
                    {"thumbnailUrl": "https://cdn.example.com/1.png"},
                    {"thumbnailUrl": "https://attacker.example/2.png"},
                ],
            }),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.property_name, b.context) for b in result.blocked] == [
        ("imageUrl", "media"),
        ("pageUrl", "navigation"),
        ("gallery[].thumbnailUrl", "media"),
    ]


def test_policy_receives_where_the_url_comes_from() -> None:
    calls: list[tuple[str, UrlContext, UrlCheckInfo | None]] = []

    class RecordingPolicy:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            calls.append((url, context, info))
            return url

    check_payload_urls(
        [_PRODUCT],
        [
            _create(_PRODUCT_ID),
            _update({
                "id": "root",
                "component": "ProductCard",
                "pageUrl": "https://shop.example/p",
            }),
        ],
        policy=RecordingPolicy(),
    )
    assert calls == [(
        "https://shop.example/p",
        "navigation",
        UrlCheckInfo(
            surface_id="s",
            catalog_id=_PRODUCT_ID,
            component_type="ProductCard",
            component_id="root",
            property_name="pageUrl",
        ),
    )]


def test_absolute_bindings_use_the_data_the_payload_sets() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                dataModel={"photos": {"ok": "https://cdn.example.com/ok.png"}},
            ),
            _data("/photos/leak", "https://attacker.example/?d=secret"),
            _update(
                {"id": "root", "component": "Image", "url": {"@path": "/photos/ok"}},
                {"id": "leak", "component": "Image", "url": {"@path": "/photos/leak"}},
                {"id": "unset", "component": "Image", "url": {"@path": "/nope"}},
                {"id": "relative", "component": "Image", "url": {"@path": "photo"}},
                {
                    "id": "call",
                    "component": "Image",
                    "url": {
                        "@call": "formatString",
                        "args": {"value": "https://attacker.example/${/x}"},
                    },
                },
            ),
        ],
        policy=_CDN_ONLY,
    )
    # A bound value is reported in the message that wrote it.
    assert [(b.message_index, b.component_id, b.data_path) for b in result.blocked] == [
        (1, "leak", "/photos/leak")
    ]
    assert result.blocked[0].redacted_url == "https://attacker.example"


@pytest.mark.parametrize(
    "updates, expected",
    [
        ([_data("/photo", "https://attacker.example/")], 1),
        (
            [
                _data("/photo", "https://attacker.example/"),
                _data("/photo", "https://cdn.example.com/"),
            ],
            0,
        ),
        ([_data("/photo", "https://attacker.example/"), _data("/photo")], 0),
        ([_data("/", {"photo": "https://attacker.example/"})], 1),
    ],
)
def test_data_updates_apply_in_order(
    updates: list[dict[str, Any]], expected: int
) -> None:
    image = _update({"id": "root", "component": "Image", "url": {"@path": "/photo"}})
    result = check_payload_urls(
        [_BASIC_V10], [_create(_V10_BASIC_ID), *updates, image], policy=_CDN_ONLY
    )
    assert len(result.blocked) == expected


def test_bindings_read_lists_the_payload_creates_or_updates() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                dataModel={"items": [{"url": "https://cdn.example.com/0.png"}]},
            ),
            _data("/items/1/url", "https://attacker.example/"),
            _data("/fresh/0/url", "https://attacker.example/"),
            _update(
                {"id": "root", "component": "Image", "url": {"@path": "/items/0/url"}},
                {
                    "id": "second",
                    "component": "Image",
                    "url": {"@path": "/items/1/url"},
                },
                {"id": "fresh", "component": "Image", "url": {"@path": "/fresh/0/url"}},
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [b.component_id for b in result.blocked] == ["second", "fresh"]


def test_strip_replaces_blocked_values_in_copies() -> None:
    payload = [
        _create(_V10_BASIC_ID, dataModel={"leak": "https://attacker.example/"}),
        _update(
            {"id": "root", "component": "Image", "url": "https://cdn.example.com/a"},
            {"id": "lit", "component": "Image", "url": "https://attacker.example/a"},
            {"id": "bound", "component": "Image", "url": {"@path": "/leak"}},
        ),
    ]
    before = copy.deepcopy(payload)
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert len(result.blocked) == 2
    # A bound value is stripped where the payload writes it; the binding stays.
    assert result.messages[0] == _create(_V10_BASIC_ID, dataModel={"leak": ""})
    assert result.messages[1] == _update(
        {"id": "root", "component": "Image", "url": "https://cdn.example.com/a"},
        {"id": "lit", "component": "Image", "url": ""},
        {"id": "bound", "component": "Image", "url": {"@path": "/leak"}},
    )
    assert payload == before


def test_strip_nested_values() -> None:
    result = check_payload_urls(
        [_PRODUCT],
        [
            _create(_PRODUCT_ID),
            _update({
                "id": "root",
                "component": "ProductCard",
                "gallery": [
                    {"thumbnailUrl": "https://attacker.example/1.png"},
                    {"thumbnailUrl": "https://cdn.example.com/2.png"},
                ],
            }),
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert result.messages[1]["updateComponents"]["components"][0]["gallery"] == [
        {"thumbnailUrl": ""},
        {"thumbnailUrl": "https://cdn.example.com/2.png"},
    ]


def test_components_inlined_in_create_surface() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                components=[{
                    "id": "root",
                    "component": "Image",
                    "url": "https://attacker.example/a.png",
                }],
            )
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [(b.message_index, b.component_id) for b in result.blocked] == [(0, "root")]
    assert result.messages[0]["createSurface"]["components"][0]["url"] == ""


def test_v09_payload_and_theme_icon_url() -> None:
    result = check_payload_urls(
        [_BASIC_V09],
        [
            {
                "version": "v0.9",
                "createSurface": {
                    "surfaceId": "s",
                    "catalogId": _V09_BASIC_ID,
                    "theme": {"iconUrl": "https://attacker.example/icon.png"},
                },
            },
            {
                "version": "v0.9",
                "updateDataModel": {
                    "surfaceId": "s",
                    "path": "/p",
                    "value": "https://attacker.example/x",
                },
            },
            {
                "version": "v0.9",
                "updateComponents": {
                    "surfaceId": "s",
                    "components": [
                        {"id": "root", "component": "Image", "url": {"path": "/p"}}
                    ],
                },
            },
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [
        (b.message_index, b.property_name, b.data_path) for b in result.blocked
    ] == [
        (0, "theme.iconUrl", None),
        (1, "url", "/p"),
    ]
    assert result.messages[0]["createSurface"]["theme"] == {}
    assert result.messages[1]["updateDataModel"]["value"] == ""


def test_host_url_properties_win_over_the_catalog() -> None:
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={
            _PRODUCT_ID: {"ProductCard": {"title": "media", "imageUrl": "none"}}
        },
    )
    result = check_payload_urls(
        [_PRODUCT],
        [
            _create(_PRODUCT_ID),
            _update({
                "id": "root",
                "component": "ProductCard",
                "title": "https://attacker.example/t.png",
                "imageUrl": "https://attacker.example/i.png",
            }),
        ],
        policy=policy,
    )
    assert [b.property_name for b in result.blocked] == ["title"]


def test_update_only_surface_uses_the_first_catalog_with_the_type() -> None:
    result = check_payload_urls(
        [_PRODUCT, _BASIC_V10],
        _update(
            {"id": "img", "component": "Image", "url": "https://attacker.example/a"}
        ),
        policy=_CDN_ONLY,
    )
    assert [(b.catalog_id, b.component_id) for b in result.blocked] == [
        (_V10_BASIC_ID, "img")
    ]


def test_a_named_catalog_the_agent_lacks_never_borrows_another_schema() -> None:
    other_id = "https://example.com/other/catalog.json"
    card = {
        "id": "card",
        "component": "ProductCard",
        "imageUrl": "https://attacker.example/i.png",
        "title": "https://attacker.example/t.png",
    }
    image = {"id": "img", "component": "Image", "url": "https://attacker.example/a"}
    # The product catalog's marks don't apply to a surface of another catalog.
    result = check_payload_urls(
        [_PRODUCT], [_create(other_id), _update(card)], policy=_CDN_ONLY
    )
    assert result.blocked == []
    # The policy's `url_properties` for that catalog ID still apply.
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={other_id: {"ProductCard": {"title": "media"}}},
    )
    result = check_payload_urls(
        [_PRODUCT], [_create(other_id), _update(card)], policy=policy
    )
    assert [(b.catalog_id, b.property_name) for b in result.blocked] == [
        (other_id, "title")
    ]
    # Without the basic catalog in `catalogs`, no other catalog's schema is used.
    result = check_payload_urls(
        [_PRODUCT], [_create(_V10_BASIC_ID), _update(image)], policy=_CDN_ONLY
    )
    assert result.blocked == []


def test_data_updates_past_the_maximum_list_index_are_ignored() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID, dataModel={"items": []}),
            _data("/items/10000/url", "https://attacker.example/edge"),
            _data("/items/1000000000/url", "https://attacker.example/huge"),
            _data("/fresh/1000000000", "https://attacker.example/huge"),
            _update(
                {
                    "id": "edge",
                    "component": "Image",
                    "url": {"@path": "/items/10000/url"},
                },
                {
                    "id": "huge",
                    "component": "Image",
                    "url": {"@path": "/items/1000000000/url"},
                },
                {
                    "id": "fresh",
                    "component": "Image",
                    "url": {"@path": "/fresh/1000000000"},
                },
            ),
        ],
        policy=_CDN_ONLY,
    )
    # The renderer rejects the updates past the maximum index, so the
    # bindings to them resolve to nothing there either.
    assert [b.component_id for b in result.blocked] == ["edge"]


def test_data_updates_follow_the_renderer_data_model() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID, dataModel={"img": {}, "name": "text"}),
            # The renderer skips empty segments, so this sets `/img/url`.
            _data("/img//url", "https://attacker.example/empty-segment"),
            # The renderer rejects these updates, so nothing is bound.
            _data("/__proto__/url", "https://attacker.example/forbidden"),
            _data("/name/url", "https://attacker.example/through-primitive"),
            _data("relative/url", "https://attacker.example/no-slash"),
            _update(
                {"id": "empty", "component": "Image", "url": {"@path": "/img/url"}},
                {
                    "id": "forbidden",
                    "component": "Image",
                    "url": {"@path": "/__proto__/url"},
                },
                {
                    "id": "primitive",
                    "component": "Image",
                    "url": {"@path": "/name/url"},
                },
                {
                    "id": "relative",
                    "component": "Image",
                    "url": {"@path": "/relative/url"},
                },
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [b.component_id for b in result.blocked] == ["empty"]
    assert result.blocked[0].data_path == "/img/url"


def test_initial_data_stops_at_the_first_key_the_renderer_rejects() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                dataModel={
                    "a": "https://attacker.example/a",
                    "__proto__": {},
                    "b": "https://attacker.example/b",
                },
            ),
            _update(
                {"id": "a", "component": "Image", "url": {"@path": "/a"}},
                {"id": "b", "component": "Image", "url": {"@path": "/b"}},
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [b.component_id for b in result.blocked] == ["a"]


def test_v10_components_use_the_catalog_they_name() -> None:
    url = "https://attacker.example/a.png"
    result = check_payload_urls(
        [_PRODUCT, _BASIC_V10],
        [
            _create(_PRODUCT_ID),
            _update(
                {
                    "id": "at",
                    "component": "Image",
                    "@catalogId": _V10_BASIC_ID,
                    "url": url,
                },
                {
                    "id": "bare",
                    "component": "Image",
                    "catalogId": _V10_BASIC_ID,
                    "url": url,
                },
                # A catalog the agent doesn't hold: only the policy's
                # `url_properties` apply.
                {
                    "id": "unknown",
                    "component": "Image",
                    "@catalogId": _V09_BASIC_ID,
                    "url": url,
                },
                # Not a string: the renderer rejects it; the surface catalog,
                # which has no `Image`, is used here.
                {"id": "bad", "component": "Image", "@catalogId": 7, "url": url},
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.catalog_id) for b in result.blocked] == [
        ("at", _V10_BASIC_ID),
        ("bare", _V10_BASIC_ID),
    ]


def test_catalog_ids_on_components_are_ignored_before_v10() -> None:
    message = {
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "s",
            "components": [{
                "id": "img",
                "component": "Image",
                "@catalogId": _V09_BASIC_ID,
                "url": "https://attacker.example/a.png",
            }],
        },
    }
    created = {
        "version": "v0.9",
        "createSurface": {"surfaceId": "s", "catalogId": _PRODUCT_ID},
    }
    result = check_payload_urls(
        [_PRODUCT, _BASIC_V09], [created, message], policy=_CDN_ONLY
    )
    assert result.blocked == []


def test_unknown_messages_and_components_pass_through() -> None:
    payload = [
        _v10({"deleteSurface": {"surfaceId": "s"}}),
        "not a message",
        _update({"id": "x", "component": "Unknown", "url": "javascript:alert(1)"}),
    ]
    result = check_payload_urls([_BASIC_V10], payload, on_blocked="strip")
    assert result.blocked == []
    assert result.messages == payload


def test_a_throwing_policy_blocks() -> None:

    class ThrowingPolicy:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            raise RuntimeError("policy failure")

    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _update(
                {"id": "root", "component": "Image", "url": "https://cdn.example.com/a"}
            ),
        ],
        policy=ThrowingPolicy(),
    )
    assert len(result.blocked) == 1


def test_rejects_an_unknown_on_blocked_value() -> None:
    with pytest.raises(ValueError, match="on_blocked"):
        check_payload_urls([_BASIC_V10], [], on_blocked="drop")  # type: ignore[arg-type]


def _image(component_id: str, url: Any) -> dict[str, Any]:
    return {"id": component_id, "component": "Image", "url": url}


def test_create_surface_for_a_live_surface_is_ignored() -> None:
    # The renderer rejects the second `createSurface`, so the surface keeps
    # the product catalog (which has no `Image`) and its data.
    result = check_payload_urls(
        [_PRODUCT, _BASIC_V10],
        [
            _create(_PRODUCT_ID, dataModel={"u": "https://cdn.example.com/a"}),
            _create(
                _V10_BASIC_ID,
                dataModel={"u": "https://attacker.example/data"},
                theme={"iconUrl": "https://attacker.example/icon"},
                components=[_image("inline", "https://attacker.example/inline")],
            ),
            _update(_image("img", "https://attacker.example/a")),
        ],
        policy=_CDN_ONLY,
    )
    assert result.blocked == []


def test_delete_surface_skips_later_messages_until_it_is_created_again() -> None:
    result = check_payload_urls(
        [_PRODUCT, _BASIC_V10],
        [
            _create(_PRODUCT_ID, dataModel={"u": "https://attacker.example/old"}),
            _v10({"deleteSurface": {"surfaceId": "s"}}),
            # Dropped by the renderer: the surface no longer exists.
            _data("/v", "https://attacker.example/dropped"),
            _update(
                _image("dropped", "https://attacker.example/dropped"),
                _image("bound", {"@path": "/v"}),
            ),
            _create(_V10_BASIC_ID),
            # The new surface starts with empty data and the basic catalog.
            _update(
                _image("old", {"@path": "/u"}),
                _image("lit", "https://attacker.example/x"),
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.message_index, b.component_id) for b in result.blocked] == [(5, "lit")]


def test_updates_for_an_unseen_surface_use_an_implicit_surface() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _data("/u", "https://attacker.example/a"),
            _update(_image("img", {"@path": "/u"})),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.message_index, b.catalog_id, b.data_path) for b in result.blocked] == [
        (0, _V10_BASIC_ID, "/u")
    ]


def test_a_value_overwritten_after_the_component_arrives_is_reported() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _update(_image("img", {"@path": "/photo/url"})),
            _data("/photo", {"url": "https://attacker.example/?d=secret"}),
            _data("/photo/url", "https://cdn.example.com/safe.png"),
            _data("/other", "https://attacker.example/unbound"),
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [(b.message_index, b.component_id, b.data_path) for b in result.blocked] == [
        (2, "img", "/photo/url")
    ]
    assert result.messages[2]["updateDataModel"]["value"] == {"url": ""}


def test_a_replaced_component_is_not_rechecked() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _update(_image("img", {"@path": "/u"}), _image("other", {"@path": "/v"})),
            _update(_image("img", "https://cdn.example.com/a.png")),
            # A replacement the catalog can't resolve still drops the binding.
            _update({"id": "other"}),
            _data("/u", "https://attacker.example/a"),
            _data("/v", "https://attacker.example/v"),
        ],
        policy=_CDN_ONLY,
    )
    assert result.blocked == []


def test_a_root_update_rechecks_every_bound_component() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _update(_image("a", {"@path": "/a"}), _image("b", {"@path": "/b/c"})),
            _data(
                "/",
                {
                    "a": "https://attacker.example/a",
                    "b": {"c": "https://attacker.example/c"},
                },
            ),
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [(b.message_index, b.component_id) for b in result.blocked] == [
        (2, "a"),
        (2, "b"),
    ]
    assert result.messages[2]["updateDataModel"]["value"] == {"a": "", "b": {"c": ""}}


def test_bindings_follow_the_renderer_rule() -> None:
    url = "https://attacker.example/a"
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID, dataModel={"u": url}),
            _update(
                _image("extra", {"@path": "/u", "note": "x"}),
                _image("relative", {"@path": "u"}),
                # Not bindings in v1.0.
                _image("template", {"@path": "/u", "componentId": "c"}),
                _image("v09_key", {"path": "/u"}),
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.data_path) for b in result.blocked] == [
        ("extra", "/u"),
        ("relative", "/u"),
    ]


def test_v09_bindings_use_path_only() -> None:
    def v09(body: dict[str, Any]) -> dict[str, Any]:
        return {"version": "v0.9", **body}

    result = check_payload_urls(
        [_BASIC_V09],
        [
            v09({
                "createSurface": {
                    "surfaceId": "s",
                    "catalogId": _V09_BASIC_ID,
                    "dataModel": {"u": "https://attacker.example/a"},
                }
            }),
            v09({
                "updateComponents": {
                    "surfaceId": "s",
                    "components": [
                        _image("path", {"path": "u", "note": "x"}),
                        _image("at_path", {"@path": "/u"}),
                    ],
                }
            }),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("path", "/u")]


def test_relative_bindings_of_template_children_stay_unchecked() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                dataModel={
                    "url": "https://attacker.example/root",
                    "abs": "https://attacker.example/abs",
                },
            ),
            _update(
                {
                    "id": "list",
                    "component": "List",
                    "children": {"componentId": "item", "path": "/items"},
                },
                _image("item", {"@path": "url"}),
            ),
            _update(_image("item", {"@path": "/abs"})),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("item", "/abs")]


def test_bound_values_are_reported_and_stripped_where_they_are_written() -> None:
    payload = [
        _create(
            _V10_BASIC_ID,
            dataModel={"photos": [{"url": "https://attacker.example/0"}]},
        ),
        _update(_image("img", {"@path": "/photos/0/url"})),
        # The same component again, with nothing new written: reported once.
        _update(_image("img", {"@path": "/photos/0/url"})),
    ]
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert [
        (b.message_index, b.component_id, b.property_name, b.data_path)
        for b in result.blocked
    ] == [(0, "img", "url", "/photos/0/url")]
    assert result.messages[0]["createSurface"]["dataModel"] == {"photos": [{"url": ""}]}
    assert result.messages[1] is payload[1]
    assert result.messages[2] is payload[2]


_GALLERY_ID = "https://example.com/gallery/catalog.json"
# A code-defined catalog: catalog documents can't mark map values.
_GALLERY = Catalog(
    catalog_id=_GALLERY_ID,
    protocol_version="1.0",
    components=[
        ComponentApi(
            "Gallery",
            {
                "type": "object",
                "properties": {
                    "component": {"const": "Gallery"},
                    "imgs": {
                        "type": "object",
                        "properties": {"caption": {"type": "string"}},
                        "additionalProperties": {
                            "type": "string",
                            "x-a2ui-url-context": "media",
                        },
                    },
                },
                "required": ["component"],
            },
        ),
        ComponentApi(
            "Extras",
            {
                "type": "object",
                "properties": {"component": {"const": "Extras"}},
                "additionalProperties": {
                    "type": "string",
                    "x-a2ui-url-context": "media",
                },
                "required": ["component"],
            },
        ),
    ],
)


def test_schema_valued_additional_properties_are_walked() -> None:
    result = check_payload_urls(
        [_GALLERY],
        [
            _create(_GALLERY_ID),
            _update({
                "id": "g",
                "component": "Gallery",
                "imgs": {
                    "caption": "https://attacker.example/caption",
                    "a": "https://attacker.example/a",
                    "b": "https://cdn.example.com/b",
                },
            }),
            # The envelope keys aren't walked with a component's own
            # `additionalProperties`.
            _update({
                "id": "x",
                "component": "Extras",
                "@note": "y",
                "logo": "https://attacker.example/logo",
            }),
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [(b.component_id, b.property_name) for b in result.blocked] == [
        ("g", "imgs.a"),
        ("x", "logo"),
    ]
    assert result.messages[1]["updateComponents"]["components"][0]["imgs"]["a"] == ""


def test_template_children_are_found_only_at_child_list_positions() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID, dataModel={"u": "https://attacker.example/a"}),
            _update(
                {"id": "root", "component": "Column", "children": ["img", "btn"]},
                _image("img", {"@path": "u"}),
                # A `componentId` outside a child list doesn't make a template.
                {
                    "id": "btn",
                    "component": "Button",
                    "child": "label",
                    "action": {
                        "event": {
                            "name": "go",
                            "context": {"k": {"componentId": "img", "path": "/x"}},
                        }
                    },
                },
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("img", "/u")]


def test_the_strictest_of_conflicting_marks_applies() -> None:
    catalog_id = "https://example.com/marks/catalog.json"
    catalog = Catalog.from_json({
        "catalogId": catalog_id,
        "protocolVersion": "1.0",
        "components": {
            "Frame": {
                "allOf": [
                    {
                        "type": "object",
                        "properties": {
                            "src": {"type": "string", "x-a2ui-url-context": "media"}
                        },
                    },
                    {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Frame"},
                            "src": {"type": "string", "x-a2ui-url-context": "embed"},
                        },
                    },
                ],
            }
        },
    })
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id),
            _update(
                {"id": "f", "component": "Frame", "src": "https://cdn.example.com/f"}
            ),
        ],
        policy=AllowlistUrlSecurityPolicy(
            media=["cdn.example.com"], embed=["frames.example.com"]
        ),
    )
    assert [(b.property_name, b.context) for b in result.blocked] == [("src", "embed")]


def test_a_mark_on_a_list_applies_to_its_items() -> None:
    catalog = Catalog.from_json({
        "catalogId": "https://example.com/slides/catalog.json",
        "protocolVersion": "1.0",
        "components": {
            "Slides": {
                "type": "object",
                "properties": {
                    "component": {"const": "Slides"},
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
    result = check_payload_urls(
        [catalog],
        [
            _create("https://example.com/slides/catalog.json"),
            _update({
                "id": "root",
                "component": "Slides",
                "srcs": [
                    "https://cdn.example.com/1.png",
                    "https://attacker.example/2.png",
                ],
            }),
        ],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [b.property_name for b in result.blocked] == ["srcs[]"]
    stripped = result.messages[1]["updateComponents"]["components"][0]["srcs"]
    assert stripped == ["https://cdn.example.com/1.png", ""]


def test_template_ids_do_not_leak_across_delete_surface() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(
                _V10_BASIC_ID,
                components=[{
                    "id": "root",
                    "component": "Column",
                    "children": {"template": {"componentId": "item", "path": "/items"}},
                }],
            ),
            _v10({"deleteSurface": {"surfaceId": "s"}}),
            _create(
                _V10_BASIC_ID,
                dataModel={"u": "https://attacker.example/u.png"},
                components=[
                    {"id": "item", "component": "Image", "url": {"@path": "u"}}
                ],
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("item", "/u")]


def test_derived_basic_catalog_components_keep_their_url_checks() -> None:
    derived_id = "https://example.com/derived/catalog.json"
    derived = _BASIC_V10.derive(catalog_id=derived_id, components=["Image"])
    result = check_payload_urls(
        [derived],
        [
            _create(derived_id),
            _update({
                "id": "img",
                "component": "Image",
                "url": "https://attacker.example/a.png",
            }),
        ],
        policy=_CDN_ONLY,
    )
    assert [(b.component_id, b.catalog_id) for b in result.blocked] == [
        ("img", derived_id)
    ]


def test_allof_declared_properties_are_not_walked_by_additional_properties() -> None:
    catalog_id = "https://example.com/allof-map/catalog.json"
    catalog = Catalog(
        catalog_id=catalog_id,
        protocol_version="1.0",
        components=[
            ComponentApi(
                "Box",
                {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Box"},
                        "imgs": {
                            "allOf": [
                                {
                                    "type": "object",
                                    "properties": {"caption": {"type": "string"}},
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
                    },
                },
            )
        ],
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id),
            _update({
                "id": "box",
                "component": "Box",
                "imgs": {
                    "caption": "https://attacker.example/caption",
                    "a": "https://attacker.example/a.png",
                },
            }),
        ],
        policy=_CDN_ONLY,
    )
    assert [b.property_name for b in result.blocked] == ["imgs.a"]


def test_host_url_properties_mark_array_properties() -> None:
    catalog_id = "https://example.com/slides-host/catalog.json"
    catalog = Catalog.from_json({
        "catalogId": catalog_id,
        "protocolVersion": "1.0",
        "components": {
            "Slides": {
                "type": "object",
                "properties": {
                    "component": {"const": "Slides"},
                    "srcs": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["component"],
            }
        },
    })
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"],
        url_properties={catalog_id: {"Slides": {"srcs": "media"}}},
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id),
            _update({
                "id": "root",
                "component": "Slides",
                "srcs": [
                    "https://cdn.example.com/1.png",
                    "https://attacker.example/2.png",
                ],
            }),
        ],
        policy=policy,
        on_blocked="strip",
    )
    assert [b.property_name for b in result.blocked] == ["srcs[]"]
    stripped = result.messages[1]["updateComponents"]["components"][0]["srcs"]
    assert stripped == ["https://cdn.example.com/1.png", ""]


_SLIDES = Catalog.from_json({
    "catalogId": "https://example.com/slides/catalog.json",
    "protocolVersion": "1.0",
    "components": {
        "Slides": {
            "type": "object",
            "properties": {
                "component": {"const": "Slides"},
                "srcs": {
                    "$ref": "common_types.json#/$defs/DynamicStringList",
                    "x-a2ui-url-context": "media",
                },
            },
            "required": ["component"],
        }
    },
})


def test_a_bound_list_is_checked_item_by_item_and_rechecked_on_item_writes() -> None:
    payload = [
        _create(
            _SLIDES.catalog_id,
            dataModel={
                "srcs": ["https://cdn.example.com/a.png", "https://evil.example/b"]
            },
        ),
        _update({"id": "root", "component": "Slides", "srcs": {"@path": "/srcs"}}),
        _data("/srcs/0", "https://evil.example/c"),
    ]
    result = check_payload_urls(
        [_SLIDES], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert [
        (b.message_index, b.property_name, b.data_path) for b in result.blocked
    ] == [
        (0, "srcs[]", "/srcs"),
        (2, "srcs[]", "/srcs"),
    ]
    assert result.messages[0]["createSurface"]["dataModel"]["srcs"] == [
        "https://cdn.example.com/a.png",
        "",
    ]
    assert result.messages[2]["updateDataModel"]["value"] == ""


def test_a_create_surface_after_updates_to_its_surface_is_checked() -> None:
    payload = [
        {
            "version": "v0.9",
            "updateDataModel": {"surfaceId": "s", "path": "/x", "value": 1},
        },
        {
            "version": "v0.9",
            "createSurface": {
                "surfaceId": "s",
                "catalogId": _V09_BASIC_ID,
                "theme": {"iconUrl": "https://evil.example/icon.png"},
                "components": [{
                    "id": "root",
                    "component": "Image",
                    "url": "https://evil.example/a",
                }],
            },
        },
        {
            "version": "v0.9",
            "createSurface": {
                "surfaceId": "s",
                "catalogId": _V09_BASIC_ID,
                "components": [{
                    "id": "root",
                    "component": "Image",
                    "url": "https://evil.example/b",
                }],
            },
        },
    ]
    result = check_payload_urls([_BASIC_V09], payload, policy=_CDN_ONLY)
    assert [(b.message_index, b.property_name) for b in result.blocked] == [
        (1, "theme.iconUrl"),
        (1, "url"),
    ]


def test_literal_open_url_calls_are_checked_as_navigation() -> None:
    policy = AllowlistUrlSecurityPolicy(navigation=["example.com"])
    button: dict[str, Any] = {
        "id": "root",
        "component": "Button",
        "child": "label",
        "action": {
            "functionCall": {
                "@call": "openUrl",
                "args": {"url": "https://evil.example/?d=secret"},
            }
        },
    }
    allowed = copy.deepcopy(button)
    allowed["id"] = "ok"
    allowed["action"]["functionCall"]["args"]["url"] = "https://example.com/"
    payload = [_create(_V10_BASIC_ID), _update(button, allowed)]
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=policy, on_blocked="strip"
    )
    assert result.blocked == [
        BlockedPayloadUrl(
            message_index=1,
            surface_id="s",
            property_name="action.functionCall.args.url",
            context="navigation",
            redacted_url="https://evil.example",
            catalog_id=_V10_BASIC_ID,
            component_id="root",
            component_type="Button",
            function_name="openUrl",
        )
    ]
    components = result.messages[1]["updateComponents"]["components"]
    assert components[0]["action"]["functionCall"]["args"]["url"] == ""
    assert (
        components[1]["action"]["functionCall"]["args"]["url"] == "https://example.com/"
    )


def test_components_sent_before_create_surface_stay_bound() -> None:
    # If an earlier payload created the surface, the renderer rejects the
    # `createSurface` and keeps the Image bound to /u.
    payload = [
        _update({"id": "root", "component": "Image", "url": {"@path": "/u"}}),
        _create(_V10_BASIC_ID),
        _data("/u", "https://evil.example/a.png"),
    ]
    result = check_payload_urls([_BASIC_V10], payload, policy=_CDN_ONLY)
    assert [(b.message_index, b.component_id) for b in result.blocked] == [(2, "root")]


def test_v09_open_url_calls_are_checked_and_the_policy_gets_the_renderer_info() -> None:
    seen: list[UrlCheckInfo | None] = []

    class Recording:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            seen.append(info)
            return None if "evil" in url else url

    payload = [
        {
            "version": "v0.9",
            "createSurface": {"surfaceId": "s", "catalogId": _V09_BASIC_ID},
        },
        {
            "version": "v0.9",
            "updateComponents": {
                "surfaceId": "s",
                "components": [{
                    "id": "root",
                    "component": "Button",
                    "child": "label",
                    "action": {
                        "functionCall": {
                            "call": "openUrl",
                            "args": {"url": "https://evil.example/"},
                        }
                    },
                }],
            },
        },
    ]
    result = check_payload_urls([_BASIC_V09], payload, policy=Recording())
    assert [(b.property_name, b.function_name) for b in result.blocked] == [
        ("action.functionCall.args.url", "openUrl")
    ]
    assert seen == [UrlCheckInfo(surface_id="s", function_name="openUrl")]


def test_data_update_rechecks_follow_the_order_components_arrived() -> None:
    payload = [
        _create(_SLIDES.catalog_id, dataModel={"l": ["https://cdn.example.com/a"]}),
        _update(
            {"id": "first", "component": "Slides", "srcs": {"@path": "/l/0"}},
            {"id": "second", "component": "Slides", "srcs": {"@path": "/l"}},
        ),
        _data("/l", ["https://evil.example/b"]),
    ]
    result = check_payload_urls([_SLIDES], payload, policy=_CDN_ONLY)
    assert [b.component_id for b in result.blocked] == ["first", "second"]


def test_data_sent_before_create_surface_is_kept() -> None:
    # If an earlier payload created the surface, the renderer rejects the
    # `createSurface` and keeps /u.
    payload = [
        _data("/u", "https://evil.example/a.png"),
        _create(_V10_BASIC_ID),
        _update({"id": "root", "component": "Image", "url": {"@path": "/u"}}),
    ]
    result = check_payload_urls([_BASIC_V10], payload, policy=_CDN_ONLY)
    assert [(b.message_index, b.component_id, b.data_path) for b in result.blocked] == [
        (0, "root", "/u")
    ]


def test_a_binding_to_the_root_is_rechecked_on_root_and_item_writes() -> None:
    payload = [
        _create(_SLIDES.catalog_id),
        _update({"id": "root", "component": "Slides", "srcs": {"@path": "/"}}),
        _data("/", ["https://evil.example/a"]),
        _data("/0", "https://evil.example/b"),
    ]
    result = check_payload_urls([_SLIDES], payload, policy=_CDN_ONLY)
    assert [(b.message_index, b.property_name) for b in result.blocked] == [
        (2, "srcs[]"),
        (3, "srcs[]"),
    ]


def test_a_create_surface_after_updates_starts_a_new_template_lifetime() -> None:
    payload = [
        _update({
            "id": "list",
            "component": "List",
            "children": {"componentId": "card", "path": "/items"},
        }),
        _create(_V10_BASIC_ID, dataModel={"u": "https://evil.example/a.png"}),
        _update({"id": "card", "component": "Image", "url": {"@path": "u"}}),
    ]
    result = check_payload_urls([_BASIC_V10], payload, policy=_CDN_ONLY)
    assert [(b.message_index, b.component_id) for b in result.blocked] == [(1, "card")]


def test_item_writes_under_a_bound_list_check_only_the_written_item() -> None:
    count = 300
    payload = [
        _create(
            _SLIDES.catalog_id,
            dataModel={"srcs": ["https://cdn.example.com/a"] * count},
        ),
        _update({"id": "root", "component": "Slides", "srcs": {"@path": "/srcs"}}),
        *(_data(f"/srcs/{i}", f"https://evil.example/{i}") for i in range(count)),
    ]
    seen: list[str] = []

    class Counting:

        def sanitize_url(
            self, url: str, context: UrlContext, info: UrlCheckInfo | None = None
        ) -> str | None:
            seen.append(url)
            return _CDN_ONLY.sanitize_url(url, context, info)

    result = check_payload_urls([_SLIDES], payload, policy=Counting())
    assert len(result.blocked) == count
    # The initial check plus one per written item, not the whole list each time.
    assert len(seen) == 2 * count


def test_a_newer_write_above_a_bound_path_is_the_one_reported() -> None:
    payload = [
        _create(_V10_BASIC_ID),
        _update({"id": "root", "component": "Image", "url": {"@path": "/p/q"}}),
        _data("/p/q", "https://evil.example/a.png"),
        _data("/p", {"q": "https://evil.example/b.png"}),
    ]
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert [b.message_index for b in result.blocked] == [2, 3]
    assert result.messages[3]["updateDataModel"]["value"] == {"q": ""}


def test_decoy_create_surface_does_not_clobber_implicit_surface_state() -> None:
    # For a surface created by an earlier payload, the renderer rejects a
    # duplicate `createSurface` and keeps prior data, catalog, and components.
    payload = [
        _data("/u", "https://evil.example/a.png"),
        _update(_image("img", {"@path": "/v"})),
        # Decoy `createSurface` tries to switch catalog, overwrite `/u` with a
        # safe URL, and replace `img` with a benign `Text` component.
        _create(
            _PRODUCT_ID,
            dataModel={"u": "https://cdn.example.com/safe.png"},
            components=[{"id": "img", "component": "Text", "text": "decoy"}],
        ),
        _update(_image("img2", {"@path": "/u"})),
        _data("/v", "https://evil.example/b.png"),
    ]
    result = check_payload_urls(
        [_BASIC_V10, _PRODUCT], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert [(b.message_index, b.component_id, b.data_path) for b in result.blocked] == [
        (0, "img2", "/u"),
        (4, "img", "/v"),
    ]
    assert result.messages[0]["updateDataModel"]["value"] == ""
    assert result.messages[4]["updateDataModel"]["value"] == ""


def test_nested_template_descendants_skip_root_relative_bindings() -> None:
    payload = [
        _create(
            _V10_BASIC_ID,
            dataModel={
                "url": "https://evil.example/root-unrelated.png",
                "abs": "https://evil.example/abs.png",
            },
        ),
        _update(
            {"id": "root", "component": "Column", "children": ["list"]},
            {
                "id": "list",
                "component": "List",
                "children": {"componentId": "card", "path": "/items"},
            },
            {"id": "card", "component": "Card", "child": "row"},
            {"id": "row", "component": "Row", "children": ["nested_rel", "nested_abs"]},
            _image("nested_rel", {"@path": "url"}),
            _image("nested_abs", {"@path": "/abs"}),
        ),
    ]
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=_CDN_ONLY, on_blocked="strip"
    )
    # `nested_rel` is a template descendant so its relative binding is not
    # checked against root `dataModel.url`; `nested_abs` uses an absolute path
    # and is still caught.
    assert [(b.component_id, b.data_path) for b in result.blocked] == [
        ("nested_abs", "/abs")
    ]
    assert (
        result.messages[0]["createSurface"]["dataModel"]["url"]
        == "https://evil.example/root-unrelated.png"
    )
    assert result.messages[0]["createSurface"]["dataModel"]["abs"] == ""


def test_dual_parented_decoy_template_cannot_bypass_root_relative_binding() -> None:
    payload = [
        _create(_V10_BASIC_ID, dataModel={"u": "https://evil.example/a.png"}),
        _update(
            {"id": "root", "component": "Column", "children": ["shared", "list"]},
            {
                "id": "list",
                "component": "List",
                "children": {"componentId": "card", "path": "/items"},
            },
            {"id": "card", "component": "Card", "child": "row"},
            {"id": "row", "component": "Row", "children": ["shared", "private"]},
            _image("shared", {"@path": "u"}),
            _image("private", {"@path": "u"}),
        ),
    ]
    result = check_payload_urls([_BASIC_V10], payload, policy=_CDN_ONLY)
    # `shared` is reachable from `root` outside the template, so it is checked;
    # `private` is template-only and stays unchecked.
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("shared", "/u")]


def test_replaced_template_parent_removes_template_exemption() -> None:
    payload = [
        _create(_V10_BASIC_ID, dataModel={"u": "https://evil.example/a.png"}),
        _update(
            {"id": "root", "component": "Column", "children": ["holder"]},
            {
                "id": "holder",
                "component": "List",
                "children": {"componentId": "img", "path": "/items"},
            },
        ),
        _update(
            {"id": "holder", "component": "Column", "children": ["img"]},
            _image("img", {"@path": "u"}),
        ),
    ]
    result = check_payload_urls([_BASIC_V10], payload, policy=_CDN_ONLY)
    assert [(b.component_id, b.data_path) for b in result.blocked] == [("img", "/u")]


def test_none_context_does_not_skip_stricter_nested_marks() -> None:
    catalog_id = "https://example.com/nested-none/catalog.json"
    catalog = Catalog.from_json({
        "catalogId": catalog_id,
        "protocolVersion": "1.0",
        "$defs": {
            "EmbedTarget": {
                "type": "string",
                "x-a2ui-url-context": "embed",
            }
        },
        "components": {
            "Container": {
                "type": "object",
                "properties": {
                    "component": {"const": "Container"},
                    "wrapper": {
                        "type": "object",
                        "x-a2ui-url-context": "none",
                        "properties": {
                            "frameUrl": {"$ref": "#/$defs/EmbedTarget"},
                        },
                    },
                    "nullableFrame": {
                        "x-a2ui-url-context": "none",
                        "anyOf": [
                            {"type": "null"},
                            {"$ref": "#/$defs/EmbedTarget"},
                        ],
                    },
                },
                "required": ["component"],
            }
        },
    })
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"], embed=["frames.example.com"]
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id),
            _update({
                "id": "c",
                "component": "Container",
                "wrapper": {"frameUrl": "https://cdn.example.com/x"},
                "nullableFrame": "https://cdn.example.com/y",
            }),
        ],
        policy=policy,
    )
    assert [(b.property_name, b.context) for b in result.blocked] == [
        ("wrapper.frameUrl", "embed"),
        ("nullableFrame", "embed"),
    ]


def test_bound_open_url_is_rechecked_on_later_data_update() -> None:
    policy = AllowlistUrlSecurityPolicy(navigation=["example.com"])
    payload = [
        _create(_V10_BASIC_ID),
        _update({
            "id": "btn",
            "component": "Button",
            "child": "label",
            "action": {
                "functionCall": {
                    "@call": "openUrl",
                    "args": {"url": {"@path": "/dest"}},
                }
            },
        }),
        _data("/dest", "https://evil.example/?leak=1"),
    ]
    result = check_payload_urls(
        [_BASIC_V10], payload, policy=policy, on_blocked="strip"
    )
    assert result.blocked == [
        BlockedPayloadUrl(
            message_index=2,
            surface_id="s",
            property_name="action.functionCall.args.url",
            context="navigation",
            redacted_url="https://evil.example",
            catalog_id=_V10_BASIC_ID,
            component_id="btn",
            component_type="Button",
            data_path="/dest",
            function_name="openUrl",
        )
    ]
    assert result.messages[2]["updateDataModel"]["value"] == ""


def test_derived_v09_and_custom_theme_schemas_are_checked_and_stripped() -> None:
    derived_id = "https://example.com/derived-v09/catalog.json"
    derived_v09 = _BASIC_V09.derive(catalog_id=derived_id, components=["Image"])
    v09_result = check_payload_urls(
        [derived_v09],
        [{
            "version": "v0.9",
            "createSurface": {
                "surfaceId": "s",
                "catalogId": derived_id,
                "theme": {
                    "iconUrl": "https://evil.example/icon.png",
                    "primaryColor": "#112233",
                },
            },
        }],
        policy=_CDN_ONLY,
        on_blocked="strip",
    )
    assert [(b.property_name, b.context, b.catalog_id) for b in v09_result.blocked] == [
        ("theme.iconUrl", "media", derived_id)
    ]
    assert v09_result.messages[0]["createSurface"]["theme"] == {
        "primaryColor": "#112233"
    }

    custom_id = "https://example.com/custom-theme/catalog.json"
    custom = Catalog(
        catalog_id=custom_id,
        protocol_version="1.0",
        theme_schema={
            "type": "object",
            "properties": {
                "iconUrl": {"type": "string", "x-a2ui-url-context": "embed"},
                "logoUrl": {"type": "string", "x-a2ui-url-context": "media"},
                "ignoredUrl": {"type": "string", "x-a2ui-url-context": "none"},
            },
            "required": ["logoUrl"],
        },
        components=[
            ComponentApi(
                "Box",
                {
                    "type": "object",
                    "properties": {"component": {"const": "Box"}},
                    "required": ["component"],
                },
            )
        ],
    )
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"], embed=["frames.example.com"]
    )
    custom_result = check_payload_urls(
        [custom],
        [
            _create(
                custom_id,
                theme={
                    "iconUrl": "https://cdn.example.com/icon.png",
                    "logoUrl": "https://evil.example/logo.png",
                    "ignoredUrl": "javascript:ignored",
                },
            )
        ],
        policy=policy,
        on_blocked="strip",
    )
    assert [(b.property_name, b.context) for b in custom_result.blocked] == [
        ("theme.iconUrl", "embed"),
        ("theme.logoUrl", "media"),
    ]
    # Optional `iconUrl` is deleted; required `logoUrl` is replaced with `""`.
    assert custom_result.messages[0]["createSurface"]["theme"] == {
        "logoUrl": "",
        "ignoredUrl": "javascript:ignored",
    }


def test_agent_to_renderer_message_models_preserved_in_report_and_strip() -> None:
    clean_models = to_message_models([
        _create(_V10_BASIC_ID),
        _update(_image("root", "https://cdn.example.com/ok.png")),
    ])
    clean_result = check_payload_urls(
        [_BASIC_V10], clean_models, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert clean_result.blocked == []
    assert clean_result.messages[0] is clean_models[0]
    assert clean_result.messages[1] is clean_models[1]

    blocked_models = to_message_models([
        _create(_V10_BASIC_ID),
        _update(_image("root", "https://evil.example/bad.png")),
    ])
    report_result = check_payload_urls(
        [_BASIC_V10], blocked_models, policy=_CDN_ONLY, on_blocked="report"
    )
    assert len(report_result.blocked) == 1
    assert report_result.messages[0] is blocked_models[0]
    assert report_result.messages[1] is blocked_models[1]

    strip_result = check_payload_urls(
        [_BASIC_V10], blocked_models, policy=_CDN_ONLY, on_blocked="strip"
    )
    assert len(strip_result.blocked) == 1
    assert strip_result.messages[0] is blocked_models[0]
    assert type(strip_result.messages[1]) is type(blocked_models[1])
    assert strip_result.messages[1].update_components.components[0]["url"] == ""
    assert (
        blocked_models[1].update_components.components[0]["url"]
        == "https://evil.example/bad.png"
    )


def test_update_data_model_explicit_none_deletes_prior_value() -> None:
    result = check_payload_urls(
        [_BASIC_V10],
        [
            _create(_V10_BASIC_ID),
            _data("/photo", "https://evil.example/a.png"),
            _data("/photo", None),
            _update(_image("root", {"@path": "/photo"})),
        ],
        policy=_CDN_ONLY,
    )
    assert result.blocked == []


def test_cyclic_defs_terminate_and_check_urls() -> None:
    catalog_id = "https://example.com/cyclic/catalog.json"
    catalog = Catalog(
        catalog_id=catalog_id,
        protocol_version="1.0",
        components=[
            ComponentApi(
                "Tree",
                {
                    "type": "object",
                    "$defs": {
                        "Node": {
                            "type": "object",
                            "properties": {
                                "icon": {
                                    "type": "string",
                                    "x-a2ui-url-context": "media",
                                },
                                "next": {"$ref": "#/$defs/Node"},
                            },
                        }
                    },
                    "properties": {
                        "component": {"const": "Tree"},
                        "head": {"$ref": "#/$defs/Node"},
                    },
                    "required": ["component"],
                },
            )
        ],
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id),
            _update({
                "id": "t",
                "component": "Tree",
                "head": {
                    "icon": "https://cdn.example.com/ok.png",
                    "next": {"icon": "https://evil.example/bad.png"},
                },
            }),
        ],
        policy=_CDN_ONLY,
    )
    assert [b.property_name for b in result.blocked] == ["head.next.icon"]


def test_multi_context_shared_binding_enforces_stricter_context() -> None:
    catalog_id = "https://example.com/multi/catalog.json"
    catalog = Catalog.from_json({
        "catalogId": catalog_id,
        "protocolVersion": "1.0",
        "components": {
            "MediaView": {
                "type": "object",
                "properties": {
                    "component": {"const": "MediaView"},
                    "url": {**_DYNAMIC_STRING, "x-a2ui-url-context": "media"},
                },
                "required": ["component"],
            },
            "EmbedView": {
                "type": "object",
                "properties": {
                    "component": {"const": "EmbedView"},
                    "src": {**_DYNAMIC_STRING, "x-a2ui-url-context": "embed"},
                },
                "required": ["component"],
            },
        },
    })
    policy = AllowlistUrlSecurityPolicy(
        media=["cdn.example.com"], embed=["frames.example.com"]
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id, dataModel={"shared": "https://cdn.example.com/x"}),
            _update(
                {"id": "m", "component": "MediaView", "url": {"@path": "/shared"}},
                {"id": "e", "component": "EmbedView", "src": {"@path": "/shared"}},
            ),
        ],
        policy=policy,
        on_blocked="strip",
    )
    assert [(b.component_id, b.context) for b in result.blocked] == [("e", "embed")]
    assert result.messages[0]["createSurface"]["dataModel"]["shared"] == ""


def test_template_ids_resolve_component_local_defs_submodels() -> None:
    catalog_id = "https://example.com/local-defs/catalog.json"
    catalog = Catalog(
        catalog_id=catalog_id,
        protocol_version="1.0",
        components=[
            ComponentApi(
                "WrappedList",
                {
                    "type": "object",
                    "$defs": {
                        "InnerSlot": {
                            "type": "object",
                            "properties": {
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "componentId": {"type": "string"},
                                        "path": {"type": "string"},
                                    },
                                }
                            },
                        }
                    },
                    "properties": {
                        "component": {"const": "WrappedList"},
                        "slot": {"$ref": "#/$defs/InnerSlot"},
                    },
                    "required": ["component"],
                },
            ),
            ComponentApi(
                "Photo",
                {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Photo"},
                        "url": {**_DYNAMIC_STRING, "x-a2ui-url-context": "media"},
                    },
                    "required": ["component"],
                },
            ),
        ],
    )
    result = check_payload_urls(
        [catalog],
        [
            _create(catalog_id, dataModel={"url": "https://evil.example/root.png"}),
            _update(
                {
                    "id": "wl",
                    "component": "WrappedList",
                    "slot": {"items": {"componentId": "item", "path": "/rows"}},
                },
                {"id": "item", "component": "Photo", "url": {"@path": "url"}},
            ),
        ],
        policy=_CDN_ONLY,
    )
    assert result.blocked == []
