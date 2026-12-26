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

"""Core Pydantic v2 code generation engine for converting JSON Schemas to Python types."""

import inspect
import json
import math
from typing import Any
from utils import (
    ensure_v_prefix,
    to_pascal_case,
    to_snake_case,
    version_to_underscore,
)

# Property key through which a generator supplies a field's exact Python type.
PYTHON_TYPE_KEY = "x-python-type"

# Keywords that `map_json_type_to_python` turns into a type, or that only
# annotate one. Strict mode rejects any other keyword, which the type would
# not enforce.
_STRICT_TYPE_KEYWORDS = frozenset({
    "$ref",
    "additionalProperties",
    "allOf",
    "anyOf",
    "const",
    "default",
    "description",
    "enum",
    "items",
    "oneOf",
    "properties",
    "required",
    "type",
    "x-a2ui-template",
    "x-a2ui-url-context",
})

# Keywords that only annotate a schema, which may sit next to a keyword that
# determines the whole type (`$ref`, `const`, a union or a one-item `allOf`).
_ANNOTATION_KEYWORDS = frozenset(
    {"description", "default", "x-a2ui-template", "x-a2ui-url-context"}
)

# Keywords that only apply to a schema with an explicit `type`.
_TYPED_KEYWORDS = frozenset({"properties", "required", "items", "additionalProperties"})

# References to common types from other documents, which those documents do
# not import as named aliases, mapped to their plain Python type.
_CROSS_DOCUMENT_REF_TYPES: dict[str, str] = {"CallId": "str"}

# Validation keywords of a property that spec-faithful models enforce as
# Pydantic field constraints, which also emit the keyword.
_CONSTRAINT_KEYWORDS: dict[str, str] = {
    "minimum": "ge",
    "maximum": "le",
    "exclusiveMinimum": "gt",
    "exclusiveMaximum": "lt",
    "minItems": "min_length",
    "maxItems": "max_length",
    "minLength": "min_length",
    "maxLength": "max_length",
}

# Annotation keywords of a property that spec-faithful models only publish.
_PUBLISHED_KEYWORDS: tuple[str, ...] = (
    "format",
    "x-a2ui-template",
    "x-a2ui-url-context",
)


def json_type_name(value: Any) -> str:
    """Returns the JSON schema type name of a JSON value."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    raise ValueError(f"Not a JSON value: {value!r}")


def python_literal(value: Any) -> str:
    """Renders a JSON value as a Python literal, strings with double quotes.

    Booleans and null become `True`, `False` and `None`, and containers are
    rendered recursively, so the result is valid Python for any JSON value.

    Raises:
        ValueError: If `value` is not a JSON value.
    """
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if value is None or isinstance(value, (bool, int)):
        return repr(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Not a JSON value: {value!r}")
        return repr(value)
    if isinstance(value, list):
        return "[" + ", ".join(python_literal(item) for item in value) + "]"
    if isinstance(value, dict):
        items = (f"{python_literal(k)}: {python_literal(v)}" for k, v in value.items())
        return "{" + ", ".join(items) + "}"
    raise ValueError(f"Not a JSON value: {value!r}")


def _is_docstring_safe(text: str) -> bool:
    """Returns whether a docstring would carry `text` unchanged.

    Pydantic reads a model's description from its docstring through
    `inspect.cleandoc`, which strips surrounding whitespace and indentation.
    """
    return "\n" not in text and inspect.cleandoc(text) == text


def _docstring_literal(text: str) -> str:
    """Renders `text` as a triple-quoted docstring that evaluates to `text`."""
    escaped = text.replace("\\", "\\\\").replace('"""', '\\"\\"\\"')
    if escaped.endswith('"'):
        escaped = escaped[:-1] + '\\"'
    return f'"""{escaped}"""'


