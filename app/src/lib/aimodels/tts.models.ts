// Text to Speech downloads: the Piper engine (Windows build) and Piper voices from huggingface.co/rhasspy/piper-voices.
// Voices are pinned to one repository commit. Only voices whose dataset licence allows commercial use are listed;
// each voice's licence was read from its MODEL_CARD. Voices with "See URL"/research/non-commercial terms are left out
// (en_US lessac = Blizzard 2013 research licence, ryan/hfc_* = CC BY-NC-SA, en_GB alan = all rights reserved).
import type { LicenseNote, ModelDef } from "../aimodels";

const PIPER_ZIP = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";
const COMMIT = "c6f97394e50f7b497d4c739188a49a0f1b532767";
const HF = `https://huggingface.co/rhasspy/piper-voices/resolve/${COMMIT}/`;

export const PIPER_ENGINE_ID = "piper-engine";
/** path of the executable inside the engine folder */
export const PIPER_EXE = "piper/piper.exe";

export interface PiperVoice {
  /** model id in the catalog */
  id: string;
  /** file base name, e.g. en_US-ljspeech-medium */
  file: string;
  name: string;
  /** BCP-47 language tag */
  lang: string;
  language: string;
}

interface Row { dir: string; file: string; name: string; lang: string; language: string; bytes: number; onnx: string; json: string; jsonBytes: number; license: string; licenseUrl: string }

const ROWS: Row[] = [
  { dir: "en/en_US/ljspeech/medium", file: "en_US-ljspeech-medium", name: "LJSpeech (female)", lang: "en-US", language: "English (US)", bytes: 63_531_379, onnx: "6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22", json: "141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860", jsonBytes: 4972, license: "Public domain (LJ Speech dataset)", licenseUrl: "https://keithito.com/LJ-Speech-Dataset/" },
  { dir: "en/en_US/kathleen/low", file: "en_US-kathleen-low", name: "Kathleen (female, compact)", lang: "en-US", language: "English (US)", bytes: 63_104_526, onnx: "87adf17f5326bc0782282147a8b9788406236245f0f9b0e68dacb651bc1de8b6", json: "39ebab88416edce0f63781754651788620cb97b9bb73ddf3c01f28e29a648feb", jsonBytes: 4169, license: "CC0 1.0 (rhasspy/dataset-voice-kathleen)", licenseUrl: "https://github.com/rhasspy/dataset-voice-kathleen" },
  { dir: "en/en_GB/cori/medium", file: "en_GB-cori-medium", name: "Cori (female)", lang: "en-GB", language: "English (UK)", bytes: 63_221_984, onnx: "2e0a55e140de672aa19b182602b407607bd2e6c35fc6020c0b1516053c02e995", json: "7204f5ead17759278419129290e51ebb414f09f7ac6cd0e567532592956bbbac", jsonBytes: 6354, license: "CC BY 4.0 (Hi-Fi Multi-Speaker English TTS Dataset, NVIDIA; voice of Cori Samuel / LibriVox)", licenseUrl: "https://www.openslr.org/109/" },
  { dir: "de/de_DE/thorsten/medium", file: "de_DE-thorsten-medium", name: "Thorsten (male)", lang: "de-DE", language: "German", bytes: 63_221_984, onnx: "fd270eb3d1ebf91d763f8a0f949b1b1bebdfefaea18c3aaf8577dd34536e064f", json: "e5bb7410dcbbcc0be6f4544f6bc66612b315ab5cb3099ec44bb46d860bc7cca9", jsonBytes: 6455, license: "CC0 1.0 (Thorsten-Voice dataset)", licenseUrl: "https://huggingface.co/rhasspy/piper-voices/blob/main/de/de_DE/thorsten/medium/MODEL_CARD" },
  { dir: "fr/fr_FR/siwis/medium", file: "fr_FR-siwis-medium", name: "Siwis (female)", lang: "fr-FR", language: "French", bytes: 63_221_984, onnx: "b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef", json: "3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43", jsonBytes: 6369, license: "CC BY 4.0 (SIWIS dataset)", licenseUrl: "https://huggingface.co/rhasspy/piper-voices/blob/main/fr/fr_FR/siwis/medium/MODEL_CARD" },
  { dir: "es/es_ES/davefx/medium", file: "es_ES-davefx-medium", name: "DaveFX (male)", lang: "es-ES", language: "Spanish", bytes: 63_221_984, onnx: "d2c9224e122321aac3c33343957fff4d0f465226cb74c66b0f520ca3f8c0dd07", json: "7d82d069eccca0f87963bd23c33166fe1ef6d24a6b231543931bfe692397f256", jsonBytes: 6175, license: "CC0 1.0 (OHF-Voice voice-datasets)", licenseUrl: "https://github.com/OHF-Voice/voice-datasets" },
  { dir: "it/it_IT/paola/medium", file: "it_IT-paola-medium", name: "Paola (female)", lang: "it-IT", language: "Italian", bytes: 63_221_984, onnx: "f9b8658aa8c01f8280aa88488f6e7643a639b6225a81514c40440a01f6364a20", json: "10e46e8534dd2d4051f1534ba6542f189f854454acea44a6d45ff464a83260fa", jsonBytes: 6114, license: "CC0 1.0 (OHF-Voice voice-datasets)", licenseUrl: "https://github.com/OHF-Voice/voice-datasets" },
  { dir: "pt/pt_BR/faber/medium", file: "pt_BR-faber-medium", name: "Faber (male)", lang: "pt-BR", language: "Portuguese (Brazil)", bytes: 63_221_984, onnx: "75e913eb463db0b6ac7ddf68d3e4c9ac19ace36dc3b710a81039b448352b8ffc", json: "6b6801319e5a70aa4d75c63343515f55d1cd671ecd1ac511586bc16216812261", jsonBytes: 6257, license: "CC0 1.0 (OHF-Voice voice-datasets)", licenseUrl: "https://github.com/OHF-Voice/voice-datasets" },
];

