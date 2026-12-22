// What the CLI needs of the mobile driver: docs/architecture/drive.md, "Mobile".
export {
  MOBILE_KEYS,
  applicationId,
  chosenDevice,
  deviceCommand,
  dominantColour,
  launchProblem,
  parseMobileDevices,
  typedParts,
} from "./mobile-device.ts";
export type { MobileKey } from "./mobile-device.ts";
export {
  describeElement,
  findMobileElement,
  mobileScreenLines,
  parseMobileScreen,
  parseMobileTarget,
} from "./mobile-tree.ts";
export type { MobileElement, MobileScreen } from "./mobile-tree.ts";
export { setWebmDuration } from "./mobile-video.ts";
