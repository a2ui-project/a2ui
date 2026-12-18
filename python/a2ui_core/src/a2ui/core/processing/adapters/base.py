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

"""Base classes, interfaces, and protocol compatibility helpers for version adapters."""

from collections.abc import Mapping, Sequence
from abc import ABC, abstractmethod
import copy
import dataclasses
from typing import Any
from pydantic import ValidationError
from ..operations import InternalOperation
from ..format_pydantic_error import (
    format_validation_error,
    format_validation_error_summary,
    to_json_pointer,
)
from ...exceptions import (
    A2uiErrorDetail,
    A2uiRecursionError,
    A2uiValidationError,
)
from ...state.validation_helpers import (
    MAX_GLOBAL_DEPTH,
    validate_recursion_and_paths,
)
from ...schema import AgentToRendererMessage, AgentToRendererMessagePayload, ProtocolVersion
from ...common.semver import (
    SemVer,
    normalize_version_string,
    to_canonical_version,
    to_semver,
)

# Canonical protocol versions supported by the A2UI runtime.
SUPPORTED_PROTOCOL_VERSIONS: frozenset[str] = frozenset({
    "0.8",
    "0.9",
    "0.9.1",
    "1.0",
})

# Maps an incoming message or surface protocol version to the set of catalog
# protocol specification versions that it can accommodate.
DEFAULT_CATALOG_COMPATIBILITY: dict[str, frozenset[str]] = {
    "0.8": frozenset({"0.8"}),
    "0.9": frozenset({"0.9", "0.9.1"}),
    "0.9.1": frozenset({"0.9.1", "0.9"}),
    "1.0": frozenset({"1.0"}),
}


def is_catalog_version_compatible(
    catalog_version: ProtocolVersion | str | SemVer | None,
    message_version: ProtocolVersion | str | SemVer | None,
    compatibility_map: dict[str, frozenset[str]] | None = None,
) -> bool:
    """Evaluates catalog protocol compatibility against a message version.

    Compatibility is verified against explicit supported version sets.
    Minor formatting differences ('v1.0', '1.0', '1.0.0', 'v1_0') normalize
    to the same canonical version.

    Args:
        catalog_version: The catalog's declared protocol version.
        message_version: The incoming message or surface declared protocol version.
        compatibility_map: Optional explicit compatibility mapping. Defaults to DEFAULT_CATALOG_COMPATIBILITY.

    Returns:
        Whether the catalog version is compatible with the message version.
    """
    if not catalog_version or not message_version:
        return False
    catalog_canonical = to_canonical_version(catalog_version)
    message_canonical = to_canonical_version(message_version)
    if catalog_canonical and message_canonical:
        if catalog_canonical == message_canonical:
            return True
        mapping = (
            compatibility_map
            if compatibility_map is not None
            else DEFAULT_CATALOG_COMPATIBILITY
        )
        compatible = mapping.get(message_canonical)
        if compatible and catalog_canonical in compatible:
            return True

        # For SemVer >= 1.0.0, releases within the same major version are compatible,
        # ignoring pre-release identifiers.
        catalog_semver = to_semver(catalog_version)
        message_semver = to_semver(message_version)
        if (
            catalog_semver
            and message_semver
            and catalog_semver.major >= 1
            and catalog_semver.major == message_semver.major
        ):
            return True
        return False

    # Fallback for non-semver custom identifiers (e.g. 'custom' vs 'Vcustom')
    if not isinstance(catalog_version, str) or not isinstance(message_version, str):
        return False
    normalized_catalog = normalize_version_string(catalog_version)
    normalized_message = normalize_version_string(message_version)
    return bool(normalized_catalog and normalized_catalog == normalized_message)


class VersionAdapter(ABC):
    """Abstract base class for protocol version adapters."""

    @property
    @abstractmethod
    def version(self) -> ProtocolVersion:
        """The protocol version handled by this adapter (e.g. ProtocolVersion.V1_0)."""
        pass

    @property
    def valid_actions(self) -> set[str]:
        """Set of action keys supported by this version adapter."""
        return set()

    @property
    def compatible_catalog_versions(self) -> frozenset[str]:
        """Set of canonical catalog protocol versions compatible with this adapter."""
        ver_str = (
            self.version.value if hasattr(self.version, "value") else str(self.version)
        )
        canonical = to_canonical_version(ver_str)
        return frozenset({canonical}) if canonical else frozenset()

    def is_catalog_compatible(
        self, catalog_version: ProtocolVersion | str | SemVer | None
    ) -> bool:
        """Checks if a catalog protocol version is compatible with this adapter.

        Args:
            catalog_version: The catalog's declared protocol version.

        Returns:
            Whether the catalog version is compatible with this adapter.
        """
        if not catalog_version:
            return False
        return is_catalog_version_compatible(catalog_version, self.version)

    @abstractmethod
    def extract_operations(
        self,
        payload: AgentToRendererMessagePayload,
    ) -> list[InternalOperation]:
        """Converts a raw message payload or payload list into canonical internal operations."""
        pass


