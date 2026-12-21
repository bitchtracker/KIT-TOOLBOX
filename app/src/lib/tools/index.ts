import { videoTools } from "./video";
import { audioTools } from "./audio";
import { imageTools, loadOcrLanguages } from "./images";
import { pdfTools } from "./pdf";
import { fileTools } from "./files";
import { mediaTools2 } from "./media2";
import { docTools } from "./docs";
import { p2bTools } from "./p2b";
import { aiTools } from "./ai";
import TagEditorTool from "../../components/tools/TagEditorTool.svelte";
import TextLinesTool from "../../components/tools/TextLinesTool.svelte";
import ExtractorTool from "../../components/tools/ExtractorTool.svelte";
import NumberBaseTool from "../../components/tools/NumberBaseTool.svelte";
import CronTool from "../../components/tools/CronTool.svelte";
import CidrTool from "../../components/tools/CidrTool.svelte";
import DataConvertTool from "../../components/tools/DataConvertTool.svelte";
import CodeFormatTool from "../../components/tools/CodeFormatTool.svelte";
import ColorToolsTool from "../../components/tools/ColorToolsTool.svelte";
import MetadataTool from "../../components/tools/MetadataTool.svelte";
import SqliteViewerTool from "../../components/tools/SqliteViewerTool.svelte";
import WordCounterTool from "../../components/tools/WordCounterTool.svelte";
import CaseTool from "../../components/tools/CaseTool.svelte";
import JwtTool from "../../components/tools/JwtTool.svelte";
import TimestampTool from "../../components/tools/TimestampTool.svelte";
import DiffTool from "../../components/tools/DiffTool.svelte";
import RegexTool from "../../components/tools/RegexTool.svelte";
import CleanLinksTool from "../../components/tools/CleanLinksTool.svelte";
import UnicodeTool from "../../components/tools/UnicodeTool.svelte";
import LoremTool from "../../components/tools/LoremTool.svelte";
import PasswordTool from "../../components/tools/PasswordTool.svelte";
import CsvJsonTool from "../../components/tools/CsvJsonTool.svelte";
import BatchRenameTool from "../../components/tools/BatchRenameTool.svelte";
import DuplicatesTool from "../../components/tools/DuplicatesTool.svelte";
import OrganizeTool from "../../components/tools/OrganizeTool.svelte";
import PdfOrganizeTool from "../../components/tools/PdfOrganizeTool.svelte";
import PdfCropTool from "../../components/tools/PdfCropTool.svelte";
import PdfSignTool from "../../components/tools/PdfSignTool.svelte";
import PdfFormTool from "../../components/tools/PdfFormTool.svelte";
import PdfRedactTool from "../../components/tools/PdfRedactTool.svelte";
import ImageMarkupTool from "../../components/tools/ImageMarkupTool.svelte";
import BeautifyTool from "../../components/tools/BeautifyTool.svelte";
import ScreenshotTool from "../../components/tools/ScreenshotTool.svelte";
import RecordTool from "../../components/tools/RecordTool.svelte";
import WebPdfTool from "../../components/tools/WebPdfTool.svelte";
import CoordinateTool from "../../components/tools/CoordinateTool.svelte";
import DownloadTool from "../../components/tools/DownloadTool.svelte";
import JsonTool from "../../components/tools/JsonTool.svelte";
import Base64Tool from "../../components/tools/Base64Tool.svelte";
import UrlTool from "../../components/tools/UrlTool.svelte";
import UuidTool from "../../components/tools/UuidTool.svelte";
import QrTool from "../../components/tools/QrTool.svelte";
import SongIdTool from "../../components/tools/SongIdTool.svelte";
import KeepAwakeTool from "../../components/tools/system/KeepAwakeTool.svelte";
import PresentationTool from "../../components/tools/system/PresentationTool.svelte";
import CleanKeyboardTool from "../../components/tools/system/CleanKeyboardTool.svelte";
import DeadPixelTool from "../../components/tools/system/DeadPixelTool.svelte";
import WifiTool from "../../components/tools/system/WifiTool.svelte";
import StorageTool from "../../components/tools/system/StorageTool.svelte";
import DiskSpeedTool from "../../components/tools/system/DiskSpeedTool.svelte";
import NetSpeedTool from "../../components/tools/system/NetSpeedTool.svelte";
import ClipboardTool from "../../components/tools/system/ClipboardTool.svelte";
import StartupTool from "../../components/tools/system/StartupTool.svelte";
import EjectTool from "../../components/tools/system/EjectTool.svelte";
import UninstallTool from "../../components/tools/system/UninstallTool.svelte";
import UnblockTool from "../../components/tools/system/UnblockTool.svelte";
import TweaksTool from "../../components/tools/system/TweaksTool.svelte";
import DisplayTool from "../../components/tools/system/DisplayTool.svelte";
import MouseTool from "../../components/tools/system/MouseTool.svelte";
// Phase 4C
import TimeDateTool from "../../components/tools/converters/TimeDateTool.svelte";
import CurrencyTool from "../../components/tools/converters/CurrencyTool.svelte";
import CryptoTool from "../../components/tools/converters/CryptoTool.svelte";
import UnitTool from "../../components/tools/converters/UnitTool.svelte";
import SpectrogramTool from "../../components/tools/SpectrogramTool.svelte";
import BpmKeyTool from "../../components/tools/BpmKeyTool.svelte";
import PortsTool from "../../components/tools/system/PortsTool.svelte";
import HostsTool from "../../components/tools/system/HostsTool.svelte";
import EnvVarsTool from "../../components/tools/system/EnvVarsTool.svelte";
import SysInfoTool from "../../components/tools/system/SysInfoTool.svelte";
import MockDataTool from "../../components/tools/MockDataTool.svelte";
import { CATEGORIES, type ToolDef } from "../types";
import { fuzzy } from "../search";
export { fuzzy };

