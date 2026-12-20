import type { LicenseNote, ModelDef } from "../aimodels";

export const models: ModelDef[] = [
  {
    id: "yunet", name: "YuNet face detector", task: "blurfaces", bytes: 232_589,
    license: "MIT (YuNet, Shiqi Yu / libfacedetection; OpenCV Zoo)", licenseUrl: "https://huggingface.co/opencv/face_detection_yunet/blob/main/LICENSE", commercialOk: true,
    files: [{ name: "face_detection_yunet_2023mar.onnx", url: "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx", sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4" }],
    note: "Small, fast face detector (0.2 MB). Finds faces from about 20 px up, frontal or turned.",
  },
];

export const licenses: LicenseNote[] = [
  {
    id: "faces",
    title: "Face detection model",
    text: "YuNet (MIT, Copyright (c) 2020 Shiqi Yu, github.com/ShiqiYu/libfacedetection), ONNX file from the OpenCV Zoo (huggingface.co/opencv/face_detection_yunet), run with ONNX Runtime Web (MIT). Downloaded on first use. Everything stays on this PC.",
  },
];
