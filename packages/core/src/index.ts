export {
  RatchetInputError,
  compareCounts,
  countViolations,
  isRepoPath,
  parseBaseline,
  parseEslintResults,
  serializeBaseline,
} from "./baseline.ts";
export type { CountChange, RuleLessMessage, ViolationCounts } from "./baseline.ts";
export {
  CORRECTIONS_PATH,
  CorrectionError,
  formatCorrectionIssue,
  isIsoDate,
  newCorrections,
  parseCorrection,
  parseCorrectionQueue,
  queueAppendix,
  serializeCorrection,
  unenforcedClasses,
} from "./correction.ts";
export type { ClassCount, Correction, CorrectionIssue } from "./correction.ts";
export {
  WORKAROUND_TAGS,
  addedWorkaroundComments,
  collectCorrections,
  githubRepo,
  isRevertCommit,
  parseCommitLog,
  unquoteGitPath,
} from "./correction-collect.ts";
export type { AddedComment, CollectedCommit, GithubRepo } from "./correction-collect.ts";
export {
  EVIDENCE_ROOT,
  EvidenceError,
  evidenceBundlePath,
  evidenceDir,
  evidenceTranscriptPath,
  isProofId,
  issueFromBranch,
  outputPatternError,
  parseEvidenceBundle,
  runFailure,
  serializeEvidenceBundle,
  upsertRun,
} from "./evidence.ts";
export type { EvidenceBundle, EvidenceRun } from "./evidence.ts";
export { renderEvidenceSummary } from "./evidence-summary.ts";
export { findFeatureMapDrift, lintFeatureMap, readFeatureMapCovers } from "./feature-map.ts";
export type {
  FeatureMapCoverage,
  FeatureMapCovers,
  FeatureMapDrift,
  FeatureMapFinding,
  GlobMatcher,
} from "./feature-map.ts";
export { PolicyError, parsePolicy } from "./policy.ts";
export type { Policy } from "./policy.ts";
export { protectedFiles } from "./policy-paths.ts";
export type { ProtectedFile } from "./policy-paths.ts";
