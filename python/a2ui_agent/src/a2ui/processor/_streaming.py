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

"""Internal streaming adapters wiring stateless transformer pipelines into response streams."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import json
import re
from typing import Any, Generic, Literal, TypeVar, cast

from a2ui.catalog_transformers import TransformerPipeline
from a2ui.core import A2uiError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats.direct_json import (
    DirectJsonParser,
    DirectJsonResponseStream,
)
from a2ui.inference_formats.express import ExpressParser, ExpressResponseStream
from a2ui.parser import (
    A2uiPart,
    AsyncResponseStream,
    ErrorPart,
    Parser,
    ResponseStream,
    StreamPart,
    to_message_dicts,
)
from a2ui.utils import RendererState
from a2ui.utils.renderer_state import _create_stateless_state

PartT = TypeVar("PartT", bound=StreamPart, covariant=True)

_COMPONENT_BODY_KEYS = ("createSurface", "updateComponents", "surfaceUpdate")
# Closing tags of the block formats (`</a2ui>`, `</a2ui-json>`, ...).
_CLOSE_TAG_RE = re.compile(r"</a2ui[\w-]*\s*>", re.IGNORECASE)
_CLOSE_TAG_TAIL_LEN = 32
_CacheDict = dict[tuple[str | None, str], str]


def _canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True)


def _build_inference_state(
    inference_catalogs: Sequence[CatalogApi],
    transport_state: RendererState,
) -> RendererState:
    """Builds a stateless inference state inheriting known surface catalog bindings.

    It checks components against the inference catalogs but not trees: a
    transformer may still reshape the tree, so only the transport state checks
    topology, after lowering.
    """
    inf_catalog_ids = {c.catalog_id for c in inference_catalogs}
    surface_cids = {
        sid: cid
        for sid, cid in transport_state.surface_catalogs.items()
        if cid is None or cid in inf_catalog_ids
    }
    return _create_stateless_state(
        inference_catalogs, surface_catalog_ids=surface_cids, checks_topology=False
    )


def _open_inference_stream(
    parser: Parser,
    *,
    wrapped: bool,
    transport_state: RendererState,
    inference_catalogs: Sequence[CatalogApi],
    pipeline: TransformerPipeline,
    after_rejected_block: Literal["end", "continue"],
) -> ResponseStream[StreamPart]:
    """Opens the format's inner stream on an assumed-surface inference state."""
    inference_state = _build_inference_state(inference_catalogs, transport_state)
    if isinstance(parser, ExpressParser):
        return ExpressResponseStream(
            parser,
            wrapped=wrapped,
            state=inference_state,
            progressive_keys=parser.progressive_keys,
            after_rejected_block=after_rejected_block,
            non_progressive_components=pipeline.streaming_held_components,
            initial_surfaces=lambda: transport_state.surface_ids,
        )
    if isinstance(parser, DirectJsonParser):
        return DirectJsonResponseStream(
            parser,
            wrapped=wrapped,
            state=inference_state,
            after_rejected_block=after_rejected_block,
            force_buffer_components=pipeline.has_message_transforms,
        )
    return parser.open_stream(
        wrapped=wrapped,
        state=inference_state,
        after_rejected_block=after_rejected_block,
    )


class SyncToAsyncResponseStream(AsyncResponseStream[PartT], Generic[PartT]):
    """Adapts a synchronous ``ResponseStream`` into an ``AsyncResponseStream``."""

    def __init__(self, inner: ResponseStream[PartT]) -> None:
        self._inner = inner

    @property
    def state(self) -> RendererState:
        return self._inner.state

    @property
    def is_in_block(self) -> bool:
        return self._inner.is_in_block

    async def afeed(self, chunk: str) -> list[PartT]:
        return self._inner.feed(chunk)

    async def aclose(self) -> list[PartT]:
        return self._inner.close()