class PydanticCodegen:
    """Deterministic Pydantic v2 code generator from JSON Schema."""

    def __init__(self, version: str):
        self.version = ensure_v_prefix(version)
        self.dir_name = version_to_underscore(self.version)
        self.spec_dot = "v" + self.dir_name[1:].replace("_", ".")
        self.inline_objects: dict[str, dict[str, Any]] = {}
        self.allow_inline = True
        # When set, spec defaults are emitted as JSON schema defaults instead of
        # being appended to the field description.
        self.schema_defaults = False
        # Component models get their `component` discriminator elsewhere, so
        # the property is skipped unless a generator needs it as a field.
        self.skip_component_property = True
        # Whether a required `const` property defaults to its value. When
        # unset, the property must be present, as the schema requires.
        self.required_const_default = True
        # When set, shapes that would map to a looser type (for example `Any`)
        # or drop keywords raise `ValueError` instead.
        self.strict = False
        # In strict mode, the names that a local `#/$defs/` reference may
        # target; None accepts any name.
        self.known_local_refs: set[str] | None = None
        # Optional mapping from local `$defs` schema name to Python symbol name.
        self.local_def_symbols: dict[str, str] = {}
        # When set, the models keep what the specification says about a
        # property beyond its type, so their JSON schema matches it:
        # validation keywords such as `minimum` become field constraints,
        # `format` is published, extra `allOf` members are kept (`SpecAllOf`)
        # and descriptions keep their line breaks.
        self.spec_fidelity = False
        # When set, extra `allOf` members beyond the first are preserved via
        # `SpecAllOf` even when `spec_fidelity` is False.
        self.preserve_allof = False
        # The `a2ui.core.schema._json_schema` helpers the generated code uses.
        self.used_helpers: set[str] = set()
        # When set, the models keep what a catalog document without common
        # types (v0.8) says about its nested objects, so the catalog can
        # rebuild the document from them: descriptions keep their line breaks
        # and stay on the fields rather than becoming docstrings of the shared
        # nested object models, and two nested objects of different shapes
        # never share a model.
        self.document_fidelity = False
        # The name that prefixes a nested object model whose name another
        # shape already took, under `document_fidelity`. Generators set it to
        # the component or model whose properties they compile.
        self.name_context = ""

    def _register_inline_object(self, class_name: str, prop: dict[str, Any]) -> str:
        """Registers a nested object model and returns its class name.

        Under `document_fidelity`, a name that a nested object of another
        shape already took is prefixed with `name_context`, so each model
        keeps its own properties. Shapes are compared without the object's
        own description, which the fields carry.
        """
        if not self.document_fidelity:
            self.inline_objects[class_name] = prop
            return class_name
        shape = {k: v for k, v in prop.items() if k != "description"}
        candidate = class_name
        while candidate in self.inline_objects:
            existing = self.inline_objects[candidate]
            if {k: v for k, v in existing.items() if k != "description"} == shape:
                return candidate
            prefix = to_pascal_case(self.name_context) if self.name_context else ""
            if not prefix or candidate.startswith(prefix):
                raise ValueError(
                    f"Cannot name the nested object {class_name} of"
                    f" {self.name_context or 'a model'} uniquely: {prop}"
                )
            candidate = f"{prefix}{candidate}"
        self.inline_objects[candidate] = shape
        return candidate

    def _unsupported(self, prop_name: str, prop: dict[str, Any]) -> ValueError:
        return ValueError(f"Unsupported schema for {prop_name or 'a type'}: {prop}")

    def _check_strict_shape(self, prop_name: str, prop: dict[str, Any]) -> None:
        """Raises if `prop` has keywords that its mapped type would drop."""
        keys = set(prop)
        if (
            keys - _STRICT_TYPE_KEYWORDS
            or (not self.spec_fidelity and "x-a2ui-url-context" in prop)
            or ("oneOf" in prop and "anyOf" in prop)
            or len(prop.get("allOf", [])) > 1
            or isinstance(prop.get("type"), list)
            # `properties`, `required`, `items` and `additionalProperties`
            # constrain nothing without the `type` that maps them.
            or ("type" not in prop and keys & _TYPED_KEYWORDS)
        ):
            raise self._unsupported(prop_name, prop)
        if "$ref" in prop and keys - {"$ref"} - _ANNOTATION_KEYWORDS:
            raise self._unsupported(prop_name, prop)
        if "const" in prop:
            siblings = keys - {"const"} - _ANNOTATION_KEYWORDS
            const_type = json_type_name(prop["const"])
            type_matches = prop.get("type") == const_type or (
                prop.get("type") == "number" and const_type == "integer"
            )
            if siblings - {"type"} or ("type" in siblings and not type_matches):
                raise self._unsupported(prop_name, prop)
        for union_key in ("oneOf", "anyOf"):
            if union_key in prop and keys - {union_key} - _ANNOTATION_KEYWORDS:
                raise self._unsupported(prop_name, prop)
        if "allOf" in prop and keys - {"allOf"} - _ANNOTATION_KEYWORDS:
            raise self._unsupported(prop_name, prop)

    def with_published_keywords(self, mapped: str, node: Any) -> str:
        """Wraps a mapped type in `Annotated[..., SchemaKeywords(...)]` when
        spec fidelity is enabled and `node` carries published keywords.

        The keywords are published on the schema of the wrapped type. For the
        single member of a one-item `allOf`, that is the property itself: the
        generated model writes `{"x-a2ui-url-context": ...}` on the property
        rather than inside `allOf[0]`. The same context applies either way.
        """
        published = (
            {k: node[k] for k in _PUBLISHED_KEYWORDS if k in node}
            if self.spec_fidelity and isinstance(node, dict)
            else {}
        )
        if not published:
            return mapped
        self.used_helpers.add("SchemaKeywords")
        return f"Annotated[{mapped}, SchemaKeywords({python_literal(published)})]"

    def map_json_type_to_python(self, prop_name: str, prop: dict[str, Any]) -> str:
        """Maps JSON Schema property type to Python typing string.

        Raises:
            ValueError: In strict mode, if the schema would map to a looser type.
        """
        if self.strict:
            self._check_strict_shape(prop_name, prop)

        if "const" in prop:
            return f"Literal[{python_literal(prop['const'])}]"

        if "$ref" in prop:
            ref = prop["$ref"]
            if isinstance(ref, str):
                if self.strict:
                    # Strict mode only resolves references within the document.
                    local_name = ref[len("#/$defs/") :]
                    if not ref.startswith("#/$defs/") or (
                        self.known_local_refs is not None
                        and local_name not in self.known_local_refs
                    ):
                        raise self._unsupported(prop_name, prop)
                    return local_name
                if (
                    ref.startswith("#/$defs/")
                    and self.known_local_refs is not None
                    and ref[len("#/$defs/") :] in self.known_local_refs
                ):
                    return ref[len("#/$defs/") :]
                if ref.endswith("/ComponentsList"):
                    return "list[dict[str, Any]]"
                if ref.endswith("/Component") or ref.endswith("/anyComponent"):
                    return "dict[str, Any]"
                ref_name = ref.split("/")[-1]
                if (
                    not self.spec_fidelity
                    and not ref.startswith("#/")
                    and ref_name in _CROSS_DOCUMENT_REF_TYPES
                ):
                    return _CROSS_DOCUMENT_REF_TYPES[ref_name]
                if ref.endswith("/Child"):
                    return "Child"
                if ref.endswith("catalog_definition.json") or ref.endswith(
                    "catalog_description_schema.json"
                ):
                    return "CatalogDefinition"
                if "common_types.json" in ref or ref.startswith("#/$defs/"):
                    return self.local_def_symbols.get(ref_name, ref_name)
                elif ref.startswith("#/components/"):
                    return f"{ref_name}Component"
                elif ref.startswith("#/"):
                    return ref_name
            if self.strict:
                raise self._unsupported(prop_name, prop)
            return "Any"

        if "oneOf" in prop or "anyOf" in prop:
            union_items = prop.get("oneOf") or prop.get("anyOf")
            if self.strict and not union_items:
                raise self._unsupported(prop_name, prop)
            if union_items is not None:
                mapped_items = []
                for item in union_items:
                    mapped = self.with_published_keywords(
                        self.map_json_type_to_python(prop_name, item), item
                    )
                    if mapped not in mapped_items:
                        mapped_items.append(mapped)
                if len(mapped_items) == 1:
                    return mapped_items[0]
                return f"{' | '.join(mapped_items)}"

        if "allOf" in prop:
            allOf_items = prop["allOf"]
            if self.strict and not allOf_items:
                raise self._unsupported(prop_name, prop)
            if allOf_items:
                first = self.with_published_keywords(
                    self.map_json_type_to_python(prop_name, allOf_items[0]),
                    allOf_items[0],
                )
                if (self.spec_fidelity or self.preserve_allof) and len(allOf_items) > 1:
                    extra = allOf_items[1:]
                    if "$ref" in json.dumps(extra):
                        # A `$ref` in the extra members would not resolve
                        # next to a catalog.
                        raise self._unsupported(prop_name, prop)
                    self.used_helpers.add("SpecAllOf")
                    members = ", ".join(python_literal(item) for item in extra)
                    return f"Annotated[{first}, SpecAllOf({members})]"
                return first

        if "enum" in prop:
            enum_vals = [python_literal(v) for v in prop["enum"]]
            return f"Literal[{', '.join(enum_vals)}]"

        t = prop.get("type")
        if t == "string":
            return "str"
        elif t == "number":
            return "float"
        elif t == "integer":
            return "int"
        elif t == "boolean":
            return "bool"
        elif t == "array":
            items = prop.get("items", {})
            if isinstance(items, list):
                item_types = [
                    self.with_published_keywords(
                        self.map_json_type_to_python(prop_name, it), it
                    )
                    for it in items
                ]
                return f"tuple[{', '.join(item_types)}]"
            item_type = self.with_published_keywords(
                self.map_json_type_to_python(prop_name, items), items
            )
            return f"list[{item_type}]"
        elif t == "object":
            add_props = prop.get("additionalProperties")
            if prop_name == "properties":
                return "dict[str, Any]"
            if self.allow_inline and "properties" in prop:
                if len(prop["properties"]) == 1:
                    single_prop = list(prop["properties"].keys())[0]
                    if prop_name in ("metadata", "@metadata") and self.name_context:
                        class_name = (
                            f"{to_pascal_case(self.name_context)}"
                            f"{to_pascal_case(prop_name.lstrip('@'))}"
                        )
                    else:
                        class_name = to_pascal_case(single_prop)
                elif prop_name.endswith("ies"):
                    base_name = prop_name[:-3] + "y"
                    class_name = f"{to_pascal_case(base_name)}Item"
                elif prop_name.endswith("s") and not prop_name.endswith("ss"):
                    base_name = prop_name[:-1]
                    class_name = f"{to_pascal_case(base_name)}Item"
                elif prop_name:
                    class_name = f"{to_pascal_case(prop_name)}Item"
                else:
                    first_prop = list(prop["properties"].keys())[0]
                    class_name = f"{to_pascal_case(first_prop)}Item"
                return self._register_inline_object(class_name, prop)
            if self.strict and (
                "properties" in prop or "required" in prop or add_props is False
            ):
                # A nested object needs its own model to enforce its keys.
                raise self._unsupported(prop_name, prop)
            if isinstance(add_props, dict):
                val_type = self.with_published_keywords(
                    self.map_json_type_to_python(prop_name, add_props), add_props
                )
                return f"dict[str, {val_type}]"
            return "dict[str, Any]"

        if self.strict and t is not None:
            raise self._unsupported(prop_name, prop)
        return "Any"

    def compile_properties(
        self, props: dict[str, Any], required: list[str]
    ) -> list[str]:
        """Compiles JSON Schema properties into Pydantic v2 field declarations.

        A property may carry `PYTHON_TYPE_KEY` with the exact Python type
        expression to use, for shapes that the JSON type mapping cannot express.
        """
        lines = []
        for prop_name, prop_desc in props.items():
            if prop_name == "component" and self.skip_component_property:
                continue
            py_type = prop_desc.get(PYTHON_TYPE_KEY) or self.map_json_type_to_python(
                prop_name, prop_desc
            )
            if self.spec_fidelity:
                constraints = [
                    f"{kwarg}={python_literal(prop_desc[keyword])}"
                    for keyword, kwarg in _CONSTRAINT_KEYWORDS.items()
                    if keyword in prop_desc
                ]
                if constraints:
                    # A type-level constraint also applies to an optional field.
                    py_type = f"Annotated[{py_type}, Field({', '.join(constraints)})]"
            raw_desc = prop_desc.get("description", "")
            if not (self.spec_fidelity or self.document_fidelity):
                raw_desc = raw_desc.replace("\n", " ")

            field_opts = []
            has_default = False
            const_default: str | None = None
            schema_extra: dict[str, Any] = {}
            if "default" in prop_desc and "const" not in prop_desc:
                # JSON Schema defaults describe consumers' assumptions; they should
                # not become values that a Pydantic model producer writes.
                if self.schema_defaults:
                    # Emitted into the JSON schema only; the Python default stays
                    # None so an absent value is still distinguishable.
                    schema_extra["default"] = prop_desc["default"]
                elif "default" not in raw_desc.lower():
                    documented_default = json.dumps(
                        prop_desc["default"], ensure_ascii=False
                    )
                    default_note = f"Defaults to {documented_default} when absent."
                    raw_desc = f"{raw_desc} {default_note}".strip()
            elif "const" in prop_desc:
                has_default = True
                const_default = f"default={python_literal(prop_desc['const'])}"

            if self.spec_fidelity:
                schema_extra.update(
                    {k: prop_desc[k] for k in _PUBLISHED_KEYWORDS if k in prop_desc}
                )

            if raw_desc:
                field_opts.append(f"description={python_literal(raw_desc)}")
            if schema_extra:
                items = ", ".join(
                    f"'{k}': {python_literal(v)}" for k, v in schema_extra.items()
                )
                field_opts.append(f"json_schema_extra={{{items}}}")

            if "pattern" in prop_desc:
                pat = prop_desc["pattern"]
                if '"' not in pat and "\n" not in pat and not pat.endswith("\\"):
                    field_opts.append(f'pattern=r"{pat}"')
                else:
                    field_opts.append(f"pattern={python_literal(pat)}")

            if const_default:
                field_opts.append(const_default)

            snake_name = to_snake_case(prop_name)
            if snake_name != prop_name:
                field_opts.insert(0, f"alias={python_literal(prop_name)}")

            field_str = f", {', '.join(field_opts)}" if field_opts else ""

            if prop_name in required:
                clean_opts = [o for o in field_opts if not o.startswith("default=")]
                field_str = f", {', '.join(clean_opts)}" if clean_opts else ""
                if "const" in prop_desc and self.required_const_default:
                    const_str = python_literal(prop_desc["const"])
                    lines.append(
                        f"    {snake_name}: {py_type} = Field({const_str}{field_str})"
                    )
                else:
                    lines.append(f"    {snake_name}: {py_type} = Field(...{field_str})")
            else:
                if has_default:
                    clean_field_str = field_str.lstrip(", ")
                    lines.append(
                        f"    {snake_name}: {py_type} | None = Field({clean_field_str})"
                    )
                else:
                    lines.append(
                        f"    {snake_name}: {py_type} | None ="
                        f" Field(default=None{field_str})"
                    )

        return lines

    def compile_object_def(
        self,
        class_name: str,
        spec: dict[str, Any],
        base_class: str | None = None,
        json_schema_extra: str | None = None,
    ) -> str:
        """Compiles an object schema definition into a Pydantic BaseModel class.

        The spec description becomes the docstring, which Pydantic publishes
        as the model's description.

        Args:
            class_name: The name of the generated class.
            spec: The object schema.
            base_class: The base class; by default it follows the schema's
                `additionalProperties`.
            json_schema_extra: A Python expression for the model config's
                `json_schema_extra`, for object keywords the fields cannot
                express.

        Raises:
            ValueError: In strict mode, if a docstring cannot carry the
                description unchanged (for example, a multi-line description).
        """
        add_props = spec.get("additionalProperties")
        base = base_class or ("BaseModel" if add_props else "StrictBaseModel")
        doc = spec.get("description", "")
        if doc and not _is_docstring_safe(doc):
            if self.strict:
                raise ValueError(
                    f"Description of {class_name} would not round-trip as a"
                    f" docstring: {doc!r}"
                )
            doc = doc.replace("\n", " ")

        lines = [f"class {class_name}({base}):"]
        if doc:
            lines.append(f"    {_docstring_literal(doc)}")
        config = ['extra="allow"'] if add_props is True else []
        config.append("populate_by_name=True")
        if json_schema_extra:
            config.append(f"json_schema_extra={json_schema_extra}")
        lines.append(f"    model_config = ConfigDict({', '.join(config)})")

        props = spec.get("properties", {})
        required = spec.get("required", [])

        prop_lines = self.compile_properties(props, required)
        if not prop_lines:
            lines.append("    pass")
        else:
            lines.extend(prop_lines)
        return "\n".join(lines) + "\n"

    def compile_union_def(self, class_name: str, spec: dict[str, Any]) -> str:
        """Compiles a union schema into a type alias.

        Raises:
            ValueError: In strict mode, if the alias would accept more than the
                spec: an empty union, an `allOf` (an intersection), both
                `oneOf` and `anyOf`, or keywords next to the union.
        """
        if self.strict:
            union_keys = [key for key in ("oneOf", "anyOf") if key in spec]
            if (
                len(union_keys) != 1
                or not spec[union_keys[0]]
                or set(spec) - {union_keys[0], "description"}
            ):
                raise ValueError(f"Unsupported union def {class_name}: {spec}")
            mapped_items = []
            for item in spec[union_keys[0]]:
                mapped = self.with_published_keywords(
                    self.map_json_type_to_python("", item), item
                )
                if mapped not in mapped_items:
                    mapped_items.append(mapped)
            return f"{class_name} = {' | '.join(mapped_items)}\n"

        union_items = spec.get("oneOf") or spec.get("anyOf") or spec.get("allOf")
        if not union_items:
            return f"{class_name} = Any\n"

        mapped_items = []
        for item in union_items:
            ref_item = item
            if isinstance(item, dict) and "allOf" in item:
                ref_item = item["allOf"][0]
            mapped = self.map_json_type_to_python("", ref_item)
            keyword_node = (
                {**ref_item, **item}
                if ref_item is not item and isinstance(ref_item, dict)
                else ref_item
            )
            mapped = self.with_published_keywords(mapped, keyword_node)
            if mapped not in mapped_items:
                mapped_items.append(mapped)

        return f"{class_name} = {' | '.join(mapped_items)}\n"
