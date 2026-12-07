import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  boundPullRequestFilterText,
  type PullRequestListSort,
} from "../components/pullRequest/pullRequestListPreferences";
import { SORT_OPTIONS } from "../components/pullRequest/pullRequestListOptions";
import { type PullRequestsSearch } from "../components/pullRequest/usePullRequestListView";
import { PullRequestsPage } from "../components/pullRequest/PullRequestsPage";

const MAX_SEARCH_LABEL_CANDIDATES = 100;
const MAX_SEARCH_PROJECT_CANDIDATES = 200;
/** What the listing contract accepts per read, so a longer URL cannot make an unanswerable one. */
const MAX_SCOPED_PROJECTS = 100;
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

function searchString(value: unknown, maxLength: number) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function pullRequestSearchLabels(raw: unknown): PullRequestsSearch["labels"] {
  const values = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).slice(
    0,
    MAX_SEARCH_LABEL_CANDIDATES,
  );
  const labels: Array<string> = [];
  const seen = new Set<string>();
  for (const rawValue of values) {
    if (typeof rawValue !== "string") continue;
    const value = boundPullRequestFilterText(rawValue.trim());
    const key = value.toLowerCase();
    if (value.length === 0 || seen.has(key)) continue;
    labels.push(value);
    seen.add(key);
    if (labels.length === 10) break;
  }
  return labels.length === 0 ? undefined : labels;
}

/**
 * Fork: the project scope out of the URL. Read from `projectIds`, falling back to the single
 * `projectId` links and saved preferences carried before several projects could be picked.
 */
function pullRequestSearchProjectIds(
  raw: Record<string, unknown>,
): PullRequestsSearch["projectIds"] {
  const values = Array.isArray(raw.projectIds)
    ? raw.projectIds
    : raw.projectIds !== undefined
      ? [raw.projectIds]
      : raw.projectId !== undefined
        ? [raw.projectId]
        : [];
  const projectIds: Array<ProjectId> = [];
  const seen = new Set<string>();
  for (const value of values.slice(0, MAX_SEARCH_PROJECT_CANDIDATES)) {
    const projectId = Option.getOrUndefined(decodeProjectId(value));
    if (projectId === undefined || seen.has(projectId)) continue;
    seen.add(projectId);
    projectIds.push(projectId);
    if (projectIds.length === MAX_SCOPED_PROJECTS) break;
  }
  return projectIds.length === 0 ? undefined : projectIds;
}

export const Route = createFileRoute("/_chat/pull-requests")({
  // Include every optional key as explicit undefined when invalid so raw parent search values do
  // not survive the router's search merge.
  validateSearch: (raw: Record<string, unknown>): PullRequestsSearch => ({
    selectedUrl: searchString(raw.selectedUrl, 4096),
    involvement:
      raw.involvement === "reviewing" || raw.involvement === "authored" ? raw.involvement : "all",
    state:
      raw.state === "closed" || raw.state === "merged" || raw.state === "all" ? raw.state : "open",
    sort: SORT_OPTIONS.some((option) => option.value === raw.sort)
      ? (raw.sort as PullRequestListSort)
      : undefined,
    repository: searchString(raw.repository, 200),
    number:
      typeof raw.number === "number" && Number.isInteger(raw.number) && raw.number > 0
        ? raw.number
        : undefined,
    projectIds: pullRequestSearchProjectIds(raw),
    projectId: undefined,
    environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)),
    host:
      typeof raw.host === "string"
        ? boundPullRequestFilterText(raw.host.trim()) || undefined
        : undefined,
    selectedProjectId: Option.getOrUndefined(decodeProjectId(raw.selectedProjectId)),
    selectedHost: searchString(raw.selectedHost, 200),
    selectedEnvironmentId: Option.getOrUndefined(decodeEnvironmentId(raw.selectedEnvironmentId)),
    q:
      typeof raw.q === "string" && raw.q
        ? boundPullRequestFilterText(raw.q) || undefined
        : undefined,
    draft: raw.draft === "only" || raw.draft === "hide" ? raw.draft : undefined,
    review:
      raw.review === "approved" ||
      raw.review === "changes-requested" ||
      raw.review === "review-required" ||
      raw.review === "none"
        ? raw.review
        : undefined,
    checks: raw.checks === "passing" || raw.checks === "failing" ? raw.checks : undefined,
    author:
      typeof raw.author === "string"
        ? boundPullRequestFilterText(raw.author.trim()) || undefined
        : undefined,
    labels: pullRequestSearchLabels(raw.labels),
  }),
  component: PullRequestsPage,
});
