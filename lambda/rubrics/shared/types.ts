/**
 * Lifecycle status of a rubric. Stored in `rubrics.status` and kept up to date by the
 * `rubrics_set_status` database trigger, so it is read-only for lambda functions.
 */
export type RubricStatus = "draft" | "published" | "deprecated";
