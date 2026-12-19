import assert from "node:assert/strict";
import { bitrateArgs, cpuEncoder, familyOf, mappedQuality, qualityArgs, resolveEncoder, type DetectedEncoder } from "../../src/lib/encodermap.ts";
import { compressCrf, estimateFromSample, maxResFilter, sampleWindow, targetSizePlan } from "../../src/lib/videoplan.ts";

const E: DetectedEncoder[] = [
  { id: "h264_amf", label: "AMD AMF H.264", codec: "h264", vendor: "amd" },
  { id: "h264_qsv", label: "Intel Quick Sync H.264", codec: "h264", vendor: "intel" },
  { id: "h264_nvenc", label: "NVIDIA NVENC H.264", codec: "h264", vendor: "nvidia" },
  { id: "hevc_nvenc", label: "NVIDIA NVENC H.265", codec: "hevc", vendor: "nvidia" },
  { id: "av1_nvenc", label: "NVIDIA NVENC AV1", codec: "av1", vendor: "nvidia" },
];

// families
assert.equal(familyOf("h264_nvenc"), "nvenc");
assert.equal(familyOf("hevc_qsv"), "qsv");
assert.equal(familyOf("av1_amf"), "amf");
assert.equal(familyOf("cpu"), "cpu");

// quality mapping: similar visual quality, not equal numbers
assert.equal(mappedQuality("nvenc", "h264", 25), 24);
assert.equal(mappedQuality("qsv", "h264", 25), 25);
assert.equal(mappedQuality("amf", "hevc", 27), 27);
assert.equal(mappedQuality("nvenc", "h264", 1), 1);
assert.equal(mappedQuality("amf", "av1", 70), 63);

// CPU args are exactly the previous x264/x265 arguments
assert.deepEqual(qualityArgs("cpu", "h264", 20), ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p"]);
assert.deepEqual(qualityArgs("cpu", "hevc", 27), ["-c:v", "libx265", "-preset", "medium", "-crf", "27", "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-x265-params", "log-level=error"]);
assert.deepEqual(qualityArgs("cpu", "h264", 23, "ultrafast"), ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p"]);

// GPU quality controls
const nv = qualityArgs("h264_nvenc", "h264", 25);
assert.ok(nv.includes("h264_nvenc"));
assert.equal(nv[nv.indexOf("-preset") + 1], "p5");
assert.equal(nv[nv.indexOf("-cq") + 1], "24");
assert.equal(nv[nv.indexOf("-b:v") + 1], "0");
assert.equal(qualityArgs("h264_nvenc", "h264", 23, "ultrafast")[3], "p1");
const qs = qualityArgs("hevc_qsv", "hevc", 27);
assert.equal(qs[qs.indexOf("-global_quality") + 1], "27");
assert.equal(qs[qs.indexOf("-preset") + 1], "medium");
assert.ok(qs.includes("hvc1"));
const am = qualityArgs("h264_amf", "h264", 25);
assert.equal(am[am.indexOf("-rc") + 1], "cqp");
assert.equal(am[am.indexOf("-qp_i") + 1], "25");
assert.equal(am[am.indexOf("-quality") + 1], "balanced");

// bitrate VBR args
const nb = bitrateArgs("h264_nvenc", "h264", 1500, "medium");
assert.equal(nb[nb.indexOf("-rc") + 1], "vbr");
assert.equal(nb[nb.indexOf("-b:v") + 1], "1500k");
assert.equal(nb[nb.indexOf("-maxrate") + 1], "2250k");
assert.equal(nb[nb.indexOf("-bufsize") + 1], "3000k");
const ab = bitrateArgs("h264_amf", "h264", 1500);
assert.equal(ab[ab.indexOf("-rc") + 1], "vbr_peak");

// resolution
assert.equal(resolveEncoder([], "settings", "auto", "h264").id, "cpu");
assert.equal(resolveEncoder(E, "settings", "auto", "h264").id, "h264_nvenc"); // nvidia first
assert.equal(resolveEncoder(E, "settings", "auto", "hevc").id, "hevc_nvenc");
assert.equal(resolveEncoder(E, "settings", "cpu", "h264").id, "cpu");
assert.equal(resolveEncoder(E, "cpu", "auto", "h264").id, "cpu");
assert.equal(resolveEncoder(E, "h264_qsv", "auto", "h264").id, "h264_qsv");
assert.equal(resolveEncoder(E, "hevc_nvenc", "auto", "h264").codec, "hevc"); // specific encoder overrides codec
const cd = cpuEncoder("hevc");
assert.equal(cd.gpu, false);
assert.equal(cd.codec, "hevc");
assert.match(cd.label, /x265/);

// videoplan helpers
assert.equal(compressCrf("balanced", false), 25);
assert.equal(compressCrf("balanced", true), 27);
assert.equal(compressCrf("unknown", false), 25);
assert.equal(maxResFilter(1920, 1080, 720), "scale=-2:720");
assert.equal(maxResFilter(1080, 1920, 720), "scale=720:-2");
assert.equal(maxResFilter(1280, 720, 1080), null);
assert.equal(maxResFilter(1920, 1080, 0), null);
const p = targetSizePlan(10, 60, 96, 1920, 1080);
assert.ok(p.videoK > 0 && p.videoK < p.totalK);
assert.equal(p.cap, p.videoK < 400 ? 360 : p.videoK < 900 ? 480 : p.videoK < 2000 ? 720 : p.videoK < 4500 ? 1080 : 0);
assert.throws(() => targetSizePlan(1, 7200, 96, 1920, 1080), /too long/);
const w = sampleWindow(60, 5, 0.4);
assert.equal(w.start, 24);
assert.equal(w.length, 5);
assert.equal(sampleWindow(3, 5).length, 3);
assert.equal(sampleWindow(3, 5).start, 0);
const est = estimateFromSample(5_000_000, 5, 60);
assert.equal(est.bytes, 60_000_000);
assert.equal(est.low, 51_000_000);
assert.equal(est.high, 69_000_000);
console.log("encoder/videoplan tests passed");