export const piperVoices: PiperVoice[] = ROWS.map((r) => ({ id: `piper-voice-${r.file}`, file: r.file, name: r.name, lang: r.lang, language: r.language }));

export const models: ModelDef[] = [
  {
    id: PIPER_ENGINE_ID,
    name: "Piper (local text-to-speech engine)",
    task: "tts",
    bytes: 22_477_236,
    license: "MIT (Piper). The zip also contains eSpeak NG (GPL-3.0) and ONNX Runtime (MIT); they run as a separate program and are not linked into Kit.",
    licenseUrl: "https://github.com/rhasspy/piper/blob/master/LICENSE.md",
    commercialOk: true,
    files: [{ name: "piper_windows_amd64.zip", url: PIPER_ZIP, sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea", unzip: true }],
    note: "Piper release 2023.11.14-2. Needs a voice as well (downloaded separately).",
  },
  ...ROWS.map<ModelDef>((r) => ({
    id: `piper-voice-${r.file}`,
    name: `Piper voice: ${r.language}, ${r.name}`,
    task: "tts",
    bytes: r.bytes + r.jsonBytes,
    license: `${r.license}. Piper voices come from huggingface.co/rhasspy/piper-voices.`,
    licenseUrl: r.licenseUrl,
    commercialOk: true,
    files: [
      { name: `${r.file}.onnx`, url: `${HF}${r.dir}/${r.file}.onnx`, sha256: r.onnx },
      { name: `${r.file}.onnx.json`, url: `${HF}${r.dir}/${r.file}.onnx.json`, sha256: r.json },
    ],
  })),
];

export const licenses: LicenseNote[] = [
  { id: "piper", title: "Piper (text to speech)", text: "Piper by Michael Hansen / Open Home Foundation (MIT), Windows build with eSpeak NG (GPL-3.0, separate program) and ONNX Runtime (MIT). Downloaded on first use from github.com/rhasspy/piper." },
  { id: "piper-voices", title: "Piper voices", text: "Voices from huggingface.co/rhasspy/piper-voices (repository card: MIT). Each voice keeps its dataset's licence: LJ Speech (public domain), Kathleen, Thorsten, DaveFX, Paola and Faber (CC0), Cori, Siwis (CC BY 4.0: attribution to the dataset authors). Voices with non-commercial or research-only licences are not offered." },
];