const customTools: ToolDef[] = [
  { id: "download-video", name: "Download Video", desc: "Save videos from YouTube, X, TikTok, Instagram and more", cat: "Video", icon: "Download", kind: "custom", component: DownloadTool, keywords: "youtube yt-dlp save link url tiktok twitter instagram vimeo mp3", network: "required", networkNote: "Downloads videos from YouTube and other sites with yt-dlp", aliases: ["youtube downloader", "video downloader", "yt-dlp"] },
  { id: "qr-code", name: "QR Code", desc: "Make QR codes for links, text and Wi-Fi, or read them", cat: "Files", icon: "qr", kind: "custom", component: QrTool, keywords: "qr barcode wifi scan read generate", network: "none", aliases: [] },
  { id: "json-formatter", name: "JSON Formatter", desc: "Pretty-print, minify and validate JSON", cat: "Developer", icon: "braces", kind: "custom", component: JsonTool, keywords: "json pretty minify validate beautify", network: "none", aliases: [] },
  { id: "base64", name: "Base64", desc: "Encode and decode Base64 text and files", cat: "Developer", icon: "convert", kind: "custom", component: Base64Tool, keywords: "base64 encode decode", network: "none", aliases: [] },
  { id: "uuid-generator", name: "UUID Generator", desc: "Make random v4 or time-ordered v7 UUIDs in bulk", cat: "Developer", icon: "key", kind: "custom", component: UuidTool, keywords: "uuid guid id random", network: "none", aliases: [] },
  { id: "url-encode", name: "URL Encode / Decode", desc: "Percent-encode text and inspect query strings", cat: "Developer", icon: "link", kind: "custom", component: UrlTool, keywords: "url encode decode percent query string", network: "none", aliases: [] },
  // Phase 2
  { id: "word-counter", name: "Word Counter", desc: "Count words, characters and sentences, with reading time", cat: "Documents", icon: "words", kind: "custom", component: WordCounterTool, keywords: "count words characters letters sentences reading time essay", network: "none", aliases: [] },
  { id: "case-converter", name: "Case Converter", desc: "UPPER, lower, Title, Sentence, camelCase, snake_case and more", cat: "Documents", icon: "aa", kind: "custom", component: CaseTool, keywords: "uppercase lowercase title case camel snake kebab capitalize", network: "none", aliases: [] },
  { id: "jwt-decoder", name: "JWT Decoder", desc: "Read a JSON Web Token's claims and check its signature", cat: "Developer", icon: "key", kind: "custom", component: JwtTool, keywords: "jwt token decode verify bearer oauth claims exp", network: "none", aliases: [] },
  { id: "timestamp", name: "Timestamp Converter", desc: "Convert Unix timestamps and dates in every format", cat: "Developer", icon: "clock", kind: "custom", component: TimestampTool, keywords: "unix epoch time date iso 8601 utc convert", network: "none", aliases: [] },
  { id: "text-diff", name: "Compare Text", desc: "See exactly what changed between two texts or files", cat: "Developer", icon: "diff", kind: "custom", component: DiffTool, keywords: "diff compare difference text files changes patch", network: "none", aliases: [] },
  { id: "regex-tester", name: "Regex Tester", desc: "Try regular expressions with live matches and replace", cat: "Developer", icon: "regex", kind: "custom", component: RegexTool, keywords: "regex regular expression match test replace pattern", network: "none", aliases: [] },
  { id: "clean-links", name: "Clean Links", desc: "Strip tracking junk (utm, fbclid…) and unwrap redirect links", cat: "Developer", icon: "link", kind: "custom", component: CleanLinksTool, keywords: "tracking utm fbclid gclid privacy url clean redirect amazon", network: "none", aliases: [] },
  { id: "unicode-inspector", name: "Unicode Inspector", desc: "Reveal invisible characters, look-alikes and code points", cat: "Developer", icon: "type", kind: "custom", component: UnicodeTool, keywords: "unicode utf-8 invisible zero width character code point homoglyph emoji", network: "none", aliases: [] },
  { id: "lorem-ipsum", name: "Lorem Ipsum", desc: "Placeholder text in paragraphs, sentences or words", cat: "Developer", icon: "text", kind: "custom", component: LoremTool, keywords: "lorem ipsum placeholder dummy text filler", network: "none", aliases: [] },
  { id: "password-generator", name: "Password Generator", desc: "Strong passwords, passphrases and PINs", cat: "Developer", icon: "shield", kind: "custom", component: PasswordTool, keywords: "password passphrase pin random secure generate diceware", network: "none", aliases: [] },
  { id: "csv-json", name: "CSV ⇄ JSON", desc: "Convert spreadsheets to JSON and back", cat: "Developer", icon: "table", kind: "custom", component: CsvJsonTool, keywords: "csv json convert table spreadsheet excel", network: "none", aliases: [] },
  { id: "batch-rename", name: "Batch Rename", desc: "Rename many files at once with find/replace, numbering and case", cat: "Files", icon: "rename", kind: "custom", component: BatchRenameTool, keywords: "rename files bulk mass numbering replace extension" , acceptsDrop: true , network: "none", aliases: [] },
  { id: "find-duplicates", name: "Find Duplicates", desc: "Find identical files and free up space safely", cat: "Files", icon: "duplicate", kind: "custom", component: DuplicatesTool, keywords: "duplicate files same identical clean space dedupe" , acceptsDrop: true , network: "none", aliases: [] },
  { id: "organize-downloads", name: "Organize Folder", desc: "Sort any messy folder (Downloads, Desktop…) by type, website or month", cat: "Files", icon: "sort", kind: "custom", component: OrganizeTool, keywords: "organize sort tidy downloads folder clean website source" , acceptsDrop: true , network: "none", aliases: [] },
  // Phase 2B: visual editors
  { id: "organize-pdf", name: "Organize PDF", desc: "Reorder, rotate, delete, duplicate and extract pages visually", cat: "PDF", icon: "pages", kind: "custom", component: PdfOrganizeTool, acceptsDrop: true, keywords: "reorder pages sort rearrange extract move delete combine thumbnails", network: "none", aliases: [] },
  { id: "crop-pdf", name: "Crop PDF", desc: "Trim margins or cut pages down to an area", cat: "PDF", icon: "crop", kind: "custom", component: PdfCropTool, acceptsDrop: true, keywords: "crop trim margins whitespace cut area cropbox", network: "none", aliases: [] },
  { id: "sign-pdf", name: "Sign PDF", desc: "Draw, type or import a signature and place it on the page", cat: "PDF", icon: "rename", kind: "custom", component: PdfSignTool, acceptsDrop: true, keywords: "sign signature autograph initials date stamp contract", network: "none", aliases: [] },
  { id: "fill-pdf-form", name: "Fill PDF Form", desc: "Fill in form fields and lock the answers", cat: "PDF", icon: "list", kind: "custom", component: PdfFormTool, acceptsDrop: true, keywords: "form fields fill flatten acroform checkbox", network: "none", aliases: [] },
  { id: "redact-pdf", name: "Redact PDF", desc: "Black out text and areas so they're truly removed", cat: "PDF", icon: "shield", kind: "custom", component: PdfRedactTool, acceptsDrop: true, keywords: "redact black out censor remove hide private gdpr dsgvo anonymize", network: "none", aliases: [] },
  { id: "redact-image", name: "Redact Image", desc: "Censor, pixelate or blur private details", cat: "Images", icon: "shield", kind: "custom", component: ImageMarkupTool, acceptsDrop: true, keywords: "redact blur pixelate censor hide face license plate private", network: "none", aliases: [] },
  { id: "beautify-screenshot", name: "Beautify Screenshot", desc: "Add a background, padding, rounded corners and shadow", cat: "Images", icon: "Images", kind: "custom", component: BeautifyTool, acceptsDrop: true, keywords: "screenshot pretty background frame shadow mockup social share", network: "none", aliases: [] },
  // Phase 2C: capture + web
  { id: "screenshot", name: "Screenshot", desc: "Capture the screen, keep any part of it, annotate existing images or copy", cat: "Images", icon: "Images", kind: "custom", component: ScreenshotTool, acceptsDrop: true, keywords: "screenshot screen capture snip print screen grab annotate", network: "none", aliases: ["annotate", "annotate screenshot", "markup", "annotation"] },
  { id: "record-screen", name: "Record Screen", desc: "Record your screen to MP4, with microphone if you like", cat: "Video", icon: "Video", kind: "custom", component: RecordTool, keywords: "screen recording capture video tutorial screencast obs", network: "none", aliases: [] },
  { id: "record-audio", name: "Record Audio", desc: "Record from your microphone to MP3, M4A, WAV or FLAC", cat: "Audio", icon: "Audio", kind: "custom", component: RecordTool, keywords: "record microphone voice memo dictaphone audio", network: "none", aliases: [] },
  { id: "webpage-to-pdf", name: "Web Page to PDF", desc: "Save any web page or HTML file as a PDF", cat: "Documents", icon: "globe", kind: "custom", component: WebPdfTool, keywords: "web page website url html print pdf save article", network: "optional", networkNote: "Loads live web pages; local HTML files work offline", aliases: ["web to pdf", "url to pdf", "print web page"] },
  // Phase 2b
  { id: "youtube-subtitles", name: "YouTube Subtitles", desc: "Save subtitles or a clean transcript of YouTube (and other) videos", cat: "Video", icon: "text", kind: "custom", component: DownloadTool, keywords: "youtube subtitles captions transcript srt vtt text download auto-generated", network: "required", networkNote: "Downloads subtitles and transcripts from YouTube with yt-dlp", aliases: ["youtube transcript", "yt subtitles", "captions"] },
  { id: "youtube-thumbnail", name: "YouTube Thumbnail", desc: "Save a video's thumbnail picture in full size", cat: "Video", icon: "Images", kind: "custom", component: DownloadTool, keywords: "youtube thumbnail cover picture image download maxres", network: "required", networkNote: "Downloads the thumbnail picture from YouTube", aliases: ["thumbnail downloader", "yt thumbnail"] },
  { id: "song-identifier", name: "Song Identifier", desc: "Find out which song is playing in an audio file or video link (online, via Shazam)", cat: "Audio", icon: "songid", kind: "custom", component: SongIdTool, acceptsDrop: true, keywords: "identify song recognize recognise music shazam what song is this name title artist track lookup fingerprint link url youtube tiktok instagram soundcloud scan mix timestamps", network: "required", networkNote: "Downloads audio from the link and sends fingerprints to Shazam", aliases: ["shazam", "identify song", "what song is this", "song finder", "music finder"] },
  { id: "tag-editor", name: "Tag Editor", desc: "Edit song titles, artists, albums and cover art", cat: "Audio", icon: "music", kind: "custom", component: TagEditorTool, acceptsDrop: true, keywords: "tags id3 metadata mp3 artist album title cover art genre year flac m4a mp3tag", network: "none", aliases: [] },
  { id: "text-lines", name: "Text Lines", desc: "Sort, dedupe, trim, number, join or filter lines of text", cat: "Developer", icon: "list", kind: "custom", component: TextLinesTool, keywords: "lines sort unique dedupe duplicates trim shuffle reverse prefix suffix join split filter replace", network: "none", aliases: [] },
  { id: "extractor", name: "Extractor", desc: "Pull emails, URLs, IPs, phones, dates and more out of any text", cat: "Developer", icon: "search", kind: "custom", component: ExtractorTool, keywords: "extract email url link ip ipv6 phone hashtag mention number date color mac credit card scrape", network: "none", aliases: [] },
  { id: "number-base", name: "Number Base Converter", desc: "Binary, octal, decimal, hex, any base, two's complement, Roman numerals", cat: "Developer", icon: "numbers", kind: "custom", component: NumberBaseTool, keywords: "binary hex octal decimal base radix convert twos complement bits bytes roman ascii utf8", network: "none", aliases: [] },
  { id: "cron-explainer", name: "Cron Explainer", desc: "Turn cron expressions into plain words and show the next runs", cat: "Developer", icon: "clock", kind: "custom", component: CronTool, keywords: "cron crontab schedule job next run explain expression", network: "none", aliases: [] },
  { id: "cidr-calculator", name: "Subnet Calculator", desc: "CIDR, netmask, host range and subnet splitting for IPv4 and IPv6", cat: "Developer", icon: "globe", kind: "custom", component: CidrTool, keywords: "cidr subnet netmask ip ipv4 ipv6 network broadcast wildcard range calculator", network: "none", aliases: [] },
  { id: "data-converter", name: "Data Converter", desc: "Convert between JSON, YAML, XML and TOML", cat: "Developer", icon: "convert", kind: "custom", component: DataConvertTool, keywords: "json yaml yml xml toml convert config transform data serialize", network: "none", aliases: [] },
  { id: "code-formatter", name: "Code Formatter / Minifier", desc: "Beautify or minify JS, TS, JSON, HTML, CSS, XML, YAML, Markdown and SQL", cat: "Developer", icon: "braces", kind: "custom", component: CodeFormatTool, keywords: "format beautify prettify minify uglify prettier terser javascript typescript json html css scss less xml yaml markdown sql indent", network: "none", aliases: [] },
  { id: "color-tools", name: "Color Tools", desc: "Pick colors from the screen, convert them, check contrast, build palettes and gradients", cat: "Developer", icon: "Images", kind: "custom", component: ColorToolsTool, keywords: "color colour hex rgb hsl hwb oklch oklab lab cmyk contrast wcag apca palette tint shade harmony gradient css", network: "none", aliases: ["color picker", "colour picker", "eyedropper", "colour tools"] },
  { id: "exif-viewer", name: "Metadata Viewer & Editor", desc: "Read and edit every EXIF, XMP, IPTC, GPS, ICC, MakerNote and AI-prompt tag with ExifTool", cat: "Images", icon: "info", kind: "custom", component: MetadataTool, acceptsDrop: true, keywords: "exif exiftool metadata edit editor gps location camera lens iptc xmp icc makernotes png text ai prompt stable diffusion parameters photo info heic raw tags viewer privacy remove", network: "none", aliases: [] },
  { id: "sqlite-viewer", name: "SQLite Viewer", desc: "Browse tables, schema and run read-only queries on SQLite database files", cat: "Developer", icon: "table", kind: "custom", component: SqliteViewerTool, acceptsDrop: true, keywords: "sqlite sqlite3 db database sql query table schema viewer browser csv export read-only", network: "none", aliases: [] },
  { id: "coordinate-picker", name: "Coordinate Picker", desc: "Click a map to get coordinates, or look up a place (online)", cat: "Developer", icon: "globe", kind: "custom", component: CoordinateTool, keywords: "gps coordinates latitude longitude map location openstreetmap geocode address", network: "required", networkNote: "Loads map tiles and place search from OpenStreetMap", aliases: ["gps", "map", "latitude longitude"] },
  // Phase 3: Windows system utilities
  { id: "keep-awake", name: "Keep Awake", desc: "Stop the PC and screen from sleeping for a while, or until you switch it off", cat: "System", icon: "clock", kind: "custom", component: KeepAwakeTool, keywords: "keep awake prevent sleep screen off presentation caffeine stay on power", network: "none", aliases: [] },
  { id: "presentation-mode", name: "Presentation Mode", desc: "Keep awake, hide desktop icons and mute notifications while you present", cat: "System", icon: "play", kind: "custom", component: PresentationTool, keywords: "presentation focus do not disturb hide icons mute notifications demo screen share meeting", network: "none", aliases: [] },
  { id: "clean-keyboard", name: "Clean Keyboard", desc: "Lock the keyboard and mouse for a few seconds while you wipe them", cat: "System", icon: "lock", kind: "custom", component: CleanKeyboardTool, keywords: "lock keyboard mouse disable input wipe clean keyboard baby cat lock screen", network: "none", aliases: [] },
  { id: "dead-pixel-test", name: "Dead Pixel Test", desc: "Full-screen solid colours to find dead or stuck pixels, per monitor", cat: "System", icon: "Images", kind: "custom", component: DeadPixelTool, keywords: "dead pixel stuck pixel test monitor screen colour red green blue white black", network: "none", aliases: [] },
  { id: "wifi-passwords", name: "Wi-Fi Passwords + QR", desc: "Show saved Wi-Fi passwords and make a code phones can scan to join", cat: "System", icon: "qr", kind: "custom", component: WifiTool, keywords: "wifi wi-fi password key ssid network qr code share join wlan wireless saved", network: "none", aliases: [] },
  { id: "storage-explorer", name: "Storage Explorer", desc: "See which folders use the most space, drill down and free space", cat: "System", icon: "folder", kind: "custom", component: StorageTool, keywords: "disk space storage treemap sunburst folder size largest biggest clean up drive full free space", network: "none", aliases: [] },
  { id: "disk-speed-test", name: "Disk Speed Test", desc: "Measure a drive's read and write speed, sequential and random", cat: "System", icon: "speed", kind: "custom", component: DiskSpeedTool, keywords: "disk ssd hdd speed benchmark read write iops sequential random mb/s drive performance", network: "none", aliases: [] },
  { id: "network-speed-test", name: "Network Speed Test", desc: "Measure ping, download and upload speed (online, via Cloudflare)", cat: "System", icon: "globe", kind: "custom", component: NetSpeedTool, keywords: "internet speed test bandwidth ping download upload mbps cloudflare online wifi connection", network: "required", networkNote: "Measures ping, download and upload against speed.cloudflare.com", aliases: ["speed test", "internet speed", "ping test"] },
  { id: "clipboard-history", name: "Clipboard History", desc: "Recent copied text and images with search, pin and copy again (local only)", cat: "System", icon: "copy", kind: "custom", component: ClipboardTool, keywords: "clipboard history copy paste text image recent pin clipboard manager", network: "none", aliases: [] },
  { id: "startup-items", name: "Startup Items", desc: "See what starts with Windows and disable or enable it safely", cat: "System", icon: "play", kind: "custom", component: StartupTool, keywords: "startup autorun boot logon run keys startup folder scheduled task disable enable autostart", network: "none", aliases: [] },
  { id: "eject-drives", name: "Eject All Drives", desc: "Safely eject USB sticks, memory cards and external drives", cat: "System", icon: "upload", kind: "custom", component: EjectTool, keywords: "eject usb safely remove external drive remove hardware unplug memory card", network: "none", aliases: [] },
  { id: "uninstall-app", name: "Uninstall App", desc: "List installed programs, start their uninstaller and find leftovers", cat: "System", icon: "x", kind: "custom", component: UninstallTool, keywords: "uninstall remove program app leftover appdata clean up registry software", network: "none", aliases: [] },
  { id: "unblock-file", name: "Unblock Downloaded File", desc: "Remove the “downloaded from the internet” mark and see where files came from", cat: "System", icon: "unlock", kind: "custom", component: UnblockTool, acceptsDrop: true, keywords: "unblock zone identifier mark of the web motw smart screen protected view downloaded blocked", network: "none", aliases: [] },
  { id: "windows-tweaks", name: "Windows Tweaks", desc: "Reversible toggles for file extensions, hidden files, classic menu and more", cat: "System", icon: "Settings", kind: "custom", component: TweaksTool, keywords: "tweaks settings file extensions hidden files classic context menu clock seconds widgets explorer registry", network: "none", aliases: [] },
  { id: "display-control", name: "Display Control (DDC/CI)", desc: "Set the brightness and contrast of external monitors", cat: "System", icon: "monitor", kind: "custom", component: DisplayTool, keywords: "monitor brightness contrast ddc ddc/ci display external screen backlight", network: "none", aliases: [] },
  { id: "mouse-settings", name: "Mouse Settings", desc: "Pointer speed, acceleration, scroll lines and button swap", cat: "System", icon: "Settings", kind: "custom", component: MouseTool, keywords: "mouse pointer speed acceleration enhance precision scroll lines wheel swap buttons left handed", network: "none", aliases: [] },
  // Phase 4C: Converters
  { id: "time-date", name: "Time & Date", desc: "Convert time zones, plan meetings, count days and business days between dates", cat: "Converters", icon: "clock", kind: "custom", component: TimeDateTool, keywords: "time zone timezone convert world clock meeting planner date difference duration add subtract business days working days holidays week number day of year leap year countdown dst", network: "none", aliases: ["timezone converter", "time zone converter", "world clock", "meeting planner", "date calculator", "days between dates", "business days"] },
  { id: "currency-converter", name: "Currency Converter", desc: "Convert currencies with ECB reference rates, calculate with prices and see rate history", cat: "Converters", icon: "currency", kind: "custom", component: CurrencyTool, keywords: "currency exchange rate money convert euro dollar pound yen franc ecb forex fx vat history chart", network: "optional", networkNote: "Downloads daily reference rates from the European Central Bank; works offline with the last saved rates", aliases: ["exchange rates", "forex", "money converter", "fx"] },
  { id: "crypto-converter", name: "Crypto Converter", desc: "Convert Bitcoin, Ethereum and the top coins to currencies and back, with sats, gwei and a price chart", cat: "Converters", icon: "crypto", kind: "custom", component: CryptoTool, keywords: "crypto cryptocurrency bitcoin btc ethereum eth coin token sats satoshi gwei wei price convert exchange rate chart market solana dogecoin tether usdt", network: "optional", networkNote: "Downloads live prices from CoinGecko's public API; works offline with the last saved prices", aliases: ["bitcoin", "btc", "eth", "crypto", "coin", "sats to usd", "bitcoin price"] },
  { id: "unit-converter", name: "Unit Converter", desc: "Length, weight, temperature, data size, speed, cooking and many more units", cat: "Converters", icon: "ruler", kind: "custom", component: UnitTool, keywords: "unit convert length distance area volume mass weight temperature speed time data size kb kib bytes bits rate energy power pressure fuel economy mpg angle frequency cooking cups tablespoons typography px pt em rem metric imperial", network: "none", aliases: ["units", "measurement converter", "metric converter", "kb to mb"] },
  // Phase 4C: Audio
  { id: "spectrogram", name: "Spectrogram & Waveform", desc: "See an audio file's waveform and spectrogram, measure peak, RMS and loudness, export PNG", cat: "Audio", icon: "spectrum", kind: "custom", component: SpectrogramTool, acceptsDrop: true, keywords: "spectrogram waveform spectrum frequency fft analyzer audio visualize peak rms lufs loudness clipping stereo mid side png export", network: "none", aliases: ["waveform", "spectrum analyzer", "audio analyzer", "frequency analyzer"] },
  { id: "bpm-key", name: "BPM & Key Finder", desc: "Detect the tempo and musical key of tracks (with Camelot codes), in batches, and tag them", cat: "Audio", icon: "metronome", kind: "custom", component: BpmKeyTool, acceptsDrop: true, keywords: "bpm tempo key musical key camelot dj detect beats per minute tap tempo harmonic mixing tbpm tkey tag batch csv", network: "none", aliases: ["bpm detector", "key finder", "tempo finder", "tap tempo", "camelot"] },
  // Phase 4C: System
  { id: "ports-processes", name: "Ports & Processes", desc: "See which program uses a port, with addresses, PIDs and paths, and close it", cat: "System", icon: "plug", kind: "custom", component: PortsTool, keywords: "port process pid netstat listening tcp udp what is using port 3000 8080 kill end task connection socket localhost", network: "none", aliases: ["netstat", "what is using port", "port finder", "kill process"] },
  { id: "hosts-editor", name: "Hosts File Editor", desc: "Edit the Windows hosts file safely, with validation, backups and DNS flush", cat: "System", icon: "globe", kind: "custom", component: HostsTool, keywords: "hosts file etc hosts block site redirect domain localhost dns flush 127.0.0.1 0.0.0.0", network: "none", aliases: ["hosts file", "etc hosts", "block website"] },
  { id: "env-vars", name: "Environment Variables", desc: "Edit user and system environment variables and PATH, with backups and undo", cat: "System", icon: "list", kind: "custom", component: EnvVarsTool, keywords: "environment variables env path setx user system edit path editor java_home variable", network: "none", aliases: ["path editor", "env editor", "environment", "path variable"] },
  { id: "system-info", name: "System Info Report", desc: "Windows, CPU, GPU, RAM, drives and displays in one report, ready for a support ticket", cat: "System", icon: "cpu", kind: "custom", component: SysInfoTool, keywords: "system information specs hardware cpu gpu ram memory motherboard bios uefi tpm secure boot drives smart display windows version build report support", network: "none", aliases: ["system information", "specs", "pc info", "hardware info", "msinfo"] },
  // Phase 4C: Developer
  { id: "mock-data", name: "Mock Data Generator", desc: "Generate realistic fake data (names, addresses, IBANs, dates…) as CSV, JSON, SQL or Excel", cat: "Developer", icon: "dice", kind: "custom", component: MockDataTool, keywords: "mock fake data generator test data faker names emails addresses iban uuid csv json jsonl sql insert excel seed rows schema", network: "none", aliases: ["fake data", "faker", "test data", "dummy data"] },
];

const ALL: ToolDef[] = [...videoTools, ...mediaTools2.filter((t) => t.cat === "Video"), ...audioTools, ...imageTools, ...mediaTools2.filter((t) => t.cat !== "Video"), ...pdfTools, ...docTools, ...fileTools, ...p2bTools, ...customTools, ...aiTools];
// group by category (stable: keeps the order inside each category)
export const TOOLS: ToolDef[] = ALL.map((t, i) => [t, i] as const)
  .sort((a, b) => CATEGORIES.indexOf(a[0].cat) - CATEGORIES.indexOf(b[0].cat) || a[1] - b[1])
  .map(([t]) => t);
export const toolById = (id: string) => TOOLS.find((t) => t.id === id);

/** Tools that accept at least one of the given file extensions. */
export function toolsForExtensions(exts: string[]) {
  const set = new Set(exts.map((e) => e.toLowerCase()));
  return TOOLS.filter((t) => t.kind === "file" && t.accept && !t.accept.includes("*") && t.accept.some((a) => set.has(a)));
}

export async function initTools() {
  await loadOcrLanguages();
}
