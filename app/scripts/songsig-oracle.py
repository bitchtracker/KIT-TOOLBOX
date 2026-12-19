# Reference oracle for scripts/unit/songid.test.ts (not used by the app).
#
# Produces test/fixtures/song-id/sig-reference.sig from sig-input-4s.s16le with an independent
# implementation: ShazamIO 0.4.0.1's pure-Python algorithm.py (MIT licence, https://github.com/dotX12/ShazamIO),
# patched for two bugs in that release so it follows the documented format:
#   * the 3500-5500 Hz band condition (`5500 < f <= 5500` is never true there)
#   * frequency spreading over bins 0..1022 (that release stops at 1021)
#
# Setup (once, outside the repo):
#   pip download shazamio==0.4.0.1 --no-deps -d <dir> && unzip the wheel so <dir>/ref/shazamio/algorithm.py exists
#   pip install numpy
# Run:
#   python -X utf8 scripts/songsig-oracle.py <dir>/ref test/fixtures/song-id/sig-input-4s.s16le test/fixtures/song-id/sig-reference.sig
import pathlib, sys, types

ref_root, pcm_path, out_path = map(pathlib.Path, sys.argv[1:4])
src = ref_root / "shazamio"
code = (src / "algorithm.py").read_text()
code = code.replace("from .enums import FrequencyBand", "from shazamio.enums import FrequencyBand")
code = code.replace("from .signature import DecodedMessage, FrequencyPeak", "from shazamio.signature import DecodedMessage, FrequencyPeak")
code = code.replace("""                        if 250 < frequency_hz < 520:
                            band = FrequencyBand.hz_250_520
                        elif 520 < frequency_hz < 1450:
                            band = FrequencyBand.hz_520_1450
                        elif 1450 < frequency_hz < 3500:
                            band = FrequencyBand.hz_1450_3500
                        elif 5500 < frequency_hz <= 5500:
                            band = FrequencyBand.hz_3500_5500""", """                        if frequency_hz < 250:
                            continue
                        elif frequency_hz < 520:
                            band = FrequencyBand.hz_250_520
                        elif frequency_hz < 1450:
                            band = FrequencyBand.hz_520_1450
                        elif frequency_hz < 3500:
                            band = FrequencyBand.hz_1450_3500
                        elif frequency_hz <= 5500:
                            band = FrequencyBand.hz_3500_5500""")
code = code.replace("origin_last_fft_np = np.hstack([temporary_array_1.max(axis=0)[:-3], origin_last_fft[-3:]])",
                    "origin_last_fft_np = np.hstack([temporary_array_1.max(axis=0)[:-2], origin_last_fft[-2:]])")
assert "frequency_hz <= 5500:" in code and "[:-2]" in code, "unexpected algorithm.py version"
pkg = types.ModuleType("shazamio"); pkg.__path__ = [str(src)]; sys.modules["shazamio"] = pkg  # skip shazamio/__init__ (aiohttp…)
mod = types.ModuleType("algo"); exec(compile(code, "algorithm.py", "exec"), mod.__dict__)
import numpy as np
pcm = np.frombuffer(pcm_path.read_bytes(), dtype="<i2").tolist()
g = mod.SignatureGenerator()
g.process_input(pcm[: len(pcm) // 128 * 128])
sig = g.next_signature
out_path.write_bytes(sig.encode_to_binary())
print("peaks", sum(len(v) for v in sig.frequency_band_to_sound_peaks.values()), "samples", sig.number_samples)