class _StreamLoweringState:
    """Shared per-stream state for sync and async transforming streams."""

    def __init__(
        self,
        *,
        inner: ResponseStream[StreamPart],
        transport_state: RendererState,
        inference_catalogs: Sequence[CatalogApi],
        pipeline: TransformerPipeline,
        after_rejected_block: Literal["end", "continue"],
    ) -> None:
        self.inner = inner
        self.transport_state = transport_state
        self.inference_catalogs = tuple(inference_catalogs)
        self.pipeline = pipeline
        self.continues = after_rejected_block == "continue"
        self.closed = False
        self.block_rejected = False
        self.block_touched: dict[str, None] = {}
        self.component_cache: _CacheDict = {}
        self._close_tag_tail = ""

    def split_at_block_ends(self, chunk: str) -> list[str]:
        """Splits ``chunk`` right after each closing block tag.

        Feeding the inner stream piece by piece lets each closed block be
        lowered and committed (or rolled back) on ``transport_state``, and the
        inner stream re-synced, before it parses the next block of the same
        chunk. Splitting a chunk anywhere is safe for a streaming parser.
        """
        text = self._close_tag_tail + chunk
        offset = len(self._close_tag_tail)
        cuts = [
            m.end() - offset
            for m in _CLOSE_TAG_RE.finditer(text)
            if 0 < m.end() - offset < len(chunk)
        ]
        self._close_tag_tail = text[-_CLOSE_TAG_TAIL_LEN:]
        pieces: list[str] = []
        start = 0
        for cut in cuts:
            pieces.append(chunk[start:cut])
            start = cut
        pieces.append(chunk[start:])
        return pieces

    def reset_block(self) -> None:
        self.block_rejected = False
        self.block_touched = {}
        self.component_cache = {}
        if not self.inner.is_in_block:
            fresh = _build_inference_state(
                self.inference_catalogs, self.transport_state
            )
            sync_fn = getattr(self.inner, "_sync_inference_state", None)
            if callable(sync_fn):
                sync_fn(fresh)
            elif hasattr(self.inner, "_state"):
                setattr(self.inner, "_state", fresh)

    def reject_inner_block(self) -> None:
        reject_fn = getattr(self.inner, "_reject_open_block", None)
        if callable(reject_fn):
            reject_fn()

    def close_indices(self) -> list[int]:
        raw = getattr(self.inner, "_block_close_indices", None)
        return list(raw) if isinstance(raw, list) else []

    def superseded_by_part(self) -> dict[int, list[tuple[str, str]]]:
        raw = getattr(self.inner, "_superseded_by_part", None)
        return dict(raw) if isinstance(raw, dict) else {}

    def filter_uncached_messages(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        superseded: Sequence[tuple[str, str]] = (),
    ) -> tuple[list[AgentToRendererMessage], _CacheDict]:
        """Filters unchanged components while respecting surface lifecycle and intra-batch reverts."""
        working_cache: _CacheDict = dict(self.component_cache)
        for sup_sid, sup_cid in superseded:
            working_cache.pop((sup_sid, sup_cid), None)

        filtered: list[AgentToRendererMessage] = []
        for msg in messages:
            msg_dict = to_message_dicts(msg)[0]
            delete_body = msg_dict.get("deleteSurface")
            if isinstance(delete_body, dict):
                del_sid = delete_body.get("surfaceId")
                if isinstance(del_sid, str):
                    for key in [k for k in working_cache if k[0] == del_sid]:
                        del working_cache[key]
                filtered.append(msg)
                continue

            body_key = next(
                (
                    k
                    for k in _COMPONENT_BODY_KEYS
                    if k in msg_dict and isinstance(msg_dict[k], dict)
                ),
                None,
            )
            if body_key is None:
                filtered.append(msg)
                continue
            body = msg_dict[body_key]
            sid = body.get("surfaceId")
            surface_key = sid if isinstance(sid, str) else None
            if body_key == "createSurface" and surface_key is not None:
                for key in [k for k in working_cache if k[0] == surface_key]:
                    del working_cache[key]

            raw_comps = body.get("components")
            if not isinstance(raw_comps, list) or not raw_comps:
                filtered.append(msg)
                continue

            uncached: list[Any] = []
            for comp in raw_comps:
                comp_id = comp.get("id") if isinstance(comp, Mapping) else None
                if isinstance(comp_id, str):
                    cache_key = (surface_key, comp_id)
                    sig = _canonical_json(comp)
                    if working_cache.get(cache_key) == sig:
                        continue
                    working_cache[cache_key] = sig
                uncached.append(comp)
            if not uncached:
                if body_key == "createSurface":
                    new_body = {k: v for k, v in body.items() if k != "components"}
                    filtered.append(
                        type(msg).model_validate({**msg_dict, body_key: new_body})
                    )
                continue
            if len(uncached) == len(raw_comps):
                filtered.append(msg)
            else:
                new_body = {**body, "components": uncached}
                filtered.append(
                    type(msg).model_validate({**msg_dict, body_key: new_body})
                )
        return filtered, working_cache

    def commit_lowered(
        self,
        lowered: list[AgentToRendererMessage],
        next_cache: _CacheDict,
        *,
        superseded: Sequence[tuple[str, str]] = (),
        finish_block: bool = False,
    ) -> list[AgentToRendererMessage]:
        """Atomically applies lowered messages (and block-close topology checks) to ``transport_state``."""
        with self.transport_state.transaction():
            for sup_sid, sup_cid in superseded:
                self.transport_state.drop_provisional_component(sup_sid, sup_cid)
            touched = self.transport_state.apply(lowered) if lowered else []
            all_touched = dict(self.block_touched)
            all_touched.update(dict.fromkeys(touched))
            if finish_block and all_touched:
                self.transport_state.check_topology(all_touched)
        if finish_block:
            self.reset_block()
        else:
            self.block_touched = all_touched
            self.component_cache = next_cache
        return lowered

    def finish_block_boundary(self, out: list[StreamPart]) -> None:
        """Runs topology verification on ``transport_state`` at a block close."""
        if self.block_rejected:
            self.reset_block()
            return
        try:
            if self.block_touched:
                self.transport_state.check_topology(self.block_touched)
        except A2uiError as exc:
            if not self.continues:
                self.fail(exc, out)
                raise
            out.append(ErrorPart(error=exc))
            self.transport_state.mark_checked(self.block_touched)
        self.reset_block()

    def handle_block_error(
        self,
        exc: A2uiError,
        out: list[StreamPart],
        *,
        in_trailing_block: bool,
        block_closed: bool,
    ) -> None:
        if not self.continues:
            self.fail(exc, out)
            raise exc
        out.append(ErrorPart(error=exc))
        self.transport_state.mark_checked(self.block_touched)
        if block_closed:
            self.reset_block()
            return
        self.block_rejected = True
        if in_trailing_block:
            self.reject_inner_block()

    def handle_error_part(self, part: ErrorPart, out: list[StreamPart]) -> None:
        if not self.block_rejected:
            out.append(part)
            self.transport_state.mark_checked(self.block_touched)
            self.block_rejected = True

    def fail(self, error: BaseException, emitted: list[StreamPart]) -> None:
        self.closed = True
        self.transport_state.mark_checked(self.block_touched)
        self.reset_block()
        if isinstance(error, A2uiError):
            setattr(
                error,
                "partial_results",
                [p for p in emitted if not isinstance(p, ErrorPart)],
            )


