# Phase 2B fixtures: fillable form, rotated-page PDF, PDF with personal data for redaction.
# Run: python scripts/make-fixtures-p2b.py
import pathlib, fitz

P2 = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "phase2 & more"
P2.mkdir(parents=True, exist_ok=True)

# fillable form
doc = fitz.open(); page = doc.new_page(width=595, height=842)
page.insert_text((50, 60), "Anmeldung (Formular)", fontsize=18)
def widget(kind, name, rect, **kw):
    w = fitz.Widget(); w.field_type = kind; w.field_name = name; w.rect = fitz.Rect(*rect)
    for k, v in kw.items(): setattr(w, k, v)
    page.add_widget(w)
page.insert_text((50, 110), "Vorname"); widget(fitz.PDF_WIDGET_TYPE_TEXT, "Vorname", (150, 95, 400, 115))
page.insert_text((50, 150), "Nachname"); widget(fitz.PDF_WIDGET_TYPE_TEXT, "Nachname", (150, 135, 400, 155))
page.insert_text((50, 190), "Land"); widget(fitz.PDF_WIDGET_TYPE_COMBOBOX, "Land", (150, 175, 400, 195), choice_values=["Deutschland", "Österreich", "Schweiz"])
page.insert_text((50, 230), "Einverstanden"); widget(fitz.PDF_WIDGET_TYPE_CHECKBOX, "Einverstanden", (150, 215, 165, 230))
doc.save(P2 / "Anmeldung – Formular.pdf")

# personal data, two pages
doc = fitz.open()
p1 = doc.new_page(width=595, height=842)
p1.insert_text((50, 80), "Rechnung an Anna Müller", fontsize=14)
p1.insert_text((50, 110), "Kontakt: anna.mueller@example.com, Tel. +49 170 1234567", fontsize=11)
p1.insert_text((50, 140), "IBAN DE89 3704 0044 0532 0130 00", fontsize=11)
p1.insert_text((50, 170), "Betrag: 120,00 EUR", fontsize=11)
p2 = doc.new_page(width=595, height=842)
p2.insert_text((50, 80), "Seite zwei bleibt unverändert", fontsize=14)
doc.set_metadata({"author": "Anna Müller", "title": "Geheime Rechnung"})
doc.save(P2 / "Rechnung (privat).pdf")

# rotated page: page 2 has /Rotate 90
doc = fitz.open()
for i in range(3):
    p = doc.new_page(width=595, height=842)
    p.insert_text((50, 80), f"Page {i + 1} top-left", fontsize=20)
    p.draw_rect(fitz.Rect(40, 40, 555, 802), color=(0, 0, 1), width=2)
doc[1].set_rotation(90)
doc.save(P2 / "rotated & more.pdf")
print("ok")
