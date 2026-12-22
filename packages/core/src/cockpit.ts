// What the CLI needs of the cockpit: docs/architecture/cockpit-pages.md.
export { judgeHead } from "./cockpit-head.ts";
export type { HeadFolder, HeadJudgement } from "./cockpit-head.ts";
export { shownText } from "./cockpit-html.ts";
export type { CockpitLinks } from "./cockpit-html.ts";
export { renderCockpitOverview } from "./cockpit-overview.ts";
export { renderReviewQueue } from "./cockpit-queue-page.ts";
export type { SampleView } from "./cockpit-queue-page.ts";
export { renderEvidenceView } from "./cockpit-review.ts";
export type { MediaView } from "./cockpit-review.ts";
export {
  OPEN_SNAPSHOT_PATH,
  OpenSnapshotError,
  parseOpenSnapshot,
  serializeOpenSnapshot,
} from "./cockpit-snapshot.ts";
export type { OpenPull, OpenRequired, OpenSnapshot } from "./cockpit-snapshot.ts";
export {
  OPEN_PULLS_QUERY,
  joinedLists,
  openEvidence,
  openPullPageQuery,
  parseBundleListing,
  parseFileContent,
  parseOpenPullPage,
  parseOpenPullsPage,
  parseTicketAuthor,
} from "./cockpit-snapshot-api.ts";
export type { ListedOpenPull, OpenPullsPage } from "./cockpit-snapshot-api.ts";
export { COCKPIT_STYLE, COCKPIT_STYLE_HASH } from "./cockpit-style.ts";
export { fetchHeadsCommand, onEvidenceAlone, reviewQueue } from "./review-queue.ts";
export type { QueueItem } from "./review-queue.ts";
export {
  SAMPLES_PATH,
  SAMPLE_OUTCOMES,
  SampleError,
  approvedBefore,
  drawSample,
  drawWindow,
  openSamples,
  parseSamples,
  sampleStatus,
  serializeSample,
} from "./sample-draw.ts";
export type { SampleRecord } from "./sample-draw.ts";
