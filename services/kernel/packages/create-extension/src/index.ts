/** The CLI's pieces, for scripts and CI that drive packing without the command line. */
export { computeBundleSha256, canonicalJson, tarDirectory } from "./bundle.js";
export { manifestProblems, handleProblem, PERMISSIONS, SDK_MAJOR, type Manifest } from "./manifest.js";
export { pack, buildBackend, readProjectManifest, PackError, BACKEND_EXTERNALS, type PackOptions, type PackResult } from "./pack.js";
export {
  canonicalPublisherPayload,
  generatePublisherKey,
  signPublisherPayload,
  verifyPublisherSignature,
  publisherKeyDir,
  keyPaths,
  type PublisherPayload,
} from "./signing.js";
export { init, scaffoldFiles, initProblem, type InitOptions } from "./init.js";
export { uploadVersion, submitVersion, installIntoKernel, DEFAULT_KERNEL_URL, DEFAULT_STORE_URL } from "./remote.js";
export { main } from "./cli.js";
