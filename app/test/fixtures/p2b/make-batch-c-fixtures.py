# Fixtures for batch-c unit tests (EXIF viewer + SQLite viewer).
import pathlib, sqlite3, os
from PIL import Image
from PIL.TiffImagePlugin import IFDRational as R

# Run: python test/fixtures/p2b/make-batch-c-fixtures.py  (writes next to this script)
OUT = pathlib.Path(__file__).resolve().parent
OUT.mkdir(parents=True, exist_ok=True)

img = Image.new("RGB", (64, 48), (120, 160, 200))
ex = Image.Exif()
ex[0x010F] = "Canon"            # Make
ex[0x0110] = "Canon EOS R6"     # Model
ex[0x0112] = 6                  # Orientation: rotate 90 CW
ex[0x0131] = "Kit Test 1.0"     # Software
ex[0x0132] = "2024:05:17 14:23:05"
ex[0x013B] = "Anna Mueller"      # Artist
exif = ex.get_ifd(0x8769)
exif[0x829A] = R(1, 250)        # ExposureTime
exif[0x829D] = R(28, 10)        # FNumber
exif[0x8827] = 400              # ISO
exif[0x9003] = "2024:05:17 14:23:05"  # DateTimeOriginal
exif[0x9004] = "2024:05:17 14:23:05"
exif[0x920A] = R(50, 1)         # FocalLength
exif[0xA405] = 75               # FocalLengthIn35mmFilm
exif[0x9209] = 16               # Flash: off, did not fire
exif[0xA001] = 1                # ColorSpace sRGB
exif[0xA002] = 64
exif[0xA003] = 48
exif[0xA430] = "Anna Mueller"    # CameraOwnerName
exif[0xA431] = "123456789012"   # BodySerialNumber
exif[0xA434] = "RF24-105mm F4 L IS USM"  # LensModel
gps = ex.get_ifd(0x8825)
gps[0] = b"\x02\x03\x00\x00"
gps[1] = "N"
gps[2] = (R(52, 1), R(31, 1), R(1236, 100))   # 52°31'12.36"N
gps[3] = "E"
gps[4] = (R(13, 1), R(24, 1), R(3780, 100))   # 13°24'37.8"E
gps[5] = b"\x00"
gps[6] = R(345, 10)                            # 34.5 m
XMP = b'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4" xmp:CreatorTool="Kit Test"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
img.save(OUT / "Urlaub Berlin [exif].jpg", "JPEG", exif=ex.tobytes(), quality=85, xmp=XMP)

# plain image without metadata
Image.new("RGB", (32, 32), (10, 20, 30)).save(OUT / "plain.png")

# SQLite db
db = OUT / "Kunden & Bestellungen.sqlite"
if db.exists(): db.unlink()
c = sqlite3.connect(db)
c.executescript(r'''
PRAGMA user_version = 7;
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT, avatar BLOB, score REAL);
CREATE TABLE "order items" (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), "item ""name""" TEXT, qty INTEGER, price REAL);
CREATE INDEX idx_items_customer ON "order items"(customer_id);
CREATE VIEW big_spenders AS SELECT c.name, SUM(o.qty*o.price) AS total FROM customers c JOIN "order items" o ON o.customer_id=c.id GROUP BY c.id HAVING total > 500;
CREATE TRIGGER trg_noop AFTER INSERT ON customers BEGIN SELECT 1; END;
''')
cities = ["Berlin", "München", "Zürich", "東京", None, "Köln"]
rows = []
for i in range(1, 1201):
    name = ["Anna Müller", "Jürgen Groß", "Zoë 🎉", "李雷", "O'Brien, \"Pat\""][i % 5] + f" {i}"
    avatar = bytes([i % 256, 0xFF, 0x00, 0xAB]) * 4 if i % 3 == 0 else None
    rows.append((i, name, cities[i % 6], avatar, None if i % 7 == 0 else i * 1.5))
c.executemany("INSERT INTO customers VALUES (?,?,?,?,?)", rows)
c.executemany('INSERT INTO "order items"(customer_id, "item ""name""", qty, price) VALUES (?,?,?,?)',
              [((i % 1200) + 1, f"Artikel {i}", i % 5 + 1, (i % 50) * 3.25) for i in range(1, 1501)])
c.commit(); c.close()

# not a SQLite db
(OUT / "not-a-db.db").write_bytes(b"This is just text, definitely not SQLite\n" * 10)
print("ok", sorted(os.listdir(OUT)))

# WAL-mode db with pending changes in the -wal file (copied while the connection is open)
import shutil, tempfile
tmp = pathlib.Path(tempfile.mkdtemp())
w = sqlite3.connect(tmp / "w.db")
w.execute("PRAGMA journal_mode=WAL"); w.execute("PRAGMA wal_autocheckpoint=0")
w.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, txt TEXT)")
w.execute("INSERT INTO notes(txt) VALUES ('committed before checkpoint')"); w.commit()
w.execute("PRAGMA wal_checkpoint(TRUNCATE)")
w.execute("INSERT INTO notes(txt) VALUES ('only in the wal file')"); w.commit()
for suffix in ("", "-wal"):
    shutil.copyfile(tmp / ("w.db" + suffix), OUT / ("wal-mode.db" + suffix))
w.close(); shutil.rmtree(tmp, ignore_errors=True)
print("wal ok", sorted(os.listdir(OUT)))
