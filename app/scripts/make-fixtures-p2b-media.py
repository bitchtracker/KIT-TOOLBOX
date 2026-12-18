"""Phase 2b media fixtures -> test/fixtures/p2b media/ (names with spaces/umlauts on purpose)."""
import os, random, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FX = ROOT / "test" / "fixtures"
D = FX / "p2b media"
D.mkdir(parents=True, exist_ok=True)
FF = str(ROOT / "src-tauri" / "bin" / "ffmpeg.exe")

def ff(*args):
    subprocess.run([FF, "-v", "error", "-y", *args], check=True)

# shaky clip: a test pattern panned by a random jitter
ff("-f", "lavfi", "-i", "testsrc2=size=704x424:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=330:duration=6",
   "-vf", "crop=640:360:32+14*sin(n*1.9)*cos(n*0.7):32+14*sin(n*2.3+1)*cos(n*0.5)", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(D / "Wackel Video (shaky).mp4"))

# animated GIF (2 s, 12 fps) and an animated WebP
ff("-f", "lavfi", "-i", "testsrc=size=320x240:rate=12:duration=2", "-vf", "split[a][b];[a]palettegen[p];[b][p]paletteuse", "-loop", "0", str(D / "Animation – Test.gif"))

# subtitles: SRT in Windows-1252 (as old subtitle sites deliver), VTT, ASS
srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nGrüße aus Köln!\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n<i>Zweite Zeile</i>\r\n\r\n"
(D / "Film (1999) [de].srt").write_bytes(srt.encode("cp1252"))
(D / "talk.en.vtt").write_text("WEBVTT\n\nNOTE comment\n\n00:01.000 --> 00:02.000 align:start\nHello there\n\n00:00:03.500 --> 00:00:05.000\nSecond <b>line</b>\n", encoding="utf-8")
(D / "Anime Folge 1.ass").write_text("""[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}Oben, mit Komma
Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Zweite Zeile
""", encoding="utf-8")

# SVG with a viewBox only (no width/height) and a unicode title
(D / "Logo – Grüße.svg").write_text("""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><title>Grüße</title>
<rect x="5" y="5" width="190" height="90" rx="18" fill="#2f9e74"/><circle cx="50" cy="50" r="28" fill="#fff"/>
<text x="95" y="62" font-family="Arial" font-size="32" fill="#fff">Kit</text></svg>""", encoding="utf-8")

# logo for tracing / icons: flat shapes, 600x400 with transparency
from PIL import Image, ImageDraw
im = Image.new("RGBA", (600, 400), (0, 0, 0, 0))
dr = ImageDraw.Draw(im)
dr.rounded_rectangle((20, 20, 580, 380), 60, fill=(32, 120, 200, 255))
dr.ellipse((80, 100, 280, 300), fill=(255, 210, 40, 255))
dr.polygon([(340, 300), (440, 100), (540, 300)], fill=(240, 240, 240, 255))
im.save(D / "flat logo.png")

# PDF with embedded images (one JPEG, one PNG with alpha, one tiny icon) + metadata
import fitz
doc = fitz.open()
pg = doc.new_page()
pg.insert_text((72, 72), "Images inside: JPEG, PNG, tiny icon", fontsize=14)
pg.insert_image(fitz.Rect(72, 100, 372, 325), filename=str(FX / "photo-rotated.jpg"))
pg.insert_image(fitz.Rect(72, 340, 272, 490), filename=str(FX / "logo-alpha.png"))
Image.new("RGB", (12, 12), (255, 0, 0)).save(D / "_tiny.png")
pg.insert_image(fitz.Rect(400, 100, 412, 112), filename=str(D / "_tiny.png"))
pg2 = doc.new_page()
pg2.insert_image(fitz.Rect(72, 72, 372, 297), filename=str(D / "flat logo.png"))
doc.set_metadata({"author": "Max Mustermann", "title": "Geheimer Bericht", "creator": "Kit Fixture", "producer": "PyMuPDF"})
doc.save(D / "Bilder & Metadaten.pdf")
os.remove(D / "_tiny.png")

# damaged PDF: valid objects, but the xref table offsets are garbage
data = (FX / "doc.pdf").read_bytes()
i = data.rfind(b"startxref")
damaged = data[:i] + b"startxref\n999999\n%%EOF\n" if i > 0 else data + b"garbage"
(D / "kaputt (damaged).pdf").write_bytes(damaged)

# workbook with two sheets, umlauts and numbers
import openpyxl
wb = openpyxl.Workbook()
ws = wb.active; ws.title = "Obst"
for r in [["Name", "Menge", "Preis"], ["Äpfel", 3, 1.5], ["Birnen", 7, 2.25]]: ws.append(r)
ws2 = wb.create_sheet("Gemüse")
for r in [["Name", "kg"], ["Möhren", 1.2], ["Lauch", 0.5]]: ws2.append(r)
wb.save(D / "Einkauf 2 Blätter.xlsx")
(D / "kontakte.json").write_text('[{"name":"Anna Müller","age":31,"address":{"city":"Köln"}},{"name":"Ben","age":null,"address":{"city":"Bonn"}}]', encoding="utf-8")

# file type detection: a PNG disguised as .jpg, a DOCX disguised as .bin, a text file without extension
shutil.copy(FX / "logo-alpha.png", D / "really a png.jpg")
shutil.copy(FX / "phase2 & more" / "Bericht Q4 (final).docx", D / "mystery file.bin")
(D / "README").write_text("just some plain text\n", encoding="utf-8")

# big binary for split/join (3.5 MB, deterministic)
rnd = random.Random(42)
(D / "big file (3.5 MB).bin").write_bytes(bytes(rnd.getrandbits(8) for _ in range(3_670_016)))

# tagged MP3 with a cover for the tag editor
ff("-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-i", str(FX / "pic.webp"), "-map", "0:a", "-map", "1:v",
   "-c:a", "libmp3lame", "-b:a", "128k", "-c:v", "mjpeg", "-disposition:v:0", "attached_pic", "-id3v2_version", "3",
   "-metadata", "title=Alter Titel", "-metadata", "artist=Künstler A", "-metadata", "album=Album X", "-metadata", "date=2001",
   str(D / "Song – Künstler A.mp3"))
ff("-f", "lavfi", "-i", "sine=frequency=660:duration=3", "-c:a", "flac", "-metadata", "title=Zweiter", "-metadata", "artist=Künstler B",
   str(D / "zweiter song.flac"))
print("fixtures in", D)
for p in sorted(D.iterdir()): print(f"  {p.stat().st_size:>9}  {p.name}")