class BaseVersionAdapter(VersionAdapter, ABC):
    """Base class providing action validation and operation extraction logic."""

    @property
    @abstractmethod
    def valid_actions(self) -> set[str]:
        """The set of valid message action keys supported by this protocol version."""
        pass

    @property
    @abstractmethod
    def schema(self) -> Any:
        """Returns the Pydantic wrapper model for envelope validation of this protocol version."""
        pass

    def prepare_payload_for_validation(self, msg_obj: dict[str, Any]) -> dict[str, Any]:
        """Normalizes the message object before running schema validation."""
        payload = copy.deepcopy(msg_obj)
        ver = payload.get("version")
        adapter_ver = (
            self.version.value if hasattr(self.version, "value") else str(self.version)
        )
        if (
            isinstance(ver, str)
            and adapter_ver.startswith("v")
            and not ver.startswith("v")
        ):
            canonical = to_canonical_version(ver)
            if canonical and canonical in self.compatible_catalog_versions:
                payload["version"] = f"v{canonical}"
        return payload

    def _raise_missing_action_error(self, message: dict[str, Any]) -> None:
        """Raises A2uiValidationError when no valid action key is present in message."""
        ver_str = (
            self.version.value if hasattr(self.version, "value") else str(self.version)
        )
        from .factory import VersionAdapterFactory

        all_known = VersionAdapterFactory.all_known_actions()
        other_actions = [k for k in message if k in all_known]
        if other_actions:
            msg = (
                f"Invalid {ver_str} message: action '{other_actions[0]}' is not"
                f" supported in protocol version {ver_str}. Allowed actions:"
                f" {', '.join(sorted(self.valid_actions))}."
            )
            has_ver = "version" in message
            details = (
                [
                    A2uiErrorDetail(
                        path="messages.0.version",
                        code="invalid_value",
                        message=msg,
                    )
                ]
                if has_ver
                else []
            )
            raise A2uiValidationError(
                msg,
                details=details,
                path="/version" if has_ver else None,
            )
        raise A2uiValidationError(
            f"Invalid {ver_str} message: message must contain exactly one update"
            f" action: {', '.join(sorted(self.valid_actions))}."
        )

    def _extract_single_action(self, message: dict[str, Any]) -> str:
        """Validates presence of exactly one action key from valid_actions."""
        update_types = sorted([k for k in self.valid_actions if k in message])
        if len(update_types) > 1:
            raise A2uiValidationError(
                "Message contains multiple conflicting update actions:"
                f" {', '.join(update_types)}."
            )
        if not update_types:
            self._raise_missing_action_error(message)
        action = update_types[0]
        if isinstance(message.get(action), dict):
            self._get_surface_id(message[action], action)
        return action

    def _get_surface_id(self, action_dict: dict[str, Any], action: str = "") -> str:
        """Extracts surfaceId and validates that it is a string."""
        if "surfaceId" in action_dict:
            val = action_dict["surfaceId"]
            if not isinstance(val, str):
                detail_path = (
                    f"messages.0.{action}.surfaceId" if action else "surfaceId"
                )
                raise A2uiValidationError(
                    "surfaceId must be a string",
                    details=[
                        A2uiErrorDetail(
                            path=detail_path,
                            code="type_mismatch",
                            message="surfaceId must be a string",
                        )
                    ],
                    path="/surfaceId",
                )
            return val
        return ""

    def _unwrap_message_items(
        self,
        payload: Any,
        wrapper_depth: int = 0,
    ) -> list[Any]:
        """Unwraps batch arrays and `{"messages": [...]}` envelopes into individual messages."""
        if wrapper_depth > MAX_GLOBAL_DEPTH:
            raise A2uiRecursionError(
                f"Global recursion limit exceeded: Depth > {MAX_GLOBAL_DEPTH}"
            )
        raw: Any = (
            payload.model_dump(by_alias=True, exclude_none=True)
            if hasattr(payload, "model_dump")
            else payload
        )
        if isinstance(raw, list):
            items: list[Any] = []
            for child in raw:
                items.extend(self._unwrap_message_items(child, wrapper_depth + 1))
            return items
        if (
            isinstance(raw, dict)
            and "messages" in raw
            and isinstance(raw["messages"], list)
        ):
            # Keys beside "messages" carry no operations and are otherwise ignored.
            # Their depth counts from the wrapper that holds them.
            validate_recursion_and_paths(
                {k: v for k, v in raw.items() if k != "messages"},
                start_depth=wrapper_depth,
            )
            return self._unwrap_message_items(raw["messages"], wrapper_depth + 1)
        return [raw]

    def extract_operations(
        self,
        payload: AgentToRendererMessagePayload,
    ) -> list[InternalOperation]:
        """Unwraps payloads and delegates validated action messages to action handlers."""
        if payload is None:
            return []
        if isinstance(payload, list) and not payload:
            return []

        items = self._unwrap_message_items(payload)
        for item in items:
            validate_recursion_and_paths(item)
        for item in items:
            if isinstance(item, dict):
                self._extract_single_action(item)

        ops: list[InternalOperation] = []
        for item in items:
            ops.extend(self._extract_single_message_operations(item))
        return ops

    def _extract_single_message_operations(
        self,
        raw_payload: Any,
    ) -> list[InternalOperation]:
        """Validates and extracts operations from one unwrapped message object."""
        if not isinstance(raw_payload, dict):
            return []

        action = self._extract_single_action(raw_payload)
        if not isinstance(raw_payload[action], dict):
            raise A2uiValidationError(
                f"Payload for action '{action}' must be an object"
            )

        self._validate_message_version(raw_payload)
        prepared_msg = self.prepare_payload_for_validation(raw_payload)
        try:
            self.schema.model_validate({"messages": [prepared_msg]})
        except ValidationError as e:
            self._raise_envelope_validation_error(e, raw_payload, action)

        return self._extract_operations_for_action(action, raw_payload)

    def _validate_message_version(self, raw_payload: dict[str, Any]) -> None:
        """Checks the `version` header on v0.9 and later envelopes."""
        ver_str = (
            self.version.value if hasattr(self.version, "value") else str(self.version)
        )
        if ver_str == "v0.8":
            return
        if "version" not in raw_payload:
            msg = (
                f"Invalid {ver_str} message: version: 'version' is a required property"
            )
            raise A2uiValidationError(
                msg,
                details=[
                    A2uiErrorDetail(
                        path="messages.0.version",
                        code="missing_field",
                        message="'version' is a required property",
                    )
                ],
                path="/version",
            )
        raw_ver = raw_payload["version"]
        canonical_ver = (
            to_canonical_version(raw_ver)
            if isinstance(raw_ver, (str, ProtocolVersion, SemVer))
            else None
        )
        if canonical_ver and canonical_ver in self.compatible_catalog_versions:
            return
        expected = self._format_expected_versions(ver_str)
        msg = f"Invalid {ver_str} message: version: Input should be {expected}"
        raise A2uiValidationError(
            msg,
            details=[
                A2uiErrorDetail(
                    path="messages.0.version",
                    code="invalid_value",
                    message=f"Input should be {expected}",
                )
            ],
            path="/version",
        )

    def _format_expected_versions(self, ver_str: str) -> str:
        if len(self.compatible_catalog_versions) == 1:
            return f"'{ver_str}'"
        versions = sorted(f"v{v}" for v in self.compatible_catalog_versions)
        return f"one of {versions}"

    def _raise_envelope_validation_error(
        self,
        e: ValidationError,
        raw_payload: dict[str, Any],
        action: str,
    ) -> None:
        """Formats and raises A2uiValidationError from a Pydantic envelope ValidationError."""
        summary = format_validation_error_summary(
            e,
            messages=[raw_payload],
            valid_actions=self.valid_actions,
            strip_messages_prefix=True,
        )
        details = format_validation_error(
            e,
            messages=[raw_payload],
            valid_actions=self.valid_actions,
            strip_messages_prefix=False,
        )
        err_path = to_json_pointer(details[0].path) if details else None
        raw_action = raw_payload.get(action)
        action_dict = raw_action if isinstance(raw_action, dict) else {}
        raw_sid = action_dict.get("surfaceId")
        sid = raw_sid if isinstance(raw_sid, str) else None
        raw_fc = action_dict.get("functionCallId")
        fc_id = raw_fc if isinstance(raw_fc, str) else None
        err_code = "INVALID_FUNCTION_CALL" if action == "callRendererFunction" else None
        details = [
            dataclasses.replace(d, surface_id=sid) if d.surface_id is None else d
            for d in details
        ]
        ver_str = (
            self.version.value if hasattr(self.version, "value") else str(self.version)
        )
        raise A2uiValidationError(
            f"Invalid {ver_str} message: {summary}",
            details=details,
            code=err_code,
            path=err_path,
            surface_id=sid,
            function_call_id=fc_id,
        )

    @abstractmethod
    def _extract_operations_for_action(
        self,
        action: str,
        message: dict[str, Any],
    ) -> list[InternalOperation]:
        """Subclasses override this to extract version-specific internal operations."""
        pass
