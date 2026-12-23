// The other mock-*.mjs imports are annotated with @ts-expect-error in their tests; mock-llm.mjs is shared by several, so declare it once.
declare module "*/mock-llm.mjs";
declare module "*/cdp.mjs";
declare module "*/clip-snapshot.mjs";
declare module "*/bundle-match.mjs";
