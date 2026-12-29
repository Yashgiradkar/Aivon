import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Hourly L2 semantic cache reconciliation (prune expired rows)
crons.interval(
  "prune expired semantic cache",
  { hours: 1 },
  internal.system.cache.pruneExpiredCache,
  { limit: 250 },
);

// Daily RAG manifest reconciliation (remove stale superseded manifests >30d)
crons.interval(
  "reconcile stale RAG manifests",
  { hours: 24 },
  internal.system.ragManifests.reconcileStaleManifests,
  { limit: 250 },
);

// Daily customer memory freshness sweep (archive expired active memories)
crons.interval(
  "prune expired customer memories",
  { hours: 24 },
  internal.system.memory.pruneExpiredMemoriesGlobal,
  { limit: 250 },
);

export default crons;
