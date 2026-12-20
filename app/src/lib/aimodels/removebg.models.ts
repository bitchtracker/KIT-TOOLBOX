import type { LicenseNote, ModelDef } from "../aimodels";

const REMBG = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/";

export const models: ModelDef[] = [
  {
    id: "u2netp", name: "U²-Net small (u2netp)", task: "removebg", bytes: 4_574_861,
    license: "Apache-2.0 (U²-Net, Xuebin Qin et al.)", licenseUrl: "https://github.com/xuebinqin/U-2-Net/blob/master/LICENSE", commercialOk: true,
    files: [{ name: "u2netp.onnx", url: REMBG + "u2netp.onnx", sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8" }],
    note: "Tiny and fast (4.6 MB, 320 px input). Good for clear subjects; edges are softer than the larger models.",
  },
  {
    id: "isnet-general", name: "IS-Net general use", task: "removebg", bytes: 178_648_008,
    license: "Apache-2.0 (DIS / IS-Net, Xuebin Qin et al.)", licenseUrl: "https://github.com/xuebinqin/DIS/blob/main/LICENSE.md", commercialOk: true,
    files: [{ name: "isnet-general-use.onnx", url: REMBG + "isnet-general-use.onnx", sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a" }],
    note: "Best quality of the permissively licensed models (170 MB, 1024 px input): fine edges such as hair. About 1.5 s per photo on a GPU, about 10 s on a CPU.",
  },
];

export const licenses: LicenseNote[] = [
  {
    id: "removebg",
    title: "Background-removal models and runtime",
    text: "U²-Net / U²-Netp (Apache-2.0, github.com/xuebinqin/U-2-Net) and IS-Net general use (Apache-2.0, github.com/xuebinqin/DIS), as ONNX files published by the rembg project (MIT, github.com/danielgatis/rembg). Models with non-commercial licences (RMBG-1.4/2.0) are deliberately not included. They run with ONNX Runtime Web (MIT, Microsoft), bundled with Kit. Downloaded on first use.",
  },
];
