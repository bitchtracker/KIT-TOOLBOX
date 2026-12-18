declare module "imagetracerjs" {
  const ImageTracer: {
    imagedataToSVG(data: ImageData, options?: Record<string, unknown> | string): string;
    imagedataToTracedata(data: ImageData, options?: Record<string, unknown> | string): unknown;
  };
  export default ImageTracer;
}
