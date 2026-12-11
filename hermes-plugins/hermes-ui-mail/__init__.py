"""hermes-ui-mail: the Hermes half of the Hermes UI Mails plugin.

Hermes UI (its ``mails`` plugin) calls ``plugin.hermes-ui-mail.<method>`` over the gateway WebSocket. Mailbox
I/O goes only through ``ctx.call_mcp`` to the MCP server Hermes UI names, which Hermes allows only when it is
in ``plugins.entries.hermes-ui-mail.mcp_allowlist`` (default: nothing). Summaries and drafts come from
``ctx.llm.complete_structured`` with a fixed schema and no tools; mail content is passed as untrusted data.
Installation: README.md.
"""

from __future__ import annotations

from typing import Any

from .service import METHODS, MailService


def _read_config() -> dict:
    from hermes_cli.config import load_config_readonly  # public plugin API (hermes_cli/data/plugin_api.json)
    return load_config_readonly() or {}


def _tool_names(server: str) -> list[str]:
    """Tool names Hermes registered for a server (toolset ``mcp-<server>``); empty when it is not connected yet."""
    from tools.registry import registry  # public plugin API
    return list(registry.get_tool_names_for_toolset(f"mcp-{server}"))


def _tool_schema(server: str, tool: str):
    """The input schema Hermes registered for ``tool`` of ``server`` (``parameters`` of the tool definition)."""
    from tools.registry import registry
    for name in registry.get_tool_names_for_toolset(f"mcp-{server}"):
        if name == tool or name.endswith("_" + tool):
            schema = registry.get_schema(name) or {}
            if isinstance(schema, dict) and isinstance(schema.get("function"), dict):
                schema = schema["function"]  # OpenAI tool format
            if not isinstance(schema, dict):
                return None
            params = schema.get("parameters") or schema.get("input_schema") or schema.get("inputSchema")
            return params if isinstance(params, dict) else None
    return None


def _handler(fn):
    def handle(params: Any, *, session_id: Any = None, **_kwargs: Any) -> dict:
        return fn(params if isinstance(params, dict) else {})
    handle.__name__ = f"hermes_ui_mail_{fn.__name__}"
    return handle


def register(ctx: Any) -> None:
    service = MailService(
        call_mcp=lambda server, tool, args, timeout: ctx.call_mcp(server, tool, args, timeout=timeout),
        llm=lambda: ctx.llm,
        read_config=_read_config,
        plugin_id=getattr(ctx, "plugin_id", None) or "hermes-ui-mail",
        tool_names=_tool_names,
        tool_schema=_tool_schema,
    )
    for name in METHODS:
        ctx.register_rpc(name, _handler(getattr(service, name)))
