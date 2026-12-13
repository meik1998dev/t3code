import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import PullRequestReviewGuides from "./Migrations/061_PullRequestReviewGuides.ts";
import ThreadFailureLookupIndex from "./Migrations/062_ThreadFailureLookupIndex.ts";
import DropUnusedV1Projections from "./Migrations/063_DropUnusedV1Projections.ts";
import CanonicalizeThreadPullRequestLinks from "./Migrations/064_CanonicalizeThreadPullRequestLinks.ts";
import CodexUsageNativeTurnIndex from "./Migrations/065_CodexUsageNativeTurnIndex.ts";
import RepairClientSettlementTimestamps from "./Migrations/066_RepairClientSettlementTimestamps.ts";
import WebhookDedupe from "./Migrations/067_WebhookDedupe.ts";
import ShellStopRequestIndex from "./Migrations/068_ShellStopRequestIndex.ts";
import ThreadMessageSearch from "./Migrations/069_ThreadMessageSearch.ts";
import PeerLinks from "./Migrations/070_PeerLinks.ts";
import PeerLinkFence from "./Migrations/071_PeerLinkFence.ts";
import WaitingLinkRequestIndex from "./Migrations/072_WaitingLinkRequestIndex.ts";
import ActiveTurnItemIndexes from "./Migrations/073_ActiveTurnItemIndexes.ts";
import ExcludeAttachmentPlaceholdersFromSearch from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";
import SubagentDeliveryState from "./Migrations/075_SubagentDeliveryState.ts";
import ProjectionProjectsPinArchive from "./Migrations/076_ProjectionProjectsPinArchive.ts";
import RepairBooleanSettledOverride from "./Migrations/077_RepairBooleanSettledOverride.ts";
import DropOrchestrationEventCorrelationIndex from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import DelegatedRecoveryIndexes from "./Migrations/079_DelegatedRecoveryIndexes.ts";
import ScheduledTaskThreadMode from "./Migrations/080_ScheduledTaskThreadMode.ts";

// The runner only runs ids above the highest recorded one, so every upstream
// migration numbered below the fork's block was skipped on a fork database.
// Generations: 61-68, 63-70, 68-75, 70-77, 78-85, 81-88, 96-103, 103-110, 120-127, 134-141, now 137-144. See FORK.md "Migrations".
const FORK_NAMES = [
  "RepairUpstreamMigrationsAfterFork",
  "RepairThreadTitleStateColumn",
  "RepairOrchestrationV2AfterFork",
  "ProjectionThreadsParentThreadId",
  "RepairThreadBranchPullRequestColumn",
  "RepairPullRequestFilesViewedTable",
  "RepairThreadAutoSettleColumn",
  "RepairUpstream57To60AfterFork",
] as const;
const FORK_FIRST_ID = 137;
const FORK_OLDEST_GENERATION_ID = 61;

// Upstream 61-80, which a generation that put the fork block on those ids skipped.
const REPLAYED_UPSTREAM = [
  [61, "PullRequestReviewGuides"],
  [62, "ThreadFailureLookupIndex"],
  [63, "DropUnusedV1Projections"],
  [64, "CanonicalizeThreadPullRequestLinks"],
  [65, "CodexUsageNativeTurnIndex"],
  [66, "RepairClientSettlementTimestamps"],
  [67, "WebhookDedupe"],
  [68, "ShellStopRequestIndex"],
  [69, "ThreadMessageSearch"],
  [70, "PeerLinks"],
  [71, "PeerLinkFence"],
  [72, "WaitingLinkRequestIndex"],
  [73, "ActiveTurnItemIndexes"],
  [74, "ExcludeAttachmentPlaceholdersFromSearch"],
  [75, "SubagentDeliveryState"],
  [76, "ProjectionProjectsPinArchive"],
  [77, "RepairBooleanSettledOverride"],
  [78, "DropOrchestrationEventCorrelationIndex"],
  [79, "DelegatedRecoveryIndexes"],
  [80, "ScheduledTaskThreadMode"],
] as const;

type MigrationRow = { readonly id: number; readonly name: string };

// Ledgers from before the v0.0.46 sync (fork block at 50-54 or 55-60) predate the V2 schema the
// replays index. The migrator and the fork's own repairs handle the first; the startup check
// refuses the second.
const isOlderGeneration = (forkStart: number | undefined): forkStart is number =>
  forkStart !== undefined && forkStart >= FORK_OLDEST_GENERATION_ID && forkStart < FORK_FIRST_ID;

