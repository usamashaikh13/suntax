"""
Security isolation tests – verify RLS and API-level enforcement.
"""
import io
import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_cannot_access_other_users_tax_return(auth_client: AsyncClient, auth_client2):
    """User 2 cannot read User 1's tax return by guessing the UUID."""
    resp = await auth_client.post("/api/v1/tax-returns", json={
        "canton_code": "ZG",
        "municipality_code": "1701",
        "municipality_name": "Zug",
        "tax_year": 2025,
    })
    assert resp.status_code in (200, 201), f"Unexpected create return status: {resp.status_code} {resp.text}"

    tr_id = resp.json()["id"]
    resp2 = await auth_client2.get(f"/api/v1/tax-returns/{tr_id}")
    assert resp2.status_code in (403, 404), f"Expected 403/404, got {resp2.status_code}"


@pytest.mark.asyncio
async def test_cannot_delete_other_users_tax_return(auth_client: AsyncClient, auth_client2):
    resp = await auth_client.post("/api/v1/tax-returns", json={
        "canton_code": "BE",
        "municipality_code": "351",
        "municipality_name": "Bern",
        "tax_year": 2025,
    })
    assert resp.status_code in (200, 201), f"Unexpected create return status: {resp.status_code} {resp.text}"

    tr_id = resp.json()["id"]
    del_resp = await auth_client2.delete(f"/api/v1/tax-returns/{tr_id}")
    assert del_resp.status_code in (403, 404)


@pytest.mark.asyncio
async def test_cannot_access_other_users_document(auth_client: AsyncClient, auth_client2):
    """User 2 cannot read or download User 1's document."""
    pdf_bytes = (
        b"%PDF-1.4\n1 0 obj\n<< /Title (Isolation Test PDF) >>\nendobj\n"
        b"trailer\n<< /Root 1 0 R >>\n%%EOF\n"
    )
    files = [("files", ("isolation_test.pdf", io.BytesIO(pdf_bytes), "application/pdf"))]

    upload_resp = await auth_client.post("/api/v1/documents/upload", files=files)
    assert upload_resp.status_code in (200, 201, 202), (
        f"Expected successful upload, got {upload_resp.status_code}: {upload_resp.text}"
    )

    payload = upload_resp.json()
    doc_id = payload[0]["id"] if isinstance(payload, list) else payload["id"]

    # User 2 cannot access User 1's document metadata, download link, or content
    resp2 = await auth_client2.get(f"/api/v1/documents/{doc_id}")
    assert resp2.status_code in (403, 404)

    dl_resp2 = await auth_client2.get(f"/api/v1/documents/{doc_id}/download")
    assert dl_resp2.status_code in (403, 404)


@pytest.mark.asyncio
async def test_admin_required_for_admin_endpoints(auth_client: AsyncClient):
    """Non-admin user cannot access admin endpoints."""
    resp = await auth_client.get("/api/v1/admin/users")
    assert resp.status_code in (401, 403)


@pytest.mark.asyncio
async def test_admin_can_access_admin_endpoints(admin_client: AsyncClient):
    """Admin user can access admin endpoints."""
    resp = await admin_client.get("/api/v1/admin/users")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_unauthenticated_cannot_access_protected(client: AsyncClient):
    """No token means no access."""
    for path in ["/api/v1/tax-returns", "/api/v1/documents", "/api/v1/auth/me"]:
        resp = await client.get(path)
        assert resp.status_code == 401, f"Expected 401 for {path}, got {resp.status_code}"


@pytest.mark.asyncio
async def test_filing_exports_require_owner_and_payment(auth_client, auth_client2):
    response = await auth_client.post("/api/v1/tax-returns", json={
        "canton_code": "ZH",
        "municipality_code": "261",
        "municipality_name": "Zürich",
        "tax_year": 2026,
    })
    assert response.status_code == 201, response.text
    export = f"/api/v1/tax-returns/{response.json()['id']}/export"
    for method, filename in [("GET", "pdf"), ("POST", "pdf"), ("GET", "xml"), ("POST", "xml"), ("GET", "dossier")]:
        url = f"{export}/{filename}"
        assert (await auth_client.request(method, url)).status_code == 402
        assert (await auth_client2.request(method, url)).status_code == 404


@pytest.mark.asyncio
async def test_upload_uses_file_contents_and_blocks_failed_scan(auth_client, monkeypatch):
    from app.api.v1 import documents

    url = "/api/v1/documents/upload"
    response = await auth_client.post(url, files=[
        ("files", ("document.pdf", b"Plain text", "application/pdf")),
    ])
    assert response.status_code == 415

    async def scanner_unavailable(_):
        return "unavailable"

    monkeypatch.setattr(documents, "scan_document", scanner_unavailable)
    response = await auth_client.post(url, files=[
        ("files", ("document.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf")),
    ])
    assert response.status_code == 503


@pytest.mark.asyncio
async def test_upload_rejects_size_limit_before_scanning(auth_client, monkeypatch):
    from app.api.v1 import documents

    monkeypatch.setattr(documents.settings, "MAX_UPLOAD_SIZE_MB", 1)

    async def unexpected_scan(_):
        pytest.fail("Oversized upload reached the scanner")

    monkeypatch.setattr(documents, "scan_document", unexpected_scan)
    content = b"%PDF-1.4\n" + b" " * (1024 * 1024)
    response = await auth_client.post("/api/v1/documents/upload", files=[
        ("files", ("oversized.pdf", content, "application/pdf")),
    ])
    assert response.status_code == 413


@pytest.mark.asyncio
async def test_upload_rejects_detected_malware_before_storage(auth_client, monkeypatch):
    from app.api.v1 import documents

    async def scanner_detected_threat(_):
        return "infected"

    async def unexpected_write(*_args):
        pytest.fail("Rejected upload reached storage")

    monkeypatch.setattr(documents, "scan_document", scanner_detected_threat)
    monkeypatch.setattr(documents.storage, "upload_file", unexpected_write)
    response = await auth_client.post("/api/v1/documents/upload", files=[
        ("files", ("document.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf")),
    ])
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_login_and_upload_throttle_repeated_requests(client, auth_client, monkeypatch):
    from app.core.config import settings
    from app.core.rate_limits import limiter

    monkeypatch.setattr(limiter, "enabled", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN", "2/minute")
    monkeypatch.setattr(settings, "RATE_LIMIT_UPLOAD", "2/minute")
    limiter.reset()

    try:
        login_results = [
            (await client.post("/api/v1/auth/login", json={
                "email": "qa-throttle-only@example.ch",
                "password": "SyntheticPassword123!",
            })).status_code
            for _ in range(3)
        ]
        assert login_results == [401, 401, 429]

        upload_results = [
            (await auth_client.post("/api/v1/documents/upload", files={
                "files": ("unsupported.txt", b"Plain text", "text/plain"),
            })).status_code
            for _ in range(3)
        ]
        assert upload_results == [415, 415, 429]
    finally:
        limiter.reset()
