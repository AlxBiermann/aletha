from fastapi.testclient import TestClient

from reference_app.web import app


def test_static_mount_leaves_health_reachable_and_source_private() -> None:
    with TestClient(app) as client:
        assert "<title>Aletha reference app</title>" in client.get("/").text
        response = client.get("/api/health")
        assert response.status_code == 200
        assert response.json() == {"ok": True}
        assert client.get("/web.py").status_code == 404
