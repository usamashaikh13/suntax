"""Scan uploads with ClamAV before storing or processing them."""
import asyncio
from typing import Literal

from app.core.config import settings

ScanResult = Literal["clean", "infected", "unavailable", "disabled"]


async def scan_document(data: bytes) -> ScanResult:
    socket_path = settings.DOCUMENT_SCAN_SOCKET
    if not socket_path:
        return "unavailable" if settings.ENVIRONMENT == "production" else "disabled"

    try:
        result = await asyncio.wait_for(
            _scan_stream(socket_path, data), timeout=settings.DOCUMENT_SCAN_TIMEOUT_SECONDS
        )
    except (OSError, asyncio.TimeoutError, EOFError, asyncio.LimitOverrunError):
        return "unavailable"

    if result == b"stream: OK\x00":
        return "clean"
    if result.endswith(b" FOUND\x00"):
        return "infected"
    return "unavailable"


async def _scan_stream(socket_path: str, data: bytes) -> bytes:
    reader, writer = await asyncio.open_unix_connection(socket_path)
    try:
        writer.write(b"zINSTREAM\x00")
        for start in range(0, len(data), 65536):
            chunk = data[start:start + 65536]
            writer.write(len(chunk).to_bytes(4, "big"))
            writer.write(chunk)
            await writer.drain()
        writer.write(b"\x00" * 4)
        await writer.drain()
        return await reader.readuntil(b"\x00")
    finally:
        writer.close()
