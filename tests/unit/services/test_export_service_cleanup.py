import os
import time
from unittest.mock import MagicMock

from app.services import export_service as export_service_module
from app.services.export_service import ExportService, cap_warnings


def test_cleanup_expires_journiv_and_vault_archives(tmp_path, monkeypatch):
    monkeypatch.setattr(export_service_module.settings, "export_dir", str(tmp_path))
    monkeypatch.setattr(export_service_module.settings, "export_cleanup_days", 1)
    old = time.time() - 3 * 86400
    names = ["journiv_export_a.zip", "journiv_markdown_vault_b.zip", "unrelated.zip"]
    for name in names:
        path = tmp_path / name
        path.write_bytes(b"x")
        os.utime(path, (old, old))
    fresh = tmp_path / "journiv_markdown_vault_fresh.zip"
    fresh.write_bytes(b"x")

    removed = ExportService(MagicMock()).cleanup_old_exports()

    assert removed == 2
    assert sorted(p.name for p in tmp_path.iterdir()) == ["journiv_markdown_vault_fresh.zip", "unrelated.zip"]


def test_cap_warnings_keeps_the_first_ones_and_counts_the_rest():
    assert cap_warnings(["a", "b"], limit=3) == ["a", "b"]
    capped = cap_warnings([str(i) for i in range(10)], limit=3)
    assert capped[:3] == ["0", "1", "2"]
    assert capped[3] == "…and 7 more warnings like these."
