export * from "./types";
export * from "./normalize";
export { runRules } from "./engine";
export { DEFAULT_RULES, PHONE_SHARED, PROFILE_URL_SHARED, phoneShared, profileUrlShared } from "./rules";
export { paramOf } from "./finding";
export { CANDIDATE_POSSIBLE_DUPLICATE, candidatePossibleDuplicate } from "./duplicate-rules";
export {
  DOCUMENT_IDENTICAL,
  DOCUMENT_IDENTICAL_OTHER_IDENTITY,
  documentIdentical,
  documentIdenticalOtherIdentity,
} from "./document-rules";
export { SUBMISSION_RATE, submissionRate } from "./submission-rules";
export * from "./text";
export {
  RESUME_TEXT_IDENTICAL,
  RESUME_TEXT_SHARED_PASSAGE,
  RESUME_TEXT_SIMILAR,
  resumeTextIdentical,
  resumeTextSharedPassage,
  resumeTextSimilar,
} from "./text-rules";
