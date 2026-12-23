// Unit tests: metadata editor location tags (AUD-071) and the "Open" guard for runnable files (AUD-090).
// Run: node scripts/unit/rustfs.test.ts
import { lockedTag, validateChange } from "../../src/lib/exiftoolview.ts";
import { isRunnableFile } from "../../src/lib/openguard.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };

// AUD-071: tags that rename/move/link the original are refused, whatever the spelling
for (const t of ["System:FileName", "File:Directory", "FileName", "filename", "System:Directory", "File:System:FileName", "XMP:FileName", "System:HardLink", "System:SymLink", "System:TestName", "ExifTool:Warning", "Composite:Aperture", "File:FileSize", "System:FileAttributes"]) {
  ok(lockedTag(t) !== null, `${t} must be locked`);
  ok(validateChange(t, "x.jpg", false) !== null, `${t} must not validate`);
}
// ... while the legitimate writes still pass
for (const t of ["XMP-dc:Title", "IFD0:Artist", "System:FileModifyDate", "File:FileCreateDate", "File:Comment", "Comment", "IPTC:Keywords", "GPS:GPSLatitude"]) {
  ok(lockedTag(t) === null, `${t} must stay writable`);
}
ok(validateChange("System:FileModifyDate", "2024:07:15 18:30:00", false) === null, "file date stays editable");
ok(validateChange("IFD0:Artist", "Jane", false) === null, "ordinary tag validates");

// AUD-090: programs and scripts never get an Open button
for (const f of ["C:\\x\\a.exe", "b.BAT", "c.ps1", "D:/d.lnk", "e.js", "f.msi", "g.hta", "h.vbs", "i.cmd", "j.exe.", "k.scr ", "l.docm", "m.Url"]) ok(isRunnableFile(f), `${f} is runnable`);
for (const f of ["a.txt", "b.pdf", "c.png", "noext", "d.exe.txt", "C:\\x.exe\\folder", "report.zip", "song.mp3"]) ok(!isRunnableFile(f), `${f} is not runnable`);

if (fails) { console.log(`${fails}/${n} FAILED`); process.exit(1); }
console.log(`ok ${n}`);
