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

"""Shared RFC 5321 email validation helper for v0.9 and v1.0 basic catalogs."""

from __future__ import annotations

import re
from typing import Any

__all__ = ["is_valid_email"]

_EMAIL_REGEX = re.compile(
    r"[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+"
    r"(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@"
    r"(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+"
    r"[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?"
)


def is_valid_email(value: Any) -> bool:
    """Reports whether ``value`` is a valid RFC 5321 / JSON Schema email string."""
    return isinstance(value, str) and bool(_EMAIL_REGEX.fullmatch(value))
