# Creates the Phase 2 test fixtures (realistic names with spaces, umlauts, & and brackets).
# Run: python scripts/make-fixtures-p2.py
import os, zipfile, pathlib
from docx import Document
from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches

FX = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures"
P2 = FX / "phase2 & more"
P2.mkdir(parents=True, exist_ok=True)

# subtitles (UTF-8 with umlauts)
(P2 / "Untertitel – Grüße [de].srt").write_text(
    "1\n00:00:00,500 --> 00:00:02,000\nHallo Welt – Grüße!\n\n2\n00:00:02,200 --> 00:00:04,500\nZweite Zeile, ÄÖÜ ß\n", encoding="utf-8")

# Word / Excel / PowerPoint
d = Document(); d.add_heading("Bericht Q4", 0); d.add_paragraph("Kit Office conversion test. Umsatz & Gewinn: Grüße.")
d.save(P2 / "Bericht Q4 (final).docx")
wb = Workbook(); ws = wb.active; ws.title = "Zahlen"
ws.append(["Name", "Menge", "Preis"]); ws.append(["Äpfel", 3, 1.5]); ws.append(["Birnen", 5, 2.25])
wb.save(P2 / "Zahlen & Daten.xlsx")
pr = Presentation(); s = pr.slides.add_slide(pr.slide_layouts[1]); s.shapes.title.text = "Präsentation"; s.placeholders[1].text = "Kit slide test"
pr.slides.add_slide(pr.slide_layouts[5]).shapes.title.text = "Folie 2"
pr.save(P2 / "Präsentation 2026.pptx")

# archive with nested folders and special names
with zipfile.ZipFile(P2 / "Fotos & Dokumente.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("Urlaub 2026/notiz ä.txt", "Hallo aus dem Urlaub\n")
    z.writestr("Urlaub 2026/sub dir/data.csv", "a,b\n1,2\n")
    z.writestr("readme.txt", "top level\n")

# folders for batch rename / duplicates / organize (recreated by the tests themselves)
print("fixtures written to", P2)
for p in sorted(P2.iterdir()):
    print(f"  {p.name}  {p.stat().st_size} B")
