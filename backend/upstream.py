from contextvars import ContextVar

import httpx


upstream_client: ContextVar[httpx.AsyncClient] = ContextVar("upstream_client")


async def send_upstream(method: str, url: str, *, timeout: httpx.Timeout, **options) -> httpx.Response:
    # Build a standalone request so the pool's default headers, auth, and cookies
    # are never added to a request for a different user.
    request = httpx.Request(method, url, extensions={"timeout": timeout.as_dict()}, **options)
    return await upstream_client.get().send(request, auth=None)
