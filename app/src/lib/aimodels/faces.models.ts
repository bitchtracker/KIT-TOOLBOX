import type { LicenseNote, ModelDef } from "../aimodels";

export const models: ModelDef[] = [
  {
    id: "yunet", name: "YuNet face detector", task: "blurfaces", bytes: 232_589,
    license: "MIT (YuNet, Shiqi Yu / libfacedetection; OpenCV Zoo)", licenseUrl: "https://huggingface.co/opencv/face_detection_yunet/blob/main/LICENSE", commercialOk: true,
    files: [{ name: "face_detection_yunet_2023mar.onnx", url: "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx", sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4" }],
    note: "Small, fast face detector (0.2 MB). Finds faces from about 20 px up, frontal or turned.",
  },
  {
    id: "yolox-coco", name: "YOLOX object detector (people, screens)", task: "blurfaces", bytes: 35_858_002,
    license: "Apache-2.0 (YOLOX, Megvii; ONNX from the OpenCV Zoo; trained on COCO)", licenseUrl: "https://huggingface.co/opencv/object_detection_yolox/blob/main/LICENSE", commercialOk: true,
    files: [{ name: "object_detection_yolox_2022nov.onnx", url: "https://huggingface.co/opencv/object_detection_yolox/resolve/main/object_detection_yolox_2022nov.onnx", sha256: "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063" }],
    note: "Finds people and the screens of laptops, phones and TVs (COCO classes person, laptop, tv, cell phone). Used by Auto Blur.",
  },
  {
    id: "yolox-plates", name: "YOLOX license plate detector", task: "blurfaces", bytes: 35_753_707,
    license: "Apache-2.0 (YOLOX-S fine-tuned by Autolane, trained on US license plates)", licenseUrl: "https://huggingface.co/autolane/yolox-s-alpr", commercialOk: true,
    files: [{ name: "yolox_plates_s.onnx", url: "https://huggingface.co/autolane/yolox-s-alpr/resolve/main/yolox_plates_s.onnx", sha256: "f9302f8c9a951861cf5e1266951d3962ce299b6636e73fa32032ffe38fe90ee7" }],
    note: "Finds license plates on cars and motorbikes. Trained on US plates: plates from other countries may be missed, check the result.",
  },
];

export const licenses: LicenseNote[] = [
  {
    id: "faces",
    title: "Face detection model",
    text: "YuNet (MIT, Copyright (c) 2020 Shiqi Yu, github.com/ShiqiYu/libfacedetection), ONNX file from the OpenCV Zoo (huggingface.co/opencv/face_detection_yunet), run with ONNX Runtime Web (MIT). Downloaded on first use. Everything stays on this PC.",
  },
  {
    id: "autoblur",
    title: "Auto Blur: people, screens and license plates",
    text: "YOLOX (Apache-2.0, Megvii-BaseDetection/YOLOX). People and screens: the COCO-trained ONNX file from the OpenCV Zoo (huggingface.co/opencv/object_detection_yolox, Apache-2.0). License plates: YOLOX-S fine-tuned on US plates by Autolane (huggingface.co/autolane/yolox-s-alpr, Apache-2.0 as declared by the publisher; the training data is not published). Text is found with Windows' built-in OCR. Downloaded on first use, run with ONNX Runtime Web (MIT). Everything stays on this PC.",
  },
];
