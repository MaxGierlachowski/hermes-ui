"""The RPC methods (``plugin.hermes-ui-mail.<name>``). Dependencies come in from ``register(ctx)`` (or a test):
``call_mcp`` = ``ctx.call_mcp`` (Hermes' default-deny ``mcp_allowlist``), ``llm`` = ``ctx.llm``,
``read_config`` = Hermes' config (read-only), ``tool_names(server)`` = what Hermes knows of a server's tools.

Expected failures (server not allowed, tool missing, bad mapping, the server's own errors) come back as
``{"ok": false, "error": {"kind", "message"}}`` so Hermes UI can show a setup hint; anything else raises.
"""

from __future__ import annotations

import re
from typing import Any, Callable, Optional

from . import adapters
from .adapters import AdapterError
from . import analysis

_SERVER_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
METHODS = ("servers", "detect", "list_threads", "get_thread", "analyze", "create_draft", "send")


PAGE = 15
MAX_PAGES = 12


def _err(kind: str, message: str) -> dict:
    return {"ok": False, "error": {"kind": kind, "message": str(message)[:500]}}


def _int(v: Any, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def _str(v: Any, n: int) -> str:
    return str(v)[:n] if isinstance(v, (str, int, float)) else ""


class MailService:
    def __init__(self, *, call_mcp: Callable[..., Any], llm: Callable[[], Any], read_config: Callable[[], dict],
                 plugin_id: str = "hermes-ui-mail", tool_names: Optional[Callable[[str], list[str]]] = None, timeout: float = 60,
                 tool_schema: Optional[Callable[[str, str], Optional[dict]]] = None):
        self._call = call_mcp
        self._llm = llm
        self._config = read_config
        self._id = plugin_id
        self._tool_names = tool_names or (lambda server: [])
        self._tool_schema = tool_schema or (lambda server, tool: None)
        self._timeout = timeout
        self._detected: dict[str, dict] = {}

    # ---------- helpers ----------
    def _server(self, params: dict) -> str:
        server = params.get("server")
        if not isinstance(server, str) or not _SERVER_RE.match(server):
            raise AdapterError("no_server", "no mail server configured (Settings → Plugins → Mails → MCP server)")
        return server

    def _mcp(self, server: str, tool: str, args: dict, *, whole: bool = False) -> Any:
        try:
            schema = self._tool_schema(server, tool)
        except Exception:  # best effort: without a schema the template is sent as it is
            schema = None
        args = adapters.fit_args(args, schema)
        try:
            env = self._call(server, tool, args, self._timeout)
        except PermissionError as exc:
            raise AdapterError("not_allowed", f"{exc} (plugins.entries.{self._id}.mcp_allowlist)") from exc
        if whole and isinstance(env, dict) and env.get("truncated"):
            raise AdapterError("truncated", f"{tool} returned more than Hermes passes to plugins")
        return adapters.payload(env)

    def _allowlist(self) -> list[str]:
        cfg = self._config() or {}
        entry = ((cfg.get("plugins") or {}).get("entries") or {}).get(self._id) or {}
        allow = entry.get("mcp_allowlist")
        return [str(x) for x in allow] if isinstance(allow, list) else []

    def _known_tools(self, server: str) -> list[str]:
        try:
            return [str(t) for t in (self._tool_names(server) or [])]
        except Exception:  # best effort: Hermes may not have the server's tools registered yet
            return []

    def _canonical(self, server: str) -> list[str]:
        """Preset tool names among the tools Hermes registered for the server (``mcp_<server>_<tool>`` and the like)."""
        known = self._known_tools(server)
        return sorted({t for name in known for p in adapters.PRESETS.values() for op in adapters.OPERATIONS
                       for t in p[op]["tools"] if name == t or name.endswith("_" + t)})

    def _spec(self, server: str, adapter: Any) -> dict:
        adapter = adapter if isinstance(adapter, dict) else {}
        if (adapter.get("preset") or "auto") != "auto":
            return adapters.resolve(adapter, self._canonical(server) or None)
        if server not in self._detected:
            self._detected[server] = self.detect({"server": server})
        d = self._detected[server]
        if not d.get("ok"):
            raise AdapterError(d["error"]["kind"], d["error"]["message"])
        return adapters.resolve({"preset": d["preset"]}, d["tools"])

    def _guard(self, fn: Callable[[], dict]) -> dict:
        try:
            return fn()
        except AdapterError as exc:
            return _err(exc.kind, str(exc))

    # ---------- methods ----------
    def servers(self, params: dict) -> dict:
        """The MCP servers configured in Hermes (names only) and which ones this plugin may call."""
        cfg = self._config() or {}
        names = sorted((cfg.get("mcp_servers") or {}).keys()) if isinstance(cfg.get("mcp_servers"), dict) else []
        allow = self._allowlist()
        return {"ok": True, "servers": [{"name": n, "allowed": n in allow} for n in names], "allowlist": allow}

    def detect(self, params: dict) -> dict:
        """Which preset fits: by the tool names Hermes knows, else by a read-only probe of each preset's list tool."""
        def run() -> dict:
            server = self._server(params)
            tools = self._canonical(server)
            preset = adapters.match(tools) if tools else None
            probed = False
            if not preset:
                for name, p in adapters.PRESETS.items():
                    for tool in p["list_threads"]["tools"]:
                        try:
                            self._mcp(server, tool, adapters.fill(p["list_threads"]["args"], adapters.values(limit=1)))
                        except AdapterError as exc:
                            if exc.kind == "not_allowed":
                                raise
                            continue
                        preset, probed = name, True
                        tools = sorted(set(tools) | {tool} | {t for op in ("get_thread", "create_draft") for t in p[op]["tools"][:1]})
                        break
                    if preset:
                        break
            if not preset:
                return _err("no_preset", "no preset fits this server; use a custom mapping (see the README of hermes-ui-mail)")
            spec = adapters.resolve({"preset": preset}, tools)
            return {"ok": True, "preset": preset, "probed": probed, "tools": tools,
                    "operations": {op: spec[op]["tool"] for op in adapters.OPERATIONS if op in spec}, "send": "send" in spec}
        return self._guard(run)

    def capabilities(self, server: str, adapter: Any) -> dict:
        spec = self._spec(server, adapter)
        return {"send": "send" in spec, "preset": spec.get("preset")}

    def list_threads(self, params: dict) -> dict:
        """Recent threads, newest first: {threads: [summary]} plus what the adapter can do."""
        def run() -> dict:
            server = self._server(params)
            spec = self._spec(server, params.get("adapter"))
            limit = _int(params.get("limit"), 30, 1, adapters.MAX_THREADS)
            days = _int(params.get("days"), 7, 1, 365)
            op = spec["list_threads"]
            fetch = limit if spec["kind"] == "threads" else min(adapters.MAX_THREADS, limit * 3)
            query = _str(params.get("query"), 500) or None
            # Pages of at most PAGE items; a page that Hermes had to cut (too large) is fetched again at half
            # the size. Further pages only when the result names a next-page token.
            items: list = []
            token: Optional[str] = None
            page = min(fetch, PAGE)
            for _ in range(MAX_PAGES):
                want = min(page, fetch - len(items))
                try:
                    data = self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values(query=query, limit=want, days=days, page_token=token)), whole=True)
                except AdapterError as exc:
                    if exc.kind == "truncated" and page > 1:
                        page = max(1, page // 2)
                        continue
                    if exc.kind == "truncated" and items:
                        break
                    raise
                items += [x for x in adapters.first_list(data, op.get("items", [])) if isinstance(x, dict)]
                token = adapters.next_page(data)
                if len(items) >= fetch or not token:
                    break
            items = items[:fetch]
            fields = op.get("fields")
            if spec["kind"] == "threads":
                threads = [adapters.thread_summary(x, fields) for x in items]
            else:
                threads = adapters.group_messages([adapters.message(x, fields) for x in items])
            import time
            cut = time.time() - days * 86400
            threads = [t for t in threads if t["id"] and (not t.get("last_date") or t["last_date"] >= cut)][:limit]
            return {"ok": True, "threads": threads, "send": "send" in spec, "preset": spec.get("preset")}
        return self._guard(run)

    def get_thread(self, params: dict) -> dict:
        """One thread with its messages (oldest first)."""
        def run() -> dict:
            server = self._server(params)
            spec = self._spec(server, params.get("adapter"))
            thread_id = _str(params.get("thread_id"), 500)
            if not thread_id:
                raise AdapterError("bad_params", "thread_id is required")
            op = spec["get_thread"]
            fields = op.get("fields")
            if spec["kind"] == "threads":
                data = self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values(thread_id=thread_id)))
                raw = adapters.first_list(data, op.get("messages", []))
                msgs = [adapters.message(m, fields) for m in raw] if raw else [adapters.message(data, fields)]
            else:
                ids = [str(x)[:500] for x in (params.get("message_ids") or []) if isinstance(x, (str, int))][-adapters.MAX_MESSAGES:]
                if not ids:
                    raise AdapterError("bad_params", "message_ids are required for a message-based server")
                msgs = []
                for mid in ids:
                    data = self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values(message_id=mid)))
                    obj = next((adapters.at_path(data, p) for p in op.get("messages", []) if isinstance(adapters.at_path(data, p), dict)), data)
                    msgs.append(adapters.message(obj, fields))
            msgs = sorted(msgs, key=lambda m: m.get("date") or 0)[-adapters.MAX_MESSAGES:]
            summary = adapters.thread_summary({"id": thread_id, "messages": []} if not msgs else {"id": thread_id, "subject": msgs[0].get("subject"), "messages": []})
            return {"ok": True, "thread": {
                "id": thread_id,
                "subject": adapters.norm_subject(msgs[0]["subject"]) if msgs and msgs[0].get("subject") else summary["subject"],
                "participants": adapters.participants(msgs),
                "messages": [{k: m[k] for k in ("id", "from", "to", "cc", "date", "subject", "text")} for m in msgs],
                "last_message_id": (msgs[-1]["id"] if msgs and msgs[-1].get("id") else f"{thread_id}@{msgs[-1]['date'] if msgs else ''}"),
                "last_date": msgs[-1]["date"] if msgs else None,
            }}
        return self._guard(run)

    def analyze(self, params: dict) -> dict:
        """Summary, proposed actions and a reply draft for a thread Hermes UI passes in (no mailbox access here,
        no tools for the model)."""
        thread = params.get("thread")
        if not isinstance(thread, dict) or not isinstance(thread.get("messages"), list):
            return _err("bad_params", "thread with messages is required")
        feedback = [str(f)[:2000] for f in (params.get("feedback") or []) if isinstance(f, str)][-5:]
        previous = params.get("previous") if isinstance(params.get("previous"), dict) else None
        try:
            out = analysis.analyze(self._llm(), thread, style=_str(params.get("style"), 4000), feedback=feedback, previous=previous, language=_str(params.get("language"), 16))
        except ValueError as exc:
            return _err("bad_output", str(exc))
        return {"ok": True, "analysis": out}

    def _write(self, params: dict, op_name: str) -> dict:
        server = self._server(params)
        spec = self._spec(server, params.get("adapter"))
        if op_name not in spec:
            raise AdapterError("no_send", "this mail server has no send tool: create a draft and send it from your mail app")
        draft = params.get("draft") if isinstance(params.get("draft"), dict) else {}
        to = _str(draft.get("to"), 2000).strip()
        if not adapters.emails_in(to):
            raise AdapterError("bad_params", "the draft has no recipient")
        op = spec[op_name]
        vals = adapters.values(to=to, cc=_str(draft.get("cc"), 2000), subject=_str(draft.get("subject"), 1000), body=_str(draft.get("body"), 50_000),
                               thread_id=_str(params.get("thread_id"), 500) or None, reply_to_message_id=_str(params.get("reply_to_message_id"), 500) or None)
        data = self._mcp(server, op["tool"], adapters.fill(op["args"], vals))
        ident = data.get("id") or data.get("draft_id") or data.get("draftId") or data.get("message_id") or data.get("messageId") if isinstance(data, dict) else None
        return {"ok": True, "id": str(ident) if ident else None}

    def create_draft(self, params: dict) -> dict:
        """A draft in the mailbox (nothing is sent)."""
        return self._guard(lambda: self._write(params, "create_draft"))

    def send(self, params: dict) -> dict:
        """Send. Hermes UI calls this only after a person approved exactly this text (ADR 0015)."""
        return self._guard(lambda: self._write(params, "send"))
