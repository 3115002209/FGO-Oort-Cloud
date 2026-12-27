"""Bind the bundled AI access page and stdio bridge to this installation.

Call install(ROOT) after engine.prepare() and before __main__.main(). This is
process-local. No files or client settings are touched when install runs.
"""
from __future__ import annotations

from functools import wraps
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request

from engine import TITLE

# Existing client configurations, backups and tool permissions use this key.
SERVICE = "fgo_new_era"
APP_VERSION = "1.0.0"
DEFAULT_PORT = 51921


def _publish(dest, data):
    """Write a private, unique temporary file and replace only after close."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    stream = tempfile.NamedTemporaryFile(dir=dest.parent, prefix=f".{SERVICE}-",
                                        suffix=".part", delete=False)
    tmp = Path(stream.name)
    try:
        with stream:
            stream.write(data)
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


_SENSITIVE = re.compile(
    rb"(?i)headers?|authorization|bearer|\b(?:env|env_vars)\b|token|password|secret|credential|"
    rb"api[_-]?key|access[_-]?key|client[_-]?id|user[_-]?id|friend[_-]?code|https?://|"
    rb"sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{16,}|github_pat_|[a-z0-9_+/-]{32,}")


def _write_text(path, text):
    """Preserve unrelated client entries without duplicating credential-bearing configs."""
    dest = Path(path)
    if dest.is_symlink() or (dest.exists() and (not dest.is_file() or dest.stat().st_nlink != 1)):
        raise OSError("Unsafe MCP configuration destination")
    if dest.exists():
        previous = dest.read_bytes()
        backup = dest.with_name(dest.name + "." + SERVICE + ".bak")
        if not _SENSITIVE.search(previous) and not backup.is_symlink():
            _publish(backup, previous)
    _publish(dest, text.encode("utf-8"))


def _write_json(path, data):
    _write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def _loopback(url):
    match = isinstance(url, str) and re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", url)
    return bool(match and int(match[1]) <= 65535)


def _credential(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{32,128}", value) is not None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _private_record(record):
    # Native backend exceptions can include arguments and filesystem paths.
    # Cover the stdio bridge's stderr as well as desktop log redirection.
    record.msg, record.args = "Local MCP bridge event", ()
    record.exc_info = record.exc_text = record.stack_info = None
    return True


def _install_transport(agent):
    class Access(agent.Access):
        """Only an uninterrupted enabled installation can resume an HTTP credential."""
        _resume = True

        def sync(self, enabled, url=None):
            with self._lock:
                path = Path(self.path)
                revoked = path.with_name(path.name + ".revoked")
                if url:
                    self.url = url.rstrip("/")
                if not enabled:
                    self._token = None
                    self._resume = False
                    self.links.clear()
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        # A file can be held open by another Windows process.
                        # Quarantine it on the next startup as well.
                        _publish(revoked, b"")
                    return
                if enabled is not True or (self.url and not _loopback(self.url)):
                    raise ValueError("Invalid local MCP endpoint")
                token = self._token
                if (token is None and self._resume and not revoked.exists()
                        and not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1):
                    previous = self._read() or {}
                    if _credential(previous.get("token")) and _loopback(previous.get("url")):
                        token = previous["token"]
                self._resume = False
                token = token or agent.secrets.token_urlsafe(32)
                data = dict(format=agent.FORMAT, token=token, version=agent.__version__, pid=os.getpid())
                if self.url:
                    data.update(port=int(self.url.rsplit(":",1)[1]), url=self.url, mcp=self.url+"/mcp")
                _publish(path, json.dumps(data, indent=2).encode("utf-8"))
                revoked.unlink(missing_ok=True)
                self._token = token

        def allows(self, header):
            return isinstance(header, str) and header.isascii() and super().allows(header)

    class Remote(agent.Remote):
        def where(self):
            try:
                path = Path(self.data_dir) / agent.FILE
                if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1 or (
                        path.with_name(path.name + ".revoked").exists()):
                    raise ValueError()
                data = json.loads(path.read_text("utf-8"))
                if not isinstance(data, dict) or data.get("format") != agent.FORMAT:
                    raise ValueError()
                url, token = data["url"], data["token"]
            except (KeyError, ValueError, OSError):
                raise agent.AgentError("Local AI access is off or unavailable.", key="tool.off") from None
            if not _loopback(url) or not _credential(token):
                raise agent.AgentError("Invalid local AI access configuration.", key="tool.off")
            return url, token

        def _open(self, method, path, body=None):
            url, token = self.where()
            data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
            req = Request(url+path, data=data, method=method,
                          headers={"Authorization": "Bearer "+token, "Content-Type": "application/json"})
            # The process may inherit an HTTP proxy. Never expose even one
            # authenticated loopback request to that proxy or a redirect.
            opener = build_opener(ProxyHandler({}), _NoRedirect())
            try:
                with opener.open(req, timeout=self.timeout) as res:
                    return res.read(), res.headers
            except HTTPError as exc:
                with exc:
                    if exc.code == 404 and path.startswith("/frame/"):
                        return None, None
                    if exc.code in (401, 403):
                        raise agent.AgentError("Local AI access was revoked.", key="tool.off") from None
                    try:
                        error = json.loads(exc.read())
                        if isinstance(error, dict) and isinstance(error.get("error"), str):
                            raise agent.AgentError.of(error["error"], error.get("detail"))
                    except (TypeError, ValueError, KeyError):
                        pass
                    raise agent.AgentError("Local MCP request failed.", key="error.internal") from None
            except (URLError, OSError):
                raise agent.AgentError("Local MCP is unavailable.", key="tool.notRunning") from None

    agent.Access, agent.Remote = Access, Remote
    agent.log.addFilter(_private_record)


def install(root: Path) -> None:
    from witchalice_app import agent, agent_setup, agent_views, config

    root = Path(root).resolve()

    def stdio_command(data_dir):
        folder = Path(data_dir or "config")
        if not folder.is_absolute():
            folder = root / folder
        return {"command": str(root / "FGO Oort Cloud.exe"),
                "args": ["--mcp", "--data", str(folder.resolve())]}

    # Setup imported a direct alias. Update both so the file/CLI adapters
    # and Access.info() always publish exactly the same stdio command.
    agent.stdio_command = agent_setup.stdio_command = stdio_command
    agent.DEFAULT_PORT = DEFAULT_PORT
    agent_setup.NAME = SERVICE
    agent_setup._write = _write_json
    agent_setup._write_text = _write_text
    # This affects absent settings only. Do not reset the user's saved choice.
    config.SETTINGS.defaults["agentApi"] = False
    # get_state and call_api use this recursive projection before converting
    # their answers to both JSON and text. Preserve the engine's existing set.
    agent_views.PRIVATE.update({
        "authorization", "Authorization", "httpHeaders", "apiKey", "api_key", "api-key",
        "password", "accessToken", "refreshToken", "bearerToken", "clientSecret", "secret",
        "privateKey", "deepseekKey", "modelKey", "env",
    })

    if getattr(agent.Mcp.handle, "_new_era_identity", False):
        return
    _install_transport(agent)
    original_handle = agent.Mcp.handle

    @wraps(original_handle)
    def handle(self, message):
        reply = original_handle(self, message)
        if (isinstance(message, dict) and message.get("method") == "initialize"
                and isinstance(reply, dict) and isinstance(reply.get("result"), dict)):
            info = reply["result"].get("serverInfo")
            if isinstance(info, dict):
                info.update(name=SERVICE, title=TITLE, version=APP_VERSION)
        return reply

    handle._new_era_identity = True
    agent.Mcp.handle = handle
