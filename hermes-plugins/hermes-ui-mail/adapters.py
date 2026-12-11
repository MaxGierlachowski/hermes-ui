"""Mail connectors as adapters: which MCP tool does what, with which arguments, and where the results are.

Two built-in presets are matched by tool names (a thread-based API and a message-based one, as most mail
MCP servers look like one of them); anything else is a manual mapping (tool name, argument template,
result paths) from the Hermes UI settings. Results are normalised to:

    Thread  {id, subject, participants[], last_date, last_message_id, unread, labels[], snippet, message_count,
             messages[{id, from, to, cc, date, text}]}

Everything here is pure: no Hermes imports, no I/O (the caller passes ``call_mcp``).
"""

from __future__ import annotations

import email.utils
import html
import json
import re
import time
from datetime import datetime, timezone
from typing import Any, Callable, Optional

MAX_THREADS = 100
MAX_MESSAGES = 30
MAX_TEXT = 8000

# The operations Hermes UI needs: the first three always; the rest only when the server has a tool for them.
# Without ``send`` the Mails tab offers drafts only; without ``archive`` / ``unlabel`` "Archive" works on the
# board only; without the label tools no labels are set. ``thread_state`` falls back to ``get_thread``.
REQUIRED = ("list_threads", "get_thread", "create_draft")
OPTIONAL = ("send", "archive", "unarchive", "list_labels", "label", "unlabel", "create_label", "thread_state")
OPERATIONS = REQUIRED + OPTIONAL
# Optional operations that only read: a preset may assume its first tool name when Hermes knows none.
# Writing ones (send, archive, labels) are never guessed.
READ_ONLY = ("thread_state",)

# Labels the companion never sets or removes (Hermes UI archives by removing INBOX and puts it back; it never
# deletes, trashes, marks as spam or as read).
INBOX = "INBOX"
SYSTEM_LABELS = {"INBOX", "SPAM", "TRASH", "UNREAD", "STARRED", "IMPORTANT", "SENT", "DRAFT", "CHAT"}

PRESETS: dict[str, dict[str, Any]] = {
    # search_threads / get_thread / create_draft (+ send_message): a thread-based API.
    "threads": {
        "kind": "threads",
        # camelCase like Google's Gmail MCP (pageSize / pageToken); a schema renames them for other servers, and an
        # argument a server rejects by name is left out from then on (service.py), never guessed in another spelling.
        "list_threads": {"tools": ["search_threads", "list_threads"], "args": {"query": "{query}", "pageSize": "{limit}", "pageToken": "{page_token}"},
                         "items": ["threads", "results", "items", "data"]},
        "get_thread": {"tools": ["get_thread", "read_thread"], "args": {"thread_id": "{thread_id}"},
                       "messages": ["messages", "thread.messages", "items"]},
        "create_draft": {"tools": ["create_draft"], "args": {"to": "{to_list}", "cc": "{cc_list}", "subject": "{subject}", "body": "{body}", "thread_id": "{thread_id}",
                                                              "reply_to_message_id": "{reply_to_message_id}"}},
        "send": {"tools": ["send_message", "send_email", "send"], "args": {"to": "{to_list}", "cc": "{cc_list}", "subject": "{subject}", "body": "{body}", "thread_id": "{thread_id}",
                                                                          "reply_to_message_id": "{reply_to_message_id}"}},
        # Archive = remove INBOX with unlabel (a dedicated archive tool wins); unarchive = add INBOX again.
        "archive": {"tools": ["archive_thread"], "args": {"thread_id": "{thread_id}"}},
        "unarchive": {"tools": ["unarchive_thread"], "args": {"thread_id": "{thread_id}"}},
        "list_labels": {"tools": ["list_labels", "get_labels"], "args": {}, "items": ["labels", "items", "data", "results"]},
        "label": {"tools": ["label_thread", "add_thread_labels"], "args": {"thread_id": "{thread_id}", "label_ids": "{label_ids}"}},
        "unlabel": {"tools": ["unlabel_thread", "remove_thread_labels"], "args": {"thread_id": "{thread_id}", "label_ids": "{label_ids}"}},
        "create_label": {"tools": ["create_label"], "args": {"name": "{name}"}},
        # As small as the server allows: {message_format} is its "minimal"/"metadata" choice when the schema has one.
        "thread_state": {"tools": ["get_thread", "read_thread"], "args": {"thread_id": "{thread_id}", "message_format": "{message_format}"},
                         "messages": ["messages", "thread.messages", "items"]},
    },
    # list_messages / get_message / save_draft (+ send_message): a message-based API (IMAP-like);
    # threads are formed from the messages' thread ids, else from their subjects.
    "messages": {
        "kind": "messages",
        "list_threads": {"tools": ["list_messages", "search_messages", "list_emails", "search_emails"], "args": {"query": "{query}", "folder": "INBOX", "limit": "{limit}"},
                         "items": ["messages", "emails", "results", "items", "data"]},
        "get_thread": {"tools": ["get_message", "read_message", "get_email", "read_email"], "args": {"message_id": "{message_id}"},
                       "messages": ["message", "email", ""]},
        "create_draft": {"tools": ["save_draft", "create_draft"], "args": {"to": "{to}", "cc": "{cc}", "subject": "{subject}", "body": "{body}", "in_reply_to": "{reply_to_message_id}"}},
        "send": {"tools": ["send_message", "send_email"], "args": {"to": "{to}", "cc": "{cc}", "subject": "{subject}", "body": "{body}", "in_reply_to": "{reply_to_message_id}"}},
        # Per message of the thread; only servers with a dedicated archive tool (moving to a folder needs a custom mapping).
        "archive": {"tools": ["archive_email", "archive_message"], "args": {"message_id": "{message_id}"}},
        "thread_state": {"tools": ["get_message", "read_message", "get_email", "read_email"], "args": {"message_id": "{message_id}"},
                         "messages": ["message", "email", ""]},
    },
}


