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

"""The `openUrl` function body shared by the basic catalogs. Package-internal."""

from __future__ import annotations

from typing import Any

from ..exceptions import A2uiExpressionError, A2uiUrlBlockedError
from .url_security_policy import (
    UrlCheckInfo,
    apply_url_security_policy,
    check_url_baseline,
    redact_url,
)


def resolve_open_url(args: dict[str, Any], context: Any = None) -> str:
    """Validates and resolves a URL for `openUrl` against the URL security policy.

    Returns:
        The allowed (possibly rewritten) URL string.

    Raises:
        A2uiExpressionError: If `url` is missing or not a string.
        A2uiUrlBlockedError: If the policy blocks the URL.
    """
    surface = getattr(context, "surface", None)
    surface_id = getattr(surface, "id", None)
    url = args.get("url")
    if not isinstance(url, str):
        raise A2uiExpressionError(
            "openUrl requires a string 'url' argument.",
            expression="openUrl",
            surface_id=surface_id,
        )

    policy = getattr(surface, "url_security_policy", None)
    # Checked without a URL_BLOCKED warning: the error below reports it.
    allowed = (
        apply_url_security_policy(
            policy,
            url,
            "navigation",
            UrlCheckInfo(function_name="openUrl", surface_id=surface_id),
        )
        if policy is not None
        else check_url_baseline(url, "navigation")
    )
    if allowed is None:
        raise A2uiUrlBlockedError(
            "The URL security policy blocked the URL passed to openUrl"
            f" ({redact_url(url)}).",
            expression="openUrl",
            surface_id=surface_id,
        )
    return allowed


def execute_open_url(args: dict[str, Any], context: Any = None) -> None:
    """Checks a URL against the URL security policy as `navigation`.

    A headless core has no browser window to open, so an allowed call returns
    ``None``. Hosts that want custom navigation behavior can override
    ``openUrl`` on the catalog and call :func:`resolve_open_url`.

    Args:
        args: The function's arguments; `url` is the URL to open.
        context: The `DataContext` the function runs in, which supplies the
            surface's policy. Without one, only the baseline checks apply.

    Raises:
        A2uiExpressionError: If `url` is missing or not a string.
        A2uiUrlBlockedError: If the policy blocks the URL.
    """
    resolve_open_url(args, context)
    return None