def _count_close_indices(close_indices: Sequence[int]) -> dict[int, int]:
    counts: dict[int, int] = {}
    for idx in close_indices:
        counts[idx] = counts.get(idx, 0) + 1
    return counts


def _has_later_close(close_counts: Mapping[int, int], pos: int) -> bool:
    return any(ci > pos and cnt > 0 for ci, cnt in close_counts.items())


class TransformingResponseStream(ResponseStream[PartT], Generic[PartT]):
    """Synchronous response stream bridging catalog-only inference validation onto transport state."""

    def __init__(
        self,
        parser: Parser,
        *,
        wrapped: bool,
        transport_state: RendererState,
        inference_catalogs: Sequence[CatalogApi],
        pipeline: TransformerPipeline,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> None:
        inner = _open_inference_stream(
            parser,
            wrapped=wrapped,
            transport_state=transport_state,
            inference_catalogs=inference_catalogs,
            pipeline=pipeline,
            after_rejected_block=after_rejected_block,
        )
        self._core = _StreamLoweringState(
            inner=inner,
            transport_state=transport_state,
            inference_catalogs=inference_catalogs,
            pipeline=pipeline,
            after_rejected_block=after_rejected_block,
        )

    @property
    def state(self) -> RendererState:
        return self._core.transport_state

    @property
    def is_in_block(self) -> bool:
        return not self._core.closed and self._core.inner.is_in_block

    def _process_raw_parts(
        self,
        raw_parts: Sequence[StreamPart],
        close_indices: Sequence[int],
        superseded_map: Mapping[int, Sequence[tuple[str, str]]],
        out: list[StreamPart],
    ) -> None:
        close_counts = _count_close_indices(close_indices)

        for pos, part in enumerate(raw_parts):
            for _ in range(close_counts.pop(pos, 0)):
                self._core.finish_block_boundary(out)

            if isinstance(part, ErrorPart):
                self._core.handle_error_part(part, out)
                continue

            if isinstance(part, A2uiPart):
                if self._core.block_rejected:
                    continue
                closes_immediately = close_counts.get(pos + 1, 0) > 0
                if closes_immediately:
                    close_counts[pos + 1] -= 1
                in_trailing_block = (not closes_immediately) and not _has_later_close(
                    close_counts, pos
                )
                superseded = superseded_map.get(pos, ())
                filtered, next_cache = self._core.filter_uncached_messages(
                    part.a2ui, superseded=superseded
                )
                if not filtered and not superseded and not closes_immediately:
                    continue
                try:
                    committed = self._core.commit_lowered(
                        filtered,
                        next_cache,
                        superseded=superseded,
                        finish_block=closes_immediately,
                    )
                except A2uiError as exc:
                    self._core.handle_block_error(
                        exc,
                        out,
                        in_trailing_block=in_trailing_block,
                        block_closed=closes_immediately,
                    )
                    continue
                if committed:
                    out.append(A2uiPart(a2ui=committed))
                continue

            out.append(part)

        for _ in range(close_counts.pop(len(raw_parts), 0)):
            self._core.finish_block_boundary(out)

    def feed(self, chunk: str) -> list[PartT]:
        if self._core.closed:
            raise ValueError("The response stream is closed.")
        out: list[StreamPart] = []
        for piece in self._core.split_at_block_ends(chunk):
            self._feed_piece(piece, out)
        return cast("list[PartT]", out)

    def _feed_piece(self, piece: str, out: list[StreamPart]) -> None:
        try:
            raw_parts = self._core.inner.feed(piece)
        except BaseException as exc:
            try:
                partial = getattr(exc, "partial_results", None)
                if isinstance(partial, list) and partial:
                    try:
                        self._process_raw_parts(
                            partial,
                            self._core.close_indices(),
                            self._core.superseded_by_part(),
                            out,
                        )
                    except Exception:
                        pass
            finally:
                # Runs even if cancelled while recovering the partial results.
                self._core.fail(exc, out)
            raise
        try:
            self._process_raw_parts(
                raw_parts,
                self._core.close_indices(),
                self._core.superseded_by_part(),
                out,
            )
        except BaseException as exc:
            if not self._core.closed:
                self._core.fail(exc, out)
            raise

    def close(self) -> list[PartT]:
        if self._core.closed:
            return []
        out: list[StreamPart] = []
        try:
            raw_parts = self._core.inner.close()
        except BaseException as exc:
            try:
                partial = getattr(exc, "partial_results", None)
                if isinstance(partial, list) and partial:
                    try:
                        self._process_raw_parts(
                            partial,
                            self._core.close_indices(),
                            self._core.superseded_by_part(),
                            out,
                        )
                    except Exception:
                        pass
            finally:
                # Runs even if cancelled while recovering the partial results.
                self._core.fail(exc, out)
            raise
        try:
            self._process_raw_parts(
                raw_parts,
                self._core.close_indices(),
                self._core.superseded_by_part(),
                out,
            )
            if not self._core.block_rejected and self._core.block_touched:
                self._core.finish_block_boundary(out)
        except BaseException as exc:
            if not self._core.closed:
                self._core.fail(exc, out)
            raise
        finally:
            self._core.closed = True
            if self._core.block_touched:
                self._core.transport_state.mark_checked(self._core.block_touched)
                self._core.reset_block()
        return cast("list[PartT]", out)


class AsyncTransformingResponseStream(AsyncResponseStream[PartT], Generic[PartT]):
    """Asynchronous response stream supporting async message transformers (such as async macros)."""

    def __init__(
        self,
        parser: Parser,
        *,
        wrapped: bool,
        transport_state: RendererState,
        inference_catalogs: Sequence[CatalogApi],
        pipeline: TransformerPipeline,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> None:
        inner = _open_inference_stream(
            parser,
            wrapped=wrapped,
            transport_state=transport_state,
            inference_catalogs=inference_catalogs,
            pipeline=pipeline,
            after_rejected_block=after_rejected_block,
        )
        self._core = _StreamLoweringState(
            inner=inner,
            transport_state=transport_state,
            inference_catalogs=inference_catalogs,
            pipeline=pipeline,
            after_rejected_block=after_rejected_block,
        )

    @property
    def state(self) -> RendererState:
        return self._core.transport_state

    @property
    def is_in_block(self) -> bool:
        return not self._core.closed and self._core.inner.is_in_block

    async def _aprocess_raw_parts(
        self,
        raw_parts: Sequence[StreamPart],
        close_indices: Sequence[int],
        superseded_map: Mapping[int, Sequence[tuple[str, str]]],
        out: list[StreamPart],
    ) -> None:
        close_counts = _count_close_indices(close_indices)

        for pos, part in enumerate(raw_parts):
            for _ in range(close_counts.pop(pos, 0)):
                self._core.finish_block_boundary(out)

            if isinstance(part, ErrorPart):
                self._core.handle_error_part(part, out)
                continue

            if isinstance(part, A2uiPart):
                if self._core.block_rejected:
                    continue
                closes_immediately = close_counts.get(pos + 1, 0) > 0
                if closes_immediately:
                    close_counts[pos + 1] -= 1
                in_trailing_block = (not closes_immediately) and not _has_later_close(
                    close_counts, pos
                )
                superseded = superseded_map.get(pos, ())
                filtered, next_cache = self._core.filter_uncached_messages(
                    part.a2ui, superseded=superseded
                )
                if not filtered and not superseded and not closes_immediately:
                    continue
                try:
                    lowered = (
                        await self._core.pipeline.transform_to_transport(filtered)
                        if filtered
                        else []
                    )
                    committed = self._core.commit_lowered(
                        lowered,
                        next_cache,
                        superseded=superseded,
                        finish_block=closes_immediately,
                    )
                except A2uiError as exc:
                    self._core.handle_block_error(
                        exc,
                        out,
                        in_trailing_block=in_trailing_block,
                        block_closed=closes_immediately,
                    )
                    continue
                if committed:
                    out.append(A2uiPart(a2ui=committed))
                continue

            out.append(part)

        for _ in range(close_counts.pop(len(raw_parts), 0)):
            self._core.finish_block_boundary(out)

    async def afeed(self, chunk: str) -> list[PartT]:
        if self._core.closed:
            raise ValueError("The response stream is closed.")
        out: list[StreamPart] = []
        for piece in self._core.split_at_block_ends(chunk):
            await self._afeed_piece(piece, out)
        return cast("list[PartT]", out)

    async def _afeed_piece(self, piece: str, out: list[StreamPart]) -> None:
        try:
            raw_parts = self._core.inner.feed(piece)
        except BaseException as exc:
            try:
                partial = getattr(exc, "partial_results", None)
                if isinstance(partial, list) and partial:
                    try:
                        await self._aprocess_raw_parts(
                            partial,
                            self._core.close_indices(),
                            self._core.superseded_by_part(),
                            out,
                        )
                    except Exception:
                        pass
            finally:
                # Runs even if cancelled while recovering the partial results.
                self._core.fail(exc, out)
            raise
        try:
            await self._aprocess_raw_parts(
                raw_parts,
                self._core.close_indices(),
                self._core.superseded_by_part(),
                out,
            )
        except BaseException as exc:
            if not self._core.closed:
                self._core.fail(exc, out)
            raise

    async def aclose(self) -> list[PartT]:
        if self._core.closed:
            return []
        out: list[StreamPart] = []
        try:
            raw_parts = self._core.inner.close()
        except BaseException as exc:
            try:
                partial = getattr(exc, "partial_results", None)
                if isinstance(partial, list) and partial:
                    try:
                        await self._aprocess_raw_parts(
                            partial,
                            self._core.close_indices(),
                            self._core.superseded_by_part(),
                            out,
                        )
                    except Exception:
                        pass
            finally:
                # Runs even if cancelled while recovering the partial results.
                self._core.fail(exc, out)
            raise
        try:
            await self._aprocess_raw_parts(
                raw_parts,
                self._core.close_indices(),
                self._core.superseded_by_part(),
                out,
            )
            if not self._core.block_rejected and self._core.block_touched:
                self._core.finish_block_boundary(out)
        except BaseException as exc:
            if not self._core.closed:
                self._core.fail(exc, out)
            raise
        finally:
            self._core.closed = True
            if self._core.block_touched:
                self._core.transport_state.mark_checked(self._core.block_touched)
                self._core.reset_block()
        return cast("list[PartT]", out)