/**
 * The history as reconcileForkMigrationLedger leaves it. The startup check reads this before
 * anything is written, the way it reads reconciledV2PreviewHistory. Returns the same array when
 * there is nothing to reconcile.
 */
export function reconciledForkHistory(
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> {
  const forkStart = history.find((row) => row.name === FORK_NAMES[0])?.id;
  if (!isOlderGeneration(forkStart)) return history;
  const recorded = new Set(history.map((row) => row.name));
  return [
    ...history.filter((row) => FORK_NAMES[row.id - forkStart] !== row.name),
    ...REPLAYED_UPSTREAM.filter(([, name]) => !recorded.has(name)).map(([id, name]) => ({
      id,
      name,
    })),
  ].toSorted((left, right) => left.id - right.id);
}

/**
 * Upstream's migrations 64 and 66 decode JSON through a Schema, so replaying
 * them here would widen this function's error channel past what the migrator
 * exposes. Report them the way the migrator would instead.
 */
const asMigrationFailure = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError(
      (cause) =>
        new Migrator.MigrationError({
          kind: "Failed",
          message: `Replaying upstream migration ${name} failed.`,
          cause,
        }),
    ),
  );

export const reconcileForkMigrationLedger = Effect.fn("reconcileForkMigrationLedger")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
        `;
      if (tables.length === 0) return [];

      // The fork block always starts with this name, wherever that generation
      // put it, so it identifies both the generation and whether work is left.
      const marker = yield* sql<{ readonly migration_id: number }>`
          SELECT migration_id FROM effect_sql_migrations
          WHERE name = 'RepairUpstreamMigrationsAfterFork'
        `;
      const forkStart = marker[0]?.migration_id;
      if (!isOlderGeneration(forkStart)) return [];

      // Keyed by name, not id: a fork row sits on the id an upstream migration
      // needs, so an id check would report upstream as applied when it is not.
      const recorded = new Set(
        (yield* sql<{ readonly name: string }>`
              SELECT name FROM effect_sql_migrations
            `).map((row) => row.name),
      );
      const applied: Array<readonly [number, string]> = [];

      // 61 creates its table only when missing, and 63/64 are idempotent by
      // construction. The rest are not, so each checks for what it creates.
      if (!recorded.has("PullRequestReviewGuides")) {
        yield* PullRequestReviewGuides;
        applied.push([61, "PullRequestReviewGuides"]);
      }
      if (!recorded.has("ThreadFailureLookupIndex")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_failed_error_idx'
          `;
        if (index.length === 0) yield* ThreadFailureLookupIndex;
        applied.push([62, "ThreadFailureLookupIndex"]);
      }
      if (!recorded.has("DropUnusedV1Projections")) {
        yield* DropUnusedV1Projections;
        applied.push([63, "DropUnusedV1Projections"]);
      }
      if (!recorded.has("CanonicalizeThreadPullRequestLinks")) {
        yield* asMigrationFailure(
          "CanonicalizeThreadPullRequestLinks",
          CanonicalizeThreadPullRequestLinks,
        );
        applied.push([64, "CanonicalizeThreadPullRequestLinks"]);
      }
      if (!recorded.has("CodexUsageNativeTurnIndex")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index' AND name = 'orchestration_v2_provider_turns_codex_native_id_idx'
          `;
        if (index.length === 0) yield* CodexUsageNativeTurnIndex;
        applied.push([65, "CodexUsageNativeTurnIndex"]);
      }
      if (!recorded.has("RepairClientSettlementTimestamps")) {
        yield* asMigrationFailure(
          "RepairClientSettlementTimestamps",
          RepairClientSettlementTimestamps,
        );
        applied.push([66, "RepairClientSettlementTimestamps"]);
      }
      if (!recorded.has("WebhookDedupe")) {
        const columns = yield* sql<{ readonly name: string }>`
            PRAGMA table_info(scheduled_tasks)
          `;
        if (!columns.some((column) => column.name === "last_run_webhook_delivery_id")) {
          yield* WebhookDedupe;
        }
        applied.push([67, "WebhookDedupe"]);
      }
      if (!recorded.has("ShellStopRequestIndex")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_stop_request_idx'
          `;
        if (index.length === 0) yield* ShellStopRequestIndex;
        applied.push([68, "ShellStopRequestIndex"]);
      }
      // 69 creates its table and triggers together, or nothing when FTS5 is unavailable.
      if (!recorded.has("ThreadMessageSearch")) {
        const table = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name = 'orchestration_v2_message_search'
          `;
        if (table.length === 0) yield* ThreadMessageSearch;
        applied.push([69, "ThreadMessageSearch"]);
      }
      if (!recorded.has("PeerLinks")) {
        const table = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name = 'peer_environment_links'
          `;
        if (table.length === 0) yield* PeerLinks;
        applied.push([70, "PeerLinks"]);
      }
      if (!recorded.has("PeerLinkFence")) {
        const columns = yield* sql<{ readonly name: string }>`
            PRAGMA table_info(peer_environment_links)
          `;
        if (!columns.some((column) => column.name === "fenced")) yield* PeerLinkFence;
        applied.push([71, "PeerLinkFence"]);
      }
      if (!recorded.has("WaitingLinkRequestIndex")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index'
              AND name = 'orchestration_v2_projection_turn_items_waiting_link_idx'
          `;
        if (index.length === 0) yield* WaitingLinkRequestIndex;
        applied.push([72, "WaitingLinkRequestIndex"]);
      }
      if (!recorded.has("ActiveTurnItemIndexes")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index'
              AND name = 'orchestration_v2_projection_turn_items_active_ordinal_idx'
          `;
        if (index.length === 0) yield* ActiveTurnItemIndexes;
        applied.push([73, "ActiveTurnItemIndexes"]);
      }
      if (!recorded.has("ExcludeAttachmentPlaceholdersFromSearch")) {
        yield* ExcludeAttachmentPlaceholdersFromSearch;
        applied.push([74, "ExcludeAttachmentPlaceholdersFromSearch"]);
      }
      if (!recorded.has("SubagentDeliveryState")) {
        const columns = yield* sql<{ readonly name: string }>`
            PRAGMA table_info(orchestration_v2_projection_subagents)
          `;
        if (!columns.some((column) => column.name === "completion_delivery_state")) {
          yield* SubagentDeliveryState;
        }
        applied.push([75, "SubagentDeliveryState"]);
      }
      if (!recorded.has("ProjectionProjectsPinArchive")) {
        const columns = yield* sql<{ readonly name: string }>`
            PRAGMA table_info(projection_projects)
          `;
        if (!columns.some((column) => column.name === "pinned_at")) {
          yield* ProjectionProjectsPinArchive;
        }
        applied.push([76, "ProjectionProjectsPinArchive"]);
      }
      if (!recorded.has("RepairBooleanSettledOverride")) {
        yield* RepairBooleanSettledOverride;
        applied.push([77, "RepairBooleanSettledOverride"]);
      }
      // 78 drops its index with IF EXISTS, so it is safe to replay.
      if (!recorded.has("DropOrchestrationEventCorrelationIndex")) {
        yield* DropOrchestrationEventCorrelationIndex;
        applied.push([78, "DropOrchestrationEventCorrelationIndex"]);
      }
      if (!recorded.has("DelegatedRecoveryIndexes")) {
        const index = yield* sql`
            SELECT 1 FROM sqlite_master
            WHERE type = 'index'
              AND name = 'orchestration_v2_projection_threads_subagent_result_idx'
          `;
        if (index.length === 0) yield* DelegatedRecoveryIndexes;
        applied.push([79, "DelegatedRecoveryIndexes"]);
      }
      if (!recorded.has("ScheduledTaskThreadMode")) {
        const columns = yield* sql<{ readonly name: string }>`
            PRAGMA table_info(scheduled_tasks)
          `;
        if (!columns.some((column) => column.name === "thread_mode")) {
          yield* ScheduledTaskThreadMode;
        }
        applied.push([80, "ScheduledTaskThreadMode"]);
      }

      // Dropping the fork rows lets the runner apply upstream's later migrations in order and then
      // the fork block again at its new ids; every fork migration is safe to run twice.
      for (const [index, name] of FORK_NAMES.entries()) {
        yield* sql`
            DELETE FROM effect_sql_migrations
            WHERE migration_id = ${forkStart + index} AND name = ${name}
          `;
      }
      // Recorded only now, while the ids the fork block just vacated are free.
      for (const [id, name] of applied) {
        yield* sql`
            INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})
          `;
      }
      return applied;
    }),
  );
});
