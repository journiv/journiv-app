import gc
import sys
import weakref
from types import SimpleNamespace

from app.services.pdf_service import PDFService


def test_generate_pdf_frees_the_rendered_document(monkeypatch):
    """Rendered documents hold whole font files, so they must not pile up."""
    documents = []

    class Document:
        def __init__(self):
            self.cycle = self

    class HTML:
        def __init__(self, **kwargs):
            pass

        def write_pdf(self):
            documents.append(weakref.ref(Document()))
            return b"%PDF-"

    monkeypatch.setitem(sys.modules, "weasyprint", SimpleNamespace(HTML=HTML))

    gc.disable()
    try:
        pdf = PDFService().generate_pdf(
            title="Trip", delta_content={"ops": [{"insert": "旅行\n"}]}
        )
        assert pdf == b"%PDF-"
        assert documents[0]() is None
    finally:
        gc.enable()
