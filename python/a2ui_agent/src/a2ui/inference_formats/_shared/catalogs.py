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

"""Compatibility shim re-exporting `a2ui.utils._catalogs`."""

from a2ui.utils._catalogs import (
    build_catalog_helpers,
    catalogs_defining,
    catalogs_protocol_version,
    check_catalogs,
    check_mixed_catalogs,
    release_line,
    surface_catalog_id,
)

__all__ = [
    "build_catalog_helpers",
    "catalogs_defining",
    "catalogs_protocol_version",
    "check_catalogs",
    "check_mixed_catalogs",
    "release_line",
    "surface_catalog_id",
]
