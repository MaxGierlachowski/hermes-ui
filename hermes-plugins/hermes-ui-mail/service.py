"""The RPC methods (``plugin.hermes-ui-mail.<name>``). Dependencies come in from ``register(ctx)`` (or a test):
``call_mcp`` = ``ctx.call_mcp`` (Hermes' default-deny ``mcp_allowlist``), ``llm`` = ``ctx.llm``,
``read_config`` = Hermes' config (read-only), ``tool_names(server)`` = what Hermes knows of a server's tools.

Expected failures (server not allowed, tool missing, bad mapping, the server's own errors) come back as
``{"ok": false, "error": {"kind", "message"}}`` so Hermes UI can show a setup hint; anything else raises.
"""

from __future__ import annotations

import re
import time
from typing import Any, Callable, Optional

from . import adapters
from .adapters import AdapterError
from . import analysis

_SERVER_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
METHODS = ("servers", "detect", "list_threads", "get_thread", "analyze", "create_draft", "send",
           "thread_state", "archive", "unarchive", "list_labels", "label", "unlabel", "classify_labels")


PAGE = 15
MAX_PAGES = 12
# thread_state: at most this many threads per call, within this many seconds (the rest comes back unknown).
STATE_MAX = 20
STATE_BUDGET = 90.0
# Label names → ids: a list_labels answer is reused this long (Hermes UI refreshes it once per sync).
LABEL_TTL = 600.0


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
        # (server, tool) -> argument names the server rejected as unknown: left out of later calls.
        self._rejected: dict[tuple[str, str], set[str]] = {}
        self._detected: dict[str, dict] = {}
        self._labels: dict[str, tuple[float, list[dict]]] = {}
        self._clock = time.monotonic

    # ---------- helpers ----------
    def _server(self, params: dict) -> str:
        server = params.get("server")
        if not isinstance(server, str) or not _SERVER_RE.match(server):
            raise AdapterError("no_server", "no mail server configured (Settings → Plugins → Mails → MCP server)")
        return server

    def _schema(self, server: str, tool: str) -> Optional[dict]:
        try:
            return self._tool_schema(server, tool)
        except Exception:  # best effort: without a schema the template is sent as it is
            return None

    def _mcp(self, server: str, tool: str, args: dict, *, whole: bool = False, raw: bool = False) -> Any:
        args = adapters.fit_args(args, self._schema(server, tool))
        dropped = self._rejected.setdefault((server, tool), set())
        args = {k: v for k, v in args.items() if k not in dropped}
        for _ in range(4):
            try:
                env = self._call(server, tool, args, self._timeout)
            except PermissionError as exc:
                raise AdapterError("not_allowed", f"{exc} (plugins.entries.{self._id}.mcp_allowlist)") from exc
            # Without a schema the preset's names may not fit: an argument the server names as unknown is left
            # out (and stays out for this server and tool) instead of failing every sync.
            bad = adapters.rejected_arg(env, args)
            if not bad:
                break
            dropped.add(bad)
            args = {k: v for k, v in args.items() if k != bad}
        if raw:
            return env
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
                       for t in (p.get(op) or {}).get("tools", []) if name == t or name.endswith("_" + t)})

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
                    "operations": {op: spec[op]["tool"] for op in adapters.OPERATIONS if op in spec}, "send": "send" in spec, "caps": caps(spec)}
        return self._guard(run)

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
                if token and self._rejected.get((server, op["tool"]), set()) & {"pageToken", "page_token", "cursor"}:
                    break  # the server takes no page token: the same page would come again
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
            return {"ok": True, "threads": threads, "send": "send" in spec, "preset": spec.get("preset"), "caps": caps(spec)}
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
            out = analysis.analyze(self._llm(), thread, style=_str(params.get("style"), 4000), feedback=feedback, previous=previous, language=_str(params.get("language"), 16),
                                   labels=_names(params.get("labels")), label_rules=_str(params.get("label_rules"), 4000))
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

    # ---------- mailbox state ----------
    def thread_state(self, params: dict) -> dict:
        """Where threads are now, for those the list no longer returns: per id ``{known: true, exists, in_inbox,
        labels}``, or ``{known: false, reason}`` when the answer does not tell (then Hermes UI leaves the card
        alone). Read-only, at most STATE_MAX threads within STATE_BUDGET seconds."""
        def run() -> dict:
            server = self._server(params)
            spec = self._spec(server, params.get("adapter"))
            op = spec.get("thread_state") or spec["get_thread"]
            wanted = []
            for x in (params.get("threads") or [])[:STATE_MAX]:
                if isinstance(x, dict) and _str(x.get("thread_id"), 500):
                    wanted.append((_str(x["thread_id"], 500), [str(m)[:500] for m in (x.get("message_ids") or []) if isinstance(m, (str, int))]))
            for tid in (params.get("thread_ids") or [])[: max(0, STATE_MAX - len(wanted))]:
                if _str(tid, 500):
                    wanted.append((_str(tid, 500), []))
            fmt = adapters.choose_format(self._schema(server, op["tool"]))
            start = self._clock()
            states: dict[str, dict] = {}
            for tid, mids in wanted:
                if self._clock() - start > STATE_BUDGET:
                    states[tid] = {"known": False, "reason": "time budget used up; next sync"}
                    continue
                states[tid] = self._state(server, spec, op, tid, mids, fmt)
            return {"ok": True, "states": states}
        return self._guard(run)

    def _state(self, server: str, spec: dict, op: dict, thread_id: str, message_ids: list[str], fmt: Optional[str]) -> dict:
        if spec["kind"] == "threads":
            args = adapters.fill(op["args"], adapters.values(thread_id=thread_id, message_format=fmt))
        else:
            if not message_ids:
                return {"known": False, "reason": "no message id to look up"}
            args = adapters.fill(op["args"], adapters.values(message_id=message_ids[-1]))
        try:
            env = self._mcp(server, op["tool"], args, raw=True)
        except AdapterError as exc:
            if exc.kind == "not_allowed":
                raise
            return {"known": False, "reason": str(exc)[:200]}
        if isinstance(env, dict) and env.get("ok") is False:
            err = env.get("error")
            text = err if isinstance(err, str) else repr(err)
            if adapters.NOT_FOUND.search(text or ""):
                return {"known": True, "exists": False, "in_inbox": False, "labels": []}
            return {"known": False, "reason": str(text)[:200]}
        if isinstance(env, dict) and env.get("truncated"):
            # Cut by Hermes: the label arrays that made it tell "in the inbox" for sure, never "not".
            labels = adapters.labels_in_text(str(env.get("result") or ""))
            if labels and any(x.upper() == adapters.INBOX for x in labels):
                return {"known": True, "exists": True, "in_inbox": True, "labels": sorted(set(labels))}
            return {"known": False, "reason": "answer too large to tell"}
        try:
            data = adapters.payload(env)
        except AdapterError as exc:
            return {"known": False, "reason": str(exc)[:200]}
        labels, folder = adapters.state_labels(data, op)
        if folder is not None:
            return {"known": True, "exists": True, "in_inbox": folder.upper() == adapters.INBOX, "labels": sorted(set(labels or [])), "folder": folder[:200]}
        if labels is None:
            return {"known": False, "reason": "the answer has no labels or folder"}
        upper = {x.upper() for x in labels}
        in_inbox = adapters.INBOX in upper and not ({"TRASH", "SPAM"} & upper)
        return {"known": True, "exists": True, "in_inbox": in_inbox, "labels": sorted(set(labels))}

    # ---------- archive ----------
    def _thread_write(self, params: dict, op_name: str, fallback: str) -> dict:
        """archive (remove INBOX) / unarchive (add INBOX): the dedicated tool, else (thread presets) unlabel /
        label with INBOX; message-based servers archive every message of the thread."""
        server = self._server(params)
        spec = self._spec(server, params.get("adapter"))
        thread_id = _str(params.get("thread_id"), 500)
        if not thread_id:
            raise AdapterError("bad_params", "thread_id is required")
        if op_name in spec and spec["kind"] == "messages":
            ids = [str(x)[:500] for x in (params.get("message_ids") or []) if isinstance(x, (str, int))][-adapters.MAX_MESSAGES:]
            if not ids:
                raise AdapterError("bad_params", "message_ids are required for a message-based server")
            for mid in ids:
                self._mcp(server, spec[op_name]["tool"], adapters.fill(spec[op_name]["args"], adapters.values(message_id=mid, thread_id=thread_id)))
            return {"ok": True}
        if op_name in spec:
            self._mcp(server, spec[op_name]["tool"], adapters.fill(spec[op_name]["args"], adapters.values(thread_id=thread_id)))
            return {"ok": True}
        if fallback in spec and spec["kind"] == "threads" and spec.get("preset") != "custom":
            inbox = self._inbox_id(server, spec)
            self._mcp(server, spec[fallback]["tool"], adapters.fill(spec[fallback]["args"], adapters.values(thread_id=thread_id, label_ids=[inbox])))
            return {"ok": True}
        raise AdapterError(f"no_{op_name}", f"this mail server cannot {op_name} (no {op_name} or {fallback} tool)")

    def archive(self, params: dict) -> dict:
        """Take a thread out of the inbox (nothing is deleted, trashed or marked as read)."""
        return self._guard(lambda: self._thread_write(params, "archive", "unlabel"))

    def unarchive(self, params: dict) -> dict:
        """Put a thread back into the inbox."""
        return self._guard(lambda: self._thread_write(params, "unarchive", "label"))

    # ---------- labels ----------
    def _label_list(self, server: str, spec: dict, *, fresh: bool = False) -> list[dict]:
        if "list_labels" not in spec:
            raise AdapterError("no_labels", "this mail server has no list_labels tool")
        hit = self._labels.get(server)
        if hit and not fresh and self._clock() - hit[0] < LABEL_TTL:
            return hit[1]
        op = spec["list_labels"]
        labels = adapters.labels_list(self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values())), op)
        self._labels[server] = (self._clock(), labels)
        return labels

    def _inbox_id(self, server: str, spec: dict) -> str:
        """INBOX's id: the server's own when it lists one by that name, else ``INBOX``."""
        try:
            labels = self._label_list(server, spec) if "list_labels" in spec else []
        except AdapterError:
            labels = []
        return next((x["id"] for x in labels if x["name"].upper() == adapters.INBOX or x["id"].upper() == adapters.INBOX), adapters.INBOX)

    def list_labels(self, params: dict) -> dict:
        """The mailbox's labels ``[{id, name, system}]``; refreshes the cache for name → id."""
        def run() -> dict:
            server = self._server(params)
            spec = self._spec(server, params.get("adapter"))
            return {"ok": True, "labels": self._label_list(server, spec, fresh=True)}
        return self._guard(run)

    def _resolve_labels(self, server: str, spec: dict, names: list[str], create: bool) -> list[dict]:
        """Label names (or ids) → user labels ``{id, name}``; unknown ones are created only with ``create``.
        System labels (INBOX, TRASH, SPAM, UNREAD, …) are refused: archiving has its own methods."""
        out = []
        for attempt in range(2):
            labels = self._label_list(server, spec, fresh=attempt == 1)
            by = {x["name"].lower(): x for x in labels} | {x["id"].lower(): x for x in labels}
            missing = [n for n in names if n.lower() not in by]
            if not missing or attempt == 1:
                break
        for n in names:
            x = by.get(n.lower())
            if x is None:
                if not create:
                    raise AdapterError("unknown_label", f"no label named {n!r} in the mailbox")
                x = self._create_label(server, spec, n)
            if x["system"] or adapters.is_system_label(x["id"]):
                raise AdapterError("system_label", f"{x['name']} is a system label; Hermes UI only sets your own labels")
            out.append(x)
        return out

    def _create_label(self, server: str, spec: dict, name: str) -> dict:
        if "create_label" not in spec:
            raise AdapterError("no_create_label", f"no label named {name!r} and the server cannot create labels")
        op = spec["create_label"]
        data = self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values(name=name)))
        obj = data.get("label") if isinstance(data, dict) and isinstance(data.get("label"), dict) else data
        made = adapters.labels_list([obj], {}) if isinstance(obj, dict) else []
        if made and made[0]["id"] != name:
            entry = {**made[0], "name": made[0]["name"] or name, "system": False}
        else:  # the answer has no id: look it up
            entry = next((x for x in self._label_list(server, spec, fresh=True) if x["name"].lower() == name.lower()), None)
            if entry is None:
                raise AdapterError("mcp_error", f"created label {name!r} but cannot find its id")
        self._labels.pop(server, None)
        return entry

    def _label_write(self, params: dict, op_name: str) -> dict:
        server = self._server(params)
        spec = self._spec(server, params.get("adapter"))
        if op_name not in spec:
            raise AdapterError("no_labels", f"this mail server has no {op_name} tool")
        thread_id = _str(params.get("thread_id"), 500)
        names = [str(x).strip()[:200] for x in (params.get("labels") or []) if isinstance(x, (str, int)) and str(x).strip()][:20]
        if not thread_id or not names:
            raise AdapterError("bad_params", "thread_id and labels are required")
        labels = self._resolve_labels(server, spec, names, create=op_name == "label" and params.get("create") is True)
        op = spec[op_name]
        self._mcp(server, op["tool"], adapters.fill(op["args"], adapters.values(thread_id=thread_id, label_ids=[x["id"] for x in labels])))
        return {"ok": True, "labels": [{"id": x["id"], "name": x["name"]} for x in labels]}

    def label(self, params: dict) -> dict:
        """Add user labels to a thread, by name (``create: true`` creates missing ones, if the server can)."""
        return self._guard(lambda: self._label_write(params, "label"))

    def unlabel(self, params: dict) -> dict:
        """Remove user labels from a thread, by name."""
        return self._guard(lambda: self._label_write(params, "unlabel"))

    def classify_labels(self, params: dict) -> dict:
        """Only the labels for a thread (cheap: short input, small schema, no tools)."""
        thread = params.get("thread")
        if not isinstance(thread, dict) or not isinstance(thread.get("messages"), list):
            return _err("bad_params", "thread with messages is required")
        names = _names(params.get("labels"))
        if not names:
            return {"ok": True, "labels": []}
        try:
            out = analysis.classify(self._llm(), thread, labels=names, rules=_str(params.get("label_rules"), 4000))
        except ValueError as exc:
            return _err("bad_output", str(exc))
        return {"ok": True, "labels": out}


def _names(v: Any) -> list[str]:
    return [str(x).strip()[:200] for x in (v or []) if isinstance(x, (str, int)) and str(x).strip()][:100] if isinstance(v, list) else []


def caps(spec: dict) -> dict:
    """What the connector can do besides reading and drafting (Hermes UI shows or hides buttons by it)."""
    # Presets of thread servers archive with unlabel INBOX; a custom mapping says so itself (archive / unarchive).
    threads = spec.get("kind") == "threads" and spec.get("preset") != "custom"
    return {
        "send": "send" in spec,
        "archive": "archive" in spec or (threads and "unlabel" in spec),
        "unarchive": "unarchive" in spec or (threads and "label" in spec),
        "labels": "list_labels" in spec and "label" in spec,
        "unlabel": "unlabel" in spec,
        "create_label": "create_label" in spec,
    }

