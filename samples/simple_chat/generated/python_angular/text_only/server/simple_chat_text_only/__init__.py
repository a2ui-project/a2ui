"""Text-only chat server: streams Gemini answers over Server-Sent Events."""

from .chat import AnswerEvent, Assistant, ChatMessage
from .gemini import GeminiAssistant, contents_of
from .prompt import load_system_prompt
from .server import create_app, parse_history

__all__ = [
    "AnswerEvent",
    "Assistant",
    "ChatMessage",
    "GeminiAssistant",
    "contents_of",
    "create_app",
    "load_system_prompt",
    "parse_history",
]