class AdapterError(Exception):
    """An expected failure the caller reports as ``{ok: false, error: {kind, message}}``."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


# ---------- templates and paths ----------

_PLACEHOLDER = re.compile(r"\{([a-z_]+)\}")


def fill(template: Any, values: dict[str, Any]) -> Any:
    """An argument template with ``{name}`` placeholders: a string that is exactly one placeholder takes the
    value as it is (number, list); mixed strings interpolate. Keys whose value ends up empty are dropped."""
    if isinstance(template, dict):
        out = {}
        for k, v in template.items():
            filled = fill(v, values)
            if filled is None or filled == "" or filled == []:
                continue
            out[k] = filled
        return out
    if isinstance(template, list):
        return [x for x in (fill(v, values) for v in template) if x not in (None, "")]
    if isinstance(template, str):
        whole = _PLACEHOLDER.fullmatch(template)
        if whole:
            return values.get(whole.group(1))
        return _PLACEHOLDER.sub(lambda m: "" if values.get(m.group(1)) is None else str(values.get(m.group(1))), template)
    return template


# Argument names differ between servers (snake_case vs camelCase, ``limit`` vs ``pageSize``). When Hermes
# knows the tool's input schema, preset arguments are renamed to the name the schema has and dropped if it
# has none, so a strict server does not reject the call. Without a schema the template is sent as it is.
ARG_ALIASES: list[set[str]] = [
    {"max_results", "limit", "page_size", "max", "max_count", "count", "top"},
    {"thread_id", "conversation_id"},
    {"message_id"},
    {"reply_to_message_id", "in_reply_to", "reply_to", "reply_to_id"},
    {"query", "q", "search", "filter"},
    {"folder", "mailbox", "label"},
    {"page_token", "cursor", "next_page_token", "page_cursor"},
    {"label_ids", "labels", "label_id_list", "add_label_ids", "remove_label_ids"},
    {"message_format", "format"},
    {"name", "label_name", "display_name"},
]

# Where a list result says there is another page.
NEXT_PAGE = ["nextPageToken", "next_page_token", "nextCursor", "next_cursor", "next_page", "cursor"]


def next_page(data: Any) -> Optional[str]:
    """The token for the next page of a list result, if it names one."""
    if isinstance(data, dict):
        for key in NEXT_PAGE:
            v = data.get(key)
            if isinstance(v, (str, int)) and str(v):
                return str(v)
    return None


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def fit_args(args: dict, schema: Optional[dict]) -> dict:
    """``args`` renamed to the properties of a JSON input schema (exact name, then snake/camel form, then a
    known synonym) and without arguments the schema does not have. No schema → unchanged."""
    props = (schema or {}).get("properties") if isinstance(schema, dict) else None
    if not isinstance(props, dict) or not props:
        return args
    by_snake = {_snake(p): p for p in props}
    out: dict[str, Any] = {}
    for key, value in args.items():
        if key in props:
            out[key] = value
            continue
        target = by_snake.get(_snake(key))
        if target is None:
            group = next((g for g in ARG_ALIASES if _snake(key) in g), set())
            target = next((by_snake[s] for s in group if s in by_snake), None)
        if target is not None and target not in out:
            out[target] = value
    return out


# How servers name an argument they do not know ("Unknown name \"max_results\"", "unknown argument 'x'", …).
_REJECTED = [
    re.compile(r'Unknown name\s+\\?"([A-Za-z0-9_]+)\\?"', re.I),
    re.compile(r"unknown (?:argument|parameter|field|property|key)s?\W{1,4}([A-Za-z0-9_]+)", re.I),
    re.compile(r"unexpected (?:keyword )?argument\W{1,4}([A-Za-z0-9_]+)", re.I),
    re.compile(r"(?:additional properties|extra inputs?)[^'\"]*['\"]([A-Za-z0-9_]+)['\"]", re.I),
]


def rejected_arg(envelope: Any, args: dict) -> Optional[str]:
    """The argument of ``args`` that a failed call names as unknown, if any."""
    if not isinstance(envelope, dict) or envelope.get("ok") is not False:
        return None
    err = envelope.get("error")
    text = err if isinstance(err, str) else json.dumps(err)
    for rx in _REJECTED:
        for m in rx.finditer(text or ""):
            if m.group(1) in args:
                return m.group(1)
    return None


def choose_format(schema: Optional[dict], prefer: tuple[str, ...] = ("minimal", "metadata")) -> Optional[str]:
    """The smallest answer format a tool offers (``messageFormat`` / ``format`` with an enum in its schema):
    the first enum value that contains a preferred word. None when the schema has no such choice."""
    props = (schema or {}).get("properties") if isinstance(schema, dict) else None
    if not isinstance(props, dict):
        return None
    for name, prop in props.items():
        if _snake(name) not in ("message_format", "format") or not isinstance(prop, dict):
            continue
        enum = prop.get("enum")
        if not isinstance(enum, list):
            continue
        for word in prefer:
            hit = next((str(v) for v in enum if isinstance(v, str) and word in v.lower()), None)
            if hit:
                return hit
    return None


def at_path(data: Any, path: str) -> Any:
    """``a.b.0.c`` in nested dicts and lists; ``""`` is the value itself. None when it is not there."""
    if path == "":
        return data
    cur = data
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def payload(envelope: Any) -> Any:
    """The useful part of a ``ctx.call_mcp`` envelope: structured content, else the result (JSON text parsed)."""
    if not isinstance(envelope, dict):
        return envelope
    if envelope.get("ok") is False:
        err = envelope.get("error")
        raise AdapterError("mcp_error", err if isinstance(err, str) else json.dumps(err)[:300])
    data = envelope.get("structuredContent")
    if data is None:
        data = envelope.get("result")
    for _ in range(2):  # a JSON string, or MCP content blocks carrying one
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except ValueError:
                return data
        if isinstance(data, dict) and isinstance(data.get("content"), list):
            texts = [c.get("text", "") for c in data["content"] if isinstance(c, dict) and c.get("type") == "text"]
            data = "\n".join(texts)
            continue
        if isinstance(data, list) and data and all(isinstance(c, dict) and c.get("type") == "text" for c in data):
            data = "\n".join(c.get("text", "") for c in data)
            continue
        break
    return data


def first_list(data: Any, paths: list[str]) -> list:
    """The list at the first path that has one; else the value itself if it is a list, else the first list of
    objects among its values."""
    for p in paths:
        v = at_path(data, p)
        if isinstance(v, list):
            return v
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for v in data.values():
            if isinstance(v, list) and (not v or isinstance(v[0], dict)):
                return v
    return []


# ---------- field normalisation ----------

def _pick(obj: dict, names: list[str]) -> Any:
    for n in names:
        if "." in n:
            v = at_path(obj, n)
        else:
            v = obj.get(n)
        if v not in (None, "", []):
            return v
    headers = obj.get("headers")
    if isinstance(headers, list):  # [{name, value}]
        lower = {str(h.get("name", "")).lower(): h.get("value") for h in headers if isinstance(h, dict)}
        for n in names:
            if n.lower() in lower and lower[n.lower()]:
                return lower[n.lower()]
    if isinstance(headers, dict):
        for n in names:
            for k, v in headers.items():
                if k.lower() == n.lower() and v:
                    return v
    return None


def address(v: Any) -> str:
    """One address or a list as "Name <a@b>, …"."""
    if v is None:
        return ""
    if isinstance(v, list):
        return ", ".join(a for a in (address(x) for x in v) if a)
    if isinstance(v, dict):
        mail = v.get("email") or v.get("address") or v.get("mail") or ""
        name = v.get("name") or v.get("display_name") or ""
        return f"{name} <{mail}>" if name and mail else (mail or name)
    return str(v).strip()


def emails_in(text: str) -> list[str]:
    return [a.lower() for _, a in email.utils.getaddresses([text]) if "@" in a]


def to_epoch(v: Any) -> Optional[float]:
    """ISO 8601, RFC 2822, epoch seconds or milliseconds."""
    if v in (None, ""):
        return None
    if isinstance(v, (int, float)) or (isinstance(v, str) and v.strip().isdigit()):
        n = float(v)
        return n / 1000 if n > 1e11 else n
    s = str(v).strip()
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()
    except ValueError:
        pass
    try:
        return email.utils.parsedate_to_datetime(s).timestamp()
    except (TypeError, ValueError):
        return None


_TAGS = re.compile(r"<[^>]+>")
_QUOTE_HEAD = re.compile(r"\n(On .{5,200}wrote:|Am .{5,200}schrieb .{0,80}:)\s*\n", re.S)


def plain(text: Any, *, html_text: bool = False) -> str:
    """Mail text as plain text: HTML tags dropped, entities decoded, quoted history after "On … wrote:" cut,
    bounded."""
    s = "" if text is None else str(text)
    if html_text or re.search(r"<(p|div|br|html|body|table)\b", s, re.I):
        s = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", s)
        s = html.unescape(_TAGS.sub("", s))
    s = s.replace("\r\n", "\n").replace("\r", "\n")
    m = _QUOTE_HEAD.search(s)
    if m and m.start() > 0:
        s = s[: m.start()]
    s = "\n".join(line for line in s.split("\n") if not line.startswith(">"))
    s = re.sub(r"\n{3,}", "\n\n", s).strip()
    return s[:MAX_TEXT]


FIELDS = {
    "id": ["id", "thread_id", "threadId", "conversation_id", "conversationId", "uid", "message_id", "messageId"],
    "thread_id": ["thread_id", "threadId", "conversation_id", "conversationId"],
    "subject": ["subject", "Subject", "title"],
    "from": ["from", "From", "sender", "from_address", "author"],
    "to": ["to", "To", "recipients", "to_addresses", "toRecipients", "to_recipients"],
    "cc": ["cc", "Cc", "cc_addresses", "ccRecipients", "cc_recipients"],
    "date": ["date", "Date", "internal_date", "internalDate", "timestamp", "received_at", "receivedAt", "sent_at", "last_message_date", "lastMessageDate", "updated_at"],
    "unread": ["unread", "is_unread", "isUnread"],
    "labels": ["labels", "label_ids", "labelIds", "folders", "flags"],
    "snippet": ["snippet", "preview", "summary", "body_preview", "bodyPreview"],
    "text": ["text", "body_text", "bodyText", "plaintextBody", "plaintext_body", "plain", "text_body", "body", "content", "snippet"],
    "html": ["html", "body_html", "bodyHtml", "html_body", "htmlBody"],
    "message_count": ["message_count", "messageCount", "messages_count"],
    "last_message_id": ["last_message_id", "lastMessageId", "history_id", "historyId"],
}


def _field(obj: dict, key: str, mapping: Optional[dict] = None) -> Any:
    if mapping and key in mapping:
        return at_path(obj, mapping[key])
    return _pick(obj, FIELDS[key])


def _unread(obj: dict, mapping: Optional[dict]) -> bool:
    v = _field(obj, "unread", mapping)
    if isinstance(v, bool):
        return v
    flags = obj.get("flags")
    if isinstance(flags, list):  # IMAP: unread unless \\Seen
        return not any(str(x).lower() == "\\seen" for x in flags)
    labels = _field(obj, "labels", mapping)
    if isinstance(labels, list):
        flat = [str(x).upper() for x in labels]
        if "UNREAD" in flat:
            return True
        if "\\SEEN" in flat:
            return False
    return False


def norm_subject(s: str) -> str:
    return re.sub(r"^\s*((re|aw|fwd?|wg)\s*:\s*)+", "", s or "", flags=re.I).strip()


def message(obj: Any, mapping: Optional[dict] = None) -> dict:
    """One message, normalised."""
    if not isinstance(obj, dict):
        return {"id": "", "from": "", "to": "", "cc": "", "date": None, "subject": "", "text": plain(obj)}
    text = _field(obj, "text", mapping)
    if isinstance(text, dict):  # {text, html} or {plain, html}
        text = text.get("text") or text.get("plain") or text.get("html")
    if not text:
        h = _field(obj, "html", mapping)
        text = plain(h, html_text=True) if h else ""
    return {
        "id": str(_field(obj, "id", mapping) or ""),
        "thread_id": str(_field(obj, "thread_id", mapping) or ""),
        "from": address(_field(obj, "from", mapping)),
        "to": address(_field(obj, "to", mapping)),
        "cc": address(_field(obj, "cc", mapping)),
        "date": to_epoch(_field(obj, "date", mapping)),
        "subject": str(_field(obj, "subject", mapping) or ""),
        "text": plain(text),
        "unread": _unread(obj, mapping),
        "labels": [str(x) for x in (_field(obj, "labels", mapping) or []) if isinstance(x, (str, int))][:20],
    }


def participants(messages: list[dict]) -> list[str]:
    """Everyone in the thread, once per address (the first label with a name wins)."""
    by_mail: dict[str, str] = {}
    for m in messages:
        for part in (m.get("from", ""), m.get("to", ""), m.get("cc", "")):
            for name, mail in email.utils.getaddresses([part]):
                key = (mail or name).lower()
                label = f"{name} <{mail}>" if name and mail else (mail or name)
                if key and (key not in by_mail or (name and "<" not in by_mail[key])):
                    by_mail[key] = label
    return list(by_mail.values())[:30]


def thread_summary(obj: dict, mapping: Optional[dict] = None) -> dict:
    """A thread as a list returns it (no bodies needed)."""
    inner = obj.get("messages") if isinstance(obj.get("messages"), list) else None
    msgs = [message(m) for m in inner] if inner else []
    last = msgs[-1] if msgs else message(obj, mapping)
    tid = str(_field(obj, "id", mapping) or last.get("thread_id") or last.get("id") or "")
    date = to_epoch(_field(obj, "date", mapping)) or max([m["date"] or 0 for m in msgs] or [0]) or None
    subject = str(_field(obj, "subject", mapping) or (msgs[0]["subject"] if msgs else "") or "")
    snippet = _field(obj, "snippet", mapping) or (last["text"][:200] if last.get("text") else "")
    last_id = _field(obj, "last_message_id", mapping) or (msgs[-1]["id"] if msgs else None) or f"{tid}@{date or ''}"
    return {
        "id": tid,
        "subject": subject or "(no subject)",
        "from": last.get("from", ""),
        "participants": participants(msgs or [last]),
        "last_date": date,
        "last_message_id": str(last_id),
        "unread": _unread(obj, mapping) or any(m.get("unread") for m in msgs),
        "labels": last.get("labels", []),
        "snippet": plain(snippet)[:300],
        "message_count": int(_field(obj, "message_count", mapping) or len(msgs) or 1),
    }


def group_messages(items: list[dict]) -> list[dict]:
    """Message-based servers: messages → threads (thread id, else normalised subject), newest thread first."""
    groups: dict[str, list[dict]] = {}
    for m in items:
        key = m.get("thread_id") or f"subj:{norm_subject(m.get('subject', '')).lower()}"
        groups.setdefault(key, []).append(m)
    out = []
    for key, msgs in groups.items():
        msgs.sort(key=lambda m: m.get("date") or 0)
        last = msgs[-1]
        out.append({
            "id": key if not key.startswith("subj:") else f"{key[:60]}|{last['id']}"[:200],
            "subject": norm_subject(msgs[0].get("subject", "")) or "(no subject)",
            "from": last.get("from", ""),
            "participants": participants(msgs),
            "last_date": last.get("date"),
            "last_message_id": last.get("id") or f"{key}@{last.get('date')}",
            "unread": any(m.get("unread") for m in msgs),
            "labels": last.get("labels", []),
            "snippet": (last.get("text") or "")[:300],
            "message_count": len(msgs),
            "message_ids": [m["id"] for m in msgs if m.get("id")][-MAX_MESSAGES:],
        })
    out.sort(key=lambda t: t.get("last_date") or 0, reverse=True)
    return out


# ---------- resolving an adapter ----------

def resolve(adapter: Optional[dict], tools: Optional[list[str]] = None) -> dict:
    """The concrete spec for ``{preset, mapping}``: a preset by name, ``auto`` by the server's tool names,
    ``custom`` from the mapping. Operation specs: ``{tool, args, items|messages, fields}``. Without known tool
    names a preset takes its first tool per operation and has no ``send`` (sending is never guessed)."""
    adapter = adapter or {}
    preset = adapter.get("preset") or "auto"
    if preset == "custom":
        return custom(adapter.get("mapping"))
    if preset == "auto":
        if not tools:
            raise AdapterError("unknown_tools", "cannot tell which tools the server has; pick a preset or a custom mapping")
        preset = match(tools)
        if not preset:
            raise AdapterError("no_preset", f"no preset fits the server's tools ({', '.join(sorted(tools)[:12])}); use a custom mapping")
    if preset not in PRESETS:
        raise AdapterError("bad_adapter", f"unknown preset {preset}")
    base = PRESETS[preset]
    spec: dict[str, Any] = {"kind": base["kind"], "preset": preset}
    for op in OPERATIONS:
        o = base.get(op)
        if o is None:
            continue
        if tools:
            tool = next((t for t in o["tools"] if t in tools), None)
        else:
            tool = o["tools"][0] if op in REQUIRED or op in READ_ONLY else None
        if tool is None:
            if op in OPTIONAL:
                continue
            raise AdapterError("tool_missing", f"the server has no tool for {op} ({' / '.join(o['tools'])})")
        spec[op] = {k: v for k, v in o.items() if k != "tools"} | {"tool": tool}
    return spec


def match(tools: list[str]) -> Optional[str]:
    """The preset whose list, get and draft tools the server has."""
    names = set(tools)
    for name, p in PRESETS.items():
        if all(any(t in names for t in p[op]["tools"]) for op in REQUIRED):
            return name
    return None


_TOOL_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")


def custom(mapping: Any) -> dict:
    """A manual mapping: {kind: threads|messages, list_threads: {tool, args, items, fields}, get_thread: {tool,
    args, messages, fields}, create_draft: {tool, args}, and optional send, archive, unarchive, list_labels
    ({tool, args, items, fields: {id, name, type}}), label, unlabel, create_label, thread_state ({tool, args,
    messages, fields: {labels, folder}})}."""
    if isinstance(mapping, str):
        try:
            mapping = json.loads(mapping or "{}")
        except ValueError as exc:
            raise AdapterError("bad_mapping", f"the mapping is not valid JSON: {exc}") from exc
    if not isinstance(mapping, dict):
        raise AdapterError("bad_mapping", "the mapping must be a JSON object")
    kind = mapping.get("kind", "threads")
    if kind not in ("threads", "messages"):
        raise AdapterError("bad_mapping", "kind must be threads or messages")
    spec: dict[str, Any] = {"kind": kind, "preset": "custom"}
    for op in OPERATIONS:
        o = mapping.get(op)
        if o is None:
            if op in OPTIONAL:
                continue
            raise AdapterError("bad_mapping", f"the mapping has no {op}")
        if not isinstance(o, dict) or not isinstance(o.get("tool"), str) or not _TOOL_RE.match(o["tool"]):
            raise AdapterError("bad_mapping", f"{op}: tool must be a tool name")
        args = o.get("args", {})
        if not isinstance(args, dict):
            raise AdapterError("bad_mapping", f"{op}: args must be an object")
        entry: dict[str, Any] = {"tool": o["tool"], "args": args}
        for key in ("items", "messages"):
            if key in o:
                entry[key] = [o[key]] if isinstance(o[key], str) else list(o[key])
        if isinstance(o.get("fields"), dict):
            known = LABEL_FIELDS if op == "list_labels" else STATE_FIELDS if op == "thread_state" else FIELDS
            entry["fields"] = {k: str(v) for k, v in o["fields"].items() if k in known}
        spec[op] = entry
    return spec


def values(**kw: Any) -> dict[str, Any]:
    """Placeholder values for the templates."""
    out = dict(kw)
    for key in ("to", "cc"):
        raw = kw.get(key) or ""
        out[f"{key}_list"] = [a.strip() for a in re.split(r"[,;]", raw) if a.strip()] if isinstance(raw, str) else list(raw)
        out[key] = ", ".join(out[f"{key}_list"])
    ids = kw.get("label_ids")
    if ids is not None:
        out["label_ids"] = [str(x) for x in ids]
        out["label_id"] = out["label_ids"][0] if out["label_ids"] else None
    days = kw.get("days")
    if days:
        out["after_date"] = time.strftime("%Y/%m/%d", time.gmtime(time.time() - float(days) * 86400))
    return out


# ---------- labels and mailbox state ----------

LABEL_FIELDS = {"id": ["id", "labelId", "label_id"], "name": ["name", "displayName", "display_name", "title"], "type": ["type", "labelType", "label_type", "kind"]}
STATE_FIELDS = {"labels": ["labelIds", "label_ids", "labels"], "folder": ["folder", "mailbox", "folder_name", "folderName"]}


def is_system_label(label_id: str, kind: Any = None) -> bool:
    """System labels of thread-based servers (INBOX, UNREAD, CATEGORY_*, …) and whatever the server marks as system."""
    if isinstance(kind, str) and kind.lower() == "system":
        return True
    return label_id.upper() in SYSTEM_LABELS or label_id.upper().startswith("CATEGORY_")


def labels_list(data: Any, op: dict) -> list[dict]:
    """A list_labels result as [{id, name, system}]; entries without an id or a name are dropped."""
    fields = op.get("fields") or {}
    out, seen = [], set()
    for x in first_list(data, op.get("items", [])):
        if isinstance(x, str):
            x = {"id": x, "name": x}
        if not isinstance(x, dict):
            continue
        get = lambda key: at_path(x, fields[key]) if key in fields else _pick(x, LABEL_FIELDS[key])  # noqa: E731
        lid, name = get("id"), get("name")
        lid = str(lid) if lid not in (None, "") else (str(name) if name else "")
        name = str(name) if name not in (None, "") else lid
        if not lid or lid in seen:
            continue
        seen.add(lid)
        out.append({"id": lid[:200], "name": name[:200], "system": is_system_label(lid, get("type"))})
    return out[:500]


_LABEL_ARRAY = re.compile(r'"(?:labelIds|label_ids|labels)"\s*:\s*\[([^\]]*)\]')


def state_labels(data: Any, op: dict) -> tuple[Optional[list[str]], Optional[str]]:
    """Labels and folder of a thread (or message) as ``thread_state`` sees them: the labels of the thread and of
    every message in it, and an explicit folder field. (None, None) when the answer has neither: then the
    state is unknown (IMAP flags such as \\Seen are not labels and are ignored)."""
    fields = op.get("fields") or {}
    found: list[str] = []
    any_labels = False
    folder: Optional[str] = None

    def take(obj: Any) -> None:
        nonlocal any_labels, folder
        if not isinstance(obj, dict):
            return
        v = at_path(obj, fields["labels"]) if "labels" in fields else next((obj[k] for k in STATE_FIELDS["labels"] if isinstance(obj.get(k), list)), None)
        if isinstance(v, list):
            any_labels = True
            found.extend(str((x.get("id") or x.get("name")) if isinstance(x, dict) else x) for x in v if isinstance(x, (str, int, dict)))
        f = at_path(obj, fields["folder"]) if "folder" in fields else next((obj[k] for k in STATE_FIELDS["folder"] if isinstance(obj.get(k), str) and obj.get(k)), None)
        if isinstance(f, str) and f and folder is None:
            folder = f

    take(data)
    if isinstance(data, dict):
        for key in ("thread", "message", "email"):
            take(data.get(key))
    for m in first_list(data, op.get("messages", [])):
        take(m)
    return (found if any_labels else None), folder


def labels_in_text(text: str) -> Optional[list[str]]:
    """Label ids in a result Hermes had to cut (not valid JSON any more): every label array in the text."""
    hits = _LABEL_ARRAY.findall(text or "")
    if not hits:
        return None
    return [x.strip().strip('"') for h in hits for x in h.split(",") if x.strip().strip('"')]


NOT_FOUND = re.compile(r"not.?found|\b404\b|no such (thread|message|email)|does ?n[o']t exist|has been deleted|was deleted", re.I)


CallMcp = Callable[[str, str, dict, float], Any]
