"""Reject browser requests from outside the configured companion origin."""
import os
from urllib.parse import urlsplit

from flask import abort, request


def install_request_security(app):
    trusted_hosts = {"127.0.0.1", "localhost", "::1"}
    bind_host = os.environ.get("DICE_FORGE_HOST", "127.0.0.1").strip().lower()
    if bind_host and bind_host not in {"0.0.0.0", "::"}:
        trusted_hosts.add(bind_host)
    trusted_hosts.update(
        host.strip().lower()
        for host in os.environ.get("DICE_FORGE_TRUSTED_HOSTS", "").split(",")
        if host.strip()
    )
    app.config["DICE_FORGE_TRUSTED_HOSTS"] = trusted_hosts

    @app.before_request
    def protect_local_commands():
        # Check against configuration before using Host to compare origins.
        if urlsplit(request.host_url).hostname not in app.config["DICE_FORGE_TRUSTED_HOSTS"]:
            abort(400)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            # Browser POSTs include Origin, including top-level form submissions.
            # Missing and opaque origins must fail closed as well.
            if request.headers.get("Origin") != request.host_url.rstrip("/"):
                abort(403)
