// ponytail: ported from @bacnh85/pi-subagent 0.23.2 (extensions/index.ts).
// ceulen deltas: ceulen- customTypes, no auto-review/service/roles-panel (dropped),
// classifier routing hook + wait op + settings-driven timeouts (lib/routing.ts, lib/settings.ts).
/**
 * pi-subagent — Minimal-overhead sub-agent extension for pi.
 *
 * Provides a `subagent` tool that delegates tasks to specialized agents
 * running in isolated in-process SDK sessions. Supports three modes:
 *
 *   - Single:  { agent: "scout", task: "find auth code" }
 *   - Parallel: { tasks: [{ agent: "scout", task: "..." }, ...] }
 *   - Chain:    { chain: [{ agent: "scout", task: "..." }, ...] }
 *
 * Compared to process-spawning, this saves ~4-11K tokens per sub-agent
 * by using the pi SDK directly with a minimal system prompt, no AGENTS.md,
 * no extensions, no skills, no thinking, and no compaction.
 */

import * as path from "node:path";
import * as fs from "node:fs/promises";
import { Container, Markdown, SelectList, Spacer, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  CONFIG_DIR_NAME,
  DynamicBorder,
  type AgentToolUpdateCallback,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  getMarkdownTheme,
  type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { StringEnum } from "./lib/schema.ts";

import { type AgentColor, type AgentConfig, type AgentScope, discoverAgents, formatAgentList, getModelCandidates, invalidateAgentCache } from "./lib/agents.ts";
import {
  type SubAgentProgress,
  type WorktreeOwner,
  type SubAgentResult,
  formatPatchBlock,
  getFinalOutput,
  getResultOutput,
  isFailedResult,
  mapWithConcurrencyLimit,
  OWNER_SUFFIX,
  pidAlive,
  runSubAgent,
  startHeartbeat,
  sweepStaleWorktrees,
  WORKTREE_DIR_NAME,
} from "./lib/runner.ts";
import {
  flushWarnings,
  isRetryableModelResult,
  resolveChildTimeouts,
  resolveSafeCwd,
  validateAgentTools,
  needsExtensions,
  truncateParallelOutput,
  validateExecutionRequest,
  READ_ONLY_TOOLS,
  MAX_CONCURRENCY,
  MAX_PARALLEL_TASKS,
  MAX_CHAIN_LENGTH,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_TIMEOUT_MS,
} from "./lib/security.ts";
import {
  aggregateUsage,
  expandKeyLabel,
  formatUsageStats,
  renderSingleResult,
} from "./lib/render.ts";
import { type SubagentThread, threadStore } from "./lib/threads.ts";
import { resolveModel, runWithModelFallback, type ResolvedModel } from "./lib/model.ts";
import { DEFAULT_ROLES, describeAgentModels, effectiveAgentThinking, expandModelCandidates, readSubagentRoles, readSubagentRolesGlobal, resolveAgentModelChain, THINKING_LEVELS, type ExpandedCandidates, type RolesConfig, type SubagentThinkingLevel } from "./lib/roles.ts";
import { classifyTask, type RoutingVerdict } from "./lib/routing.ts";
import { readSubagentSettings } from "./lib/settings.ts";
import { setSubagentBridge } from "./configPanel.ts";
import { ThreadViewer, type ThreadViewerCallbacks } from "./lib/thread-viewer.ts";
import { createTaskWidgetController, renderLiveThreadLine, renderWaitTree, type TaskWidgetController } from "./lib/widget.ts";
import { startBackgroundTask,
  backgroundHerdrHint,
  cancelBackgroundTask,
  getBackgroundTask,
  getAllBackgroundTasks,
  snapshotTask,
  clearBackgroundTasks,
} from "./lib/background.ts";
import { parseStructuredResult } from "./lib/result.ts";
import { formatChainReport } from "./lib/render.ts";
import { collectReviewScope, parseReviewScope, renderScope } from "./lib/review-scope.ts";
import {
  emitHostVisible,
  needsTextOutput,
  reportHostStatus,
  parseReviewReport,
  renderReviewEntry,
  renderReviewView,
  REVIEW_WALL_MS,
  reviewPayload,
  showDiffView,
  type ReviewReport,
} from "./lib/review-commands.ts";
import { skillsRoot } from "../../lib/skill-path.js";
import { isChildSession } from "../../lib/child-session.js";
import { appendHistory, readHistory, markInterruptedOnRestart, trimHistory, getHistoryPath } from "./lib/history.ts";
import { herdrCli } from './lib/herdr.ts';
import {
  appTabCloseBlockers,
  cancelAppAgent,
  closeAppTab,
  collectAppResult,
  executeHerdrAppTask,
  findHerdrAppAgent,
  focusAppTab,
  getHerdrAppRegistry,
  getTerminal as getAppTerminal,
  herdrAppCli,
  herdrAppDisabled,
  herdrAppEnvDetected,
  prepareHerdrAppTask,
  probeHerdrAppBinary,
  promptAppAndWait,
  readAppTerminal,
  sendAppPrompt,
  wrapAppTaskPrompt,
  forgetHerdrAppTab,
  type HerdrAppHandle,
} from "./lib/herdr-app.ts";
import {
  cancelRexAgent,
  closeRexWindow,
  collectRexResult,
  executeRexTask,
  findRexAgent,
  focusRexWindow,
  forgetRexAgent,
  forgetRexWindow,
  getRexRegistry,
  getRexTerminal as getRexTerminalState,
  prepareRexTask,
  probeRexBinary,
  promptRexAndWait,
  readRexBlock,
  rexCli,
  rexDisabled,
  rexEnvDetected,
  rexWindowCloseBlockers,
  sendRexPrompt,
  wrapRexTaskPrompt,
  type RexHandle,
} from "./lib/rex.ts";
/** Keep-alive cadence for herdr delegations (test seam: shorten to assert). */
export const herdrHeartbeat = { intervalMs: 30_000 };
import {
  cancelAgent,
  canCloseHerdrTab,
  collectResult,
  executeHerdrTask,
  forgetHerdrAgent,
  forgetHerdrTab,
  getAgentInfo,
  herdrDisabled,
  getHerdrRegistry,
  herdrTuiEnvDetected,
  herdrTabCloseBlockers,
  isDelegatedHerdrAgent,
  listHerdrAgents,
  HERDR_TASK_BUDGET,
  MAX_HERDR_TASK_BYTES,
  MAX_REPORT_BYTES,
  prepareHerdrTask,
  captureEvidenceStamp,
  promptAndWait,
  resolveEffectiveRunner,
  truncateHerdrTask,
  wrapTaskPrompt,
  wouldHerdrDelegate,
  type HerdrHandle,
  type PromptOutcome,
} from "./lib/herdr.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Visible-pane delegation backend for one dispatch. */
type RunnerKind = "sdk" | "herdr" | "herdr-app" | "rex";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Namespace for trusted configuration loaded from pi settings, never from tool params. */
function getTrustedConfig(ctx: ExtensionContext): { allowUnconfirmedProjectAgents: boolean; allowExternalCwd: boolean } {
  // Use pi's settings infrastructure if available; fall back to env vars for testing.
  // The model cannot influence these values.
  const settings = (ctx as any).settings ?? {};
  return {
    allowUnconfirmedProjectAgents:
      (settings as Record<string, unknown>).allowUnconfirmedProjectAgents === true ||
      process.env.PI_SUBAGENT_ALLOW_UNCONFIRMED_PROJECT_AGENTS === "true",
    allowExternalCwd:
      (settings as Record<string, unknown>).allowExternalCwd === true ||
      process.env.PI_SUBAGENT_ALLOW_EXTERNAL_CWD === "true",
  };
}

/** Session-scoped approvals for project-local agents ("Trust for this session"). */
const trustedProjectAgentDirs = new Set<string>();


// ---------------------------------------------------------------------------
// Tool parameter schema
// ---------------------------------------------------------------------------

const TaskItem = Type.Object({
  agent: Type.String({ description: "Name of the agent to invoke" }),
  task: Type.String({ description: "Task to delegate to the agent" }),
  cwd: Type.Optional(Type.String({ description: "Working directory for the agent" })),
  solutionSpace: Type.Optional(Type.String({ description: "How open-ended this task's problem is — feeds model-tier/thinking routing." })),
  timeout: Type.Optional(Type.Number({ description: "Inactivity timeout in ms; aborts after this long with no child activity. Default: 3 min (subagent.idleTimeoutMins). Hard lifetime cap is opt-in via subagent.hardTimeoutMins (default off); herdr panes are additionally capped at 60 min wall clock." })),
  merge: Type.Optional(StringEnum(["3way"] as const, { description: "With a worktree-sandboxed agent, apply its diff to the parent checkout via git apply --3way after it completes. Conflicts are reported, not resolved. Default: patch returned only." })),
});

const ChainItem = Type.Object({
  agent: Type.String({ description: "Name of the agent to invoke" }),
  task: Type.String({ description: "Task with optional {previous} placeholder for prior output" }),
  cwd: Type.Optional(Type.String({ description: "Working directory for the agent" })),
  timeout: Type.Optional(Type.Number({ description: "Inactivity timeout in ms; aborts after this long with no child activity. Default: 3 min (subagent.idleTimeoutMins). Hard lifetime cap is opt-in via subagent.hardTimeoutMins (default off); herdr panes are additionally capped at 60 min wall clock." })),
  merge: Type.Optional(StringEnum(["3way"] as const, { description: "With a worktree-sandboxed agent, apply its diff to the parent checkout via git apply --3way after the step completes. Conflicts are reported, not resolved." })),
});

const AgentScopeSchema = StringEnum(["user", "project", "both"] as const, {
  description:
    'Which agent directories to use. Default: "user". Use "both" to include project-local agents.',
  default: "user",
});

const SubagentParams = Type.Object({
  operation: Type.Optional(
    Type.Union([Type.Literal("status"), Type.Literal("cancel"), Type.Literal("wait")], {
      description: 'Task control: inspect ("status"), cancel ("cancel"), or block on ("wait") an existing task by taskId, without starting a new agent. wait resolves early when the task settles; otherwise it returns a liveness snapshot after timeoutMs. Omit for normal start/resume.',
    }),
  ),
  taskId: Type.Optional(
    Type.String({ description: "Existing background task id, for operation: status/cancel/wait" }),
  ),
  waitTimeoutMs: Type.Optional(
    Type.Number({ description: 'operation "wait": max ms to block (default 60000, max 600000). Returns early when the task settles.' }),
  ),
  background: Type.Optional(
    Type.Boolean({
      description: "Run async (single mode only). You will be notified on completion — DO NOT poll or sleep. Default: false.",
      default: false,
    }),
  ),
  agent: Type.Optional(Type.String({ description: "Name of the agent to invoke (single mode)" })),
  task: Type.Optional(Type.String({ description: "Task to delegate (single mode)" })),
  tasks: Type.Optional(
    Type.Array(TaskItem, { description: "Array of {agent, task} for parallel execution" }),
  ),
  chain: Type.Optional(
    Type.Array(ChainItem, {
      description: "Array of {agent, task} for sequential execution with {previous}",
    }),
  ),
  agentScope: Type.Optional(AgentScopeSchema),
  // Security: confirmProjectAgents is NOT exposed as a model-controllable parameter.
  // Project-agent confirmation is enforced via trusted configuration.
  // See Security model section in README.
  cwd: Type.Optional(Type.String({ description: "Working directory (single mode, must be inside workspace)" })),
  timeout: Type.Optional(Type.Number({ description: "Inactivity timeout in ms; aborts after this long with no child activity. Default: 3 min (subagent.idleTimeoutMins). Hard lifetime cap is opt-in via subagent.hardTimeoutMins (default off); herdr panes are additionally capped at 60 min wall clock." })),
  merge: Type.Optional(StringEnum(["3way"] as const, { description: "Single mode: with a worktree-sandboxed agent, apply its diff to the parent checkout via git apply --3way after it completes. Conflicts are reported, not resolved. Default: patch returned only." })),
  instructions: Type.Optional(Type.String({ description: "Bounded repository/task instructions passed to each child (max 16 KB)" })),
  solutionSpace: Type.Optional(Type.String({ description: "Single/parallel mode: how open-ended the child's problem is (design given vs choices open). Feeds model-tier/thinking routing; never mention siblings. e.g. 'one fix: rename, names given' vs 'several retry API shapes; error classes to choose'." })),
  runner: Type.Optional(StringEnum(["sdk", "herdr"] as const, {
    description: 'Execution backend: "sdk" (in-process, lean) or "herdr" (visible interactive pi panes; one tab per agent type, one pane per instance). Default: automatic — herdr TUI inside a herdr pane (HERDR_ENV), rex inside a Rex terminal (REX_SESSION), herdr-app inside a Herdr app/core terminal (HC_TERMINAL_ID), otherwise sdk.',
  })),
  abortOnFailure: Type.Optional(Type.Boolean({ description: "In parallel mode, cancel remaining tasks when one fails. Default: false.", default: false })),
});

// ---------------------------------------------------------------------------
// Details type
// ---------------------------------------------------------------------------

interface SubagentDetails {
  mode: "single" | "parallel" | "chain";
  agentScope: AgentScope;
  projectAgentsDir: string | null;
  results: SubAgentResult[];
  /** Set when a background task was started (single mode + background:true). */
  backgroundTaskId?: string;
  /** Set when the run was delegated to a visible-pane backend. */
  runner?: "herdr" | "herdr-app" | "rex";
}

// ---------------------------------------------------------------------------
// Cold-start catalog retry
// ---------------------------------------------------------------------------

/**
 * Cooldown for the forced catalog refresh. MODULE scope, NOT the execute()
 * closure: a burst of parallel (background) dispatches each get their own
 * closure, so per-call state would let every one fire a forced network
 * refresh — exactly the burst we rate-limit against. Classifier-module
 * precedent (`lastForcedRefresh`).
 */
let lastCatalogRefresh = 0;

/** Test hook: clear the cooldown (module state outlives a test). */
export function resetCatalogRefreshCooldown(): void {
  lastCatalogRefresh = 0;
}

/**
 * The router catalog's network pull races session start, so the FIRST dispatch
 * of a session can miss every candidate ("Model not found"). On a resolve miss,
 * one forced refresh + retry — rate-limited by {@link lastCatalogRefresh}.
 * Exported for tests.
 */
export async function resolveModelWithColdStartRetry(
  ctx: ExtensionContext,
  candidates: readonly string[],
): Promise<ResolvedModel> {
  let resolved = await resolveModel(candidates, ctx.model, ctx.modelRegistry);
  if (resolved.model) return resolved;
  if (Date.now() - lastCatalogRefresh > 60_000) {
    lastCatalogRefresh = Date.now();
    try {
      await ctx.modelRegistry.refresh({ force: true });
    } catch {
      /* offline/endpoint down — the caller's error path still fires */
    }
    resolved = await resolveModel(candidates, ctx.model, ctx.modelRegistry);
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  let currentCtx: ExtensionContext | undefined;

  // Live progress widget — fed by threadStore subscriptions (per SDK event).
  const widget: TaskWidgetController = createTaskWidgetController(
    () => threadStore.getAllThreads(),
    (listener) => threadStore.subscribe(listener),
  );

  // Resolve bundled agents directory relative to this module file
  // (upstream: extensions/index.ts → ../agents; ceulen module: ./agents)
  const bundledAgentsDir = path.resolve(__dirname, "agents");

  // The review skill ships via its OWN resources_discover dir (munin/cron
  // pattern) so the kill-switch gates it: disabled subagent module ⇒ factory
  // never runs ⇒ no review skill registered. The skill dispatches THIS
  // module's reviewer agent, so it lives and dies with the module.
  pi.on("resources_discover", () => ({
    skillPaths: [path.join(skillsRoot(), "review")],
  }));

  // Invalidate agent cache + clear thread store on session replacement.
  pi.on("session_start", (event, ctx) => {
    currentCtx = ctx;
    // A child session's start must not wipe the HOST's MODULE-scope state:
    // threadStore (live widget rows) or the trusted-agent-dir cache — and its
    // factory instance legitimately keeps its own currentCtx for sub-dispatch.
    // Everything below is module-scope or process-wide (history file, git
    // sweeps, the /config bridge) and stays host-owned.
    if (isChildSession(ctx.sessionManager)) return;
    if (event.reason === "reload") invalidateAgentCache();
    threadStore.clear();
    trustedProjectAgentDirs.clear();
    // /config bridge: live registry + discovered agent names (advisor pattern).
    setSubagentBridge({
      registry: ctx?.modelRegistry,
      agentNames: () => discoverAgents(ctx?.cwd ?? process.cwd(), "both", bundledAgentsDir).agents.map((a) => a.name),
    });
    // Clear any widget from a prior session.
    if (ctx.mode === "tui") widget.clearWidgetIfIdle(ctx);
    // Reclaim crashed runs' worktree sandboxes (fire-and-forget: never blocks
    // startup; a no-.pi-worktrees repo costs one rev-parse).
    void sweepStaleWorktrees(ctx.cwd).catch(() => { /* best effort */ });
    // Mark prior-session running tasks as interrupted (we can't resume them),
    // but keep entries for background tasks still live in this process — only
    // shutdown aborts them, so a session reload must not mislabel them.
    // ponytail: honest about the in-process ceiling — no live-session resume.
    try {
      const liveBgIds = new Set(getAllBackgroundTasks().map((t) => t.id));
      markInterruptedOnRestart(path.join(ctx.cwd, CONFIG_DIR_NAME), liveBgIds);
    } catch { /* history file not writable — non-fatal */ }
  });

  // Clear the widget + abort background tasks on shutdown.
  pi.on("session_shutdown", (_event, ctx) => {
    if (isChildSession(ctx.sessionManager)) return;
    widget.dispose();
    clearBackgroundTasks();
  });

  // Inject available agent catalog into system prompt for semantic auto-delegation
  pi.on("before_agent_start", async (event) => {
    const ctx = currentCtx;
    const discovery = discoverAgents(ctx?.cwd ?? process.cwd(), "both", bundledAgentsDir);
    const projectTrusted = ctx?.isProjectTrusted?.() ?? false;
    // Security: project agents are repo-controlled (untrusted until the user
    // approves them). Never let their description text reach the parent's
    // system prompt unless the project is trusted — same gate as AGENTS.md.
    const catalogAgents = discovery.agents.filter(
      (agent) => projectTrusted || agent.source !== "project",
    );
    const rolesCfg = readSubagentRoles(ctx);
    const catalog = catalogAgents
      .map((agent) => {
        const modelInfo = ` (models: ${describeAgentModels(agent, rolesCfg)})`;
        const thinkingInfo = effectiveAgentThinking(agent, rolesCfg) ? `, thinking: ${effectiveAgentThinking(agent, rolesCfg)}` : "";
        const sandboxInfo = agent.sandbox ? `, sandbox: ${agent.sandbox}` : "";
        // ponytail: one-line inheritance hint; the model picks agents by description, this just sets expectations.
        const toolsInfo = agent.tools ? `, tools: ${agent.tools.join(", ")}` : ", tools: inherits all parent tools";
        return `- **${agent.name}**: ${agent.description}${modelInfo}${thinkingInfo}${sandboxInfo}${toolsInfo}`;
      })
      .join("\n");
    return {
      systemPrompt:
        event.systemPrompt +
        `\n\n## Available Subagents\n${catalog}\n\n` +
        "The subagent tool can delegate tasks to these specialized agents with isolated context. " +
        "Use for read-heavy exploration, parallel analysis, or work that would flood the main context.\n" +
        "Agents marked `inherits all parent tools` can use web, Serena, Munin, and other extensions the main agent has; " +
        "agents with an explicit tool list are leaner and restricted to those tools.\n" +
        "Prefer **scout** and **tester** for cheap routine work. " +
        "Prefer **worker** for normal coding. " +
        "Prefer **planner** and **reviewer** for consequential reasoning. " +
        "Delegation gates: never outsource the top-level plan or slice design; fan only genuine slices " +
        "(never delegate ONE slice — do it yourself); never babysit — spawn, keep working, read the delivered result; " +
        "do NOT delegate single-file small edits or quick greps. " +
        "Modes: single, parallel (max 8 tasks, 4 concurrent), chain.",
    };
  });

  // Register renderer for background-task completion (follow-up turn).
  pi.registerMessageRenderer?.("ceulen-subagent-complete", (message, _opts, theme) => {
    const d = (message.details ?? {}) as {
      agent?: string; status?: string; summary?: string; full_output?: string;
      elapsed_ms?: number; model?: string; thinking?: string; usage?: { turns?: number; cost?: number };
    };
    const fg = theme.fg.bind(theme);
    const isErr = d.status && d.status !== "completed";
    const icon = isErr ? fg("error", "✗") : fg("success", "✓");
    const container = new Container();
    const agentColor = "accent";
    container.addChild(new Text(
      `${icon} ${fg(agentColor, theme.bold(d.agent ?? "subagent"))} ${fg("muted", `[background · ${d.status ?? "done"}]`)}`,
      0, 0,
    ));
    if (d.full_output) {
      const md = new Markdown(d.full_output.trim(), 0, 0, getMarkdownTheme());
      for (const line of md.render(100)) {
        container.addChild(new Text(line, 0, 0));
      }
    }
    const usageParts: string[] = [];
    if (d.usage?.turns) usageParts.push(`${d.usage.turns} turn${d.usage.turns > 1 ? "s" : ""}`);
    if (d.usage?.cost) usageParts.push(`$${d.usage.cost.toFixed(4)}`);
    if (d.elapsed_ms) {
      const secs = Math.round(d.elapsed_ms / 1000);
      usageParts.push(`${secs}s`);
    }
    if (d.model) usageParts.push(d.model);
    if (d.thinking) usageParts.push(`think:${d.thinking}`);
    if (usageParts.length > 0) {
      container.addChild(new Text(fg("dim", usageParts.join(" · ")), 0, 0));
    }
    return container;
  });

  // /review verdict entry (/diff needs no entry in the TUI — its view IS the
  // output, but the json-mode branch persists one so the command is not silent
  // in a stream host; both need a renderer or the entry is invisible on a later
  // TUI resume).
  pi.registerEntryRenderer?.("ceulen-review", (entry: any, _opts: any, theme: any) =>
    renderReviewEntry((entry?.data ?? {}) as Parameters<typeof renderReviewEntry>[0], theme));
  pi.registerEntryRenderer?.("ceulen-diff", (entry: any, _opts: any, theme: any) => {
    const container = new Container();
    const text = String((entry?.data as { text?: unknown } | undefined)?.text ?? "");
    container.addChild(new Text(theme.fg("accent", theme.bold("Diff")), 0, 0));
    for (const line of text.split("\n")) container.addChild(new Text(theme.fg("text", line), 0, 0));
    return container;
  });

  pi.registerCommand("subagent", {
    description: "Configure model roles (/subagent), list agents (/subagent list), agent details (/subagent <name>), role detail (/subagent @role), reload definitions (/subagent reload), history (/subagent history), worktree sandboxes (/subagent worktrees [clean])",
    getArgumentCompletions: (prefix) => {
      const ctx = currentCtx;
      const keywords = ["list", "all", "agents", "roles", "reload", "refresh", "history", "worktrees"];
      const vocab = [...keywords];
      if (ctx) {
        const discovery = discoverAgents(ctx.cwd, "both", bundledAgentsDir);
        vocab.push(...discovery.agents.map((a) => a.name));
        try { vocab.push(...Object.keys(readSubagentRoles(ctx).roles).map((r) => `@${r}`)); } catch { /* roles optional */ }
      }
      const q = prefix.trim().toLowerCase();
      const items = vocab.filter((v) => v.toLowerCase().startsWith(q))
        .map((v) => ({ value: v, label: v, description: keywords.includes(v) ? "subagent command" : "agent / role" }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const cmd = args.trim().toLowerCase();
      const discovery = discoverAgents(ctx.cwd, "both", bundledAgentsDir);

      // /subagent worktrees [clean] — worktree sandbox inventory + GC.
      if (cmd === "worktrees" || cmd.startsWith("worktrees ")) {
        const force = cmd.includes("clean");
        const ownerLabel = async (): Promise<string> => {
          const base = path.join(path.resolve(ctx.cwd), WORKTREE_DIR_NAME);
          let entries: string[] = [];
          try { entries = (await fs.readdir(base)).filter((e) => e !== ".gitignore" && !e.endsWith(OWNER_SUFFIX)); } catch { return "No worktree sandboxes."; }
          if (entries.length === 0) return "No worktree sandboxes.";
          const lines = await Promise.all(entries.map(async (entry) => {
            let owner: WorktreeOwner | undefined;
            try { owner = JSON.parse(await fs.readFile(path.join(base, `${entry}.owner.json`), "utf8")) as WorktreeOwner; } catch { /* stale/legacy */ }
            const state = !owner ? "stale (no marker)"
              : pidAlive(owner.pid) ? `live (pid ${owner.pid})`
              : `dead (pid ${owner.pid}, ${Math.round((Date.now() - (owner.createdAt ?? Date.now())) / 60000)}min old)`;
            return `  ${entry} — ${state}`;
          }));
          return `Worktree sandboxes (${entries.length}):
${lines.join("\n")}`;
        };
        const result = force ? await sweepStaleWorktrees(ctx.cwd, undefined, { force: true }) : null;
        const listing = await ownerLabel();
        const sweepLine = result ? `\n\nSwept ${result.removed.length} stale sandbox(es): ${result.removed.map((r) => path.basename(r)).join(", ") || "none"}.` : "\n\n(/subagent worktrees clean to sweep stale entries)";
        pi.sendMessage({ customType: "ceulen-subagent", content: `${listing}${sweepLine}`, display: true });
        return;
      }

      // /subagent history — list recent task delegations (durable metadata).
      if (cmd === "history" || cmd === "hist") {
        const piDir = path.join(ctx.cwd, CONFIG_DIR_NAME);
        const entries = readHistory(piDir)
          .sort((a, b) => (b.completedAt ?? b.startedAt) - (a.completedAt ?? a.startedAt))
          .slice(0, 20);
        if (entries.length === 0) {
          pi.sendMessage({
            customType: "ceulen-subagent",
            content: "No task history yet. History is recorded when subagent tasks complete.",
            display: true,
          });
          return;
        }
        const lines = entries.map((e) => {
          const time = new Date(e.startedAt).toLocaleString();
          const statusIcon = e.status === "completed" ? "✓" : e.status === "interrupted" ? "⚠" : "✗";
          const bg = e.background ? " [bg]" : "";
          const summary = e.summary ? ` — ${e.summary.slice(0, 60)}` : "";
          const routed = e.model ? ` · ${e.model}${e.thinking ? ` (${e.thinking})` : ""}` : "";
          const advisor = e.advisorRounds ? ` · advisor:${e.advisorRounds} revision${e.advisorRounds > 1 ? "s" : ""}` : "";
          return `  ${statusIcon} ${e.agent}${bg} · ${time}${routed}${advisor}${summary}`;
        });
        pi.sendMessage({
          customType: "ceulen-subagent",
          content: `Recent task history (${entries.length}${entries.length === 20 ? "+" : ""}):\n${lines.join("\n")}\n\nFile: ${getHistoryPath(piDir)}`,
          display: true,
        });
        return;
      }

      const openRolesSummary = async (): Promise<void> => {
        // Roles editor lives in the central /config (Tasks tab → Subagents);
        // headless/bare /subagent prints the effective mapping instead.
        const rolesCfg = readSubagentRoles(ctx);
        const lines = discovery.agents.map((a) => `  ${a.name.padEnd(16)} ${describeAgentModels(a, rolesCfg)}`);
        pi.sendMessage({
          customType: "ceulen-subagent",
          content: [
            "Model roles (edit via /config → Tasks → Subagents, or ~/.pi/agent/settings.json → subagent.roles):",
            ...Object.entries(rolesCfg.roles).map(([name, chain]) =>
              `  @${name} = ${Array.isArray(chain) ? chain.join(", ") : chain}`),
            "",
            "Effective models per agent:",
            ...lines,
          ].join("\n"),
          display: true,
        });
        return;
      };

      if (cmd === "roles") {
        await openRolesSummary();
        return;
      }

      if (cmd === "reload" || cmd === "refresh") {
        invalidateAgentCache();
        const fresh = discoverAgents(ctx.cwd, "both", bundledAgentsDir);
        const list = formatAgentList(fresh.agents, 20);
        const extra = list.remaining > 0 ? `\n  ... +${list.remaining} more` : "";
        const dirs = fresh.projectAgentsDir ? `project: ${fresh.projectAgentsDir}` : "no project agents dir";
        const diagText = fresh.diagnostics.length > 0
          ? "\n\nWarnings:\n" + fresh.diagnostics.map(d => `  - [${d.severity}] ${d.filePath}: ${d.issue}`).join("\n")
          : "";
        pi.sendMessage({
          customType: "ceulen-subagent",
          content: `Agent definitions reloaded.\n\nAvailable agents (${fresh.agents.length}):\n  ${list.text}${extra}${diagText}\n\nDirectories searched:\n  user: ${path.join(getAgentDir(), "agents")}\n  ${dirs}\n  bundled: ${bundledAgentsDir}`,
          display: true,
        });
        ctx.ui.notify("Agent definitions reloaded", "info");
        return;
      }

      // Handle listing keywords before agent lookup
      if (cmd === "all" || cmd === "list" || cmd === "agents") {
        const list = formatAgentList(discovery.agents, 20);
        const extra = list.remaining > 0 ? `\n  ... +${list.remaining} more` : "";
        const dirs = discovery.projectAgentsDir ? `\n  project: ${discovery.projectAgentsDir}` : "";
        const diagText = discovery.diagnostics.length > 0
          ? "\n\nWarnings:\n" + discovery.diagnostics.map(d => `  - [${d.severity}] ${d.filePath}: ${d.issue}`).join("\n")
          : "";
        pi.sendMessage({
          customType: "ceulen-subagent",
          content: `Available agents (${discovery.agents.length}):\n  ${list.text}${extra}${diagText}\n\nScopes searched:\n  user: ${path.join(getAgentDir(), "agents")}${dirs}\n  bundled: ${bundledAgentsDir}\n\nUse /subagent <name> for agent details, /subagent @role for role detail, /subagent reload to refresh.`,
          display: true,
        });
        return;
      }

      if (cmd) {
        // Show details for a specific agent; fall back to a role detail view
        // when the name matches a model role (e.g. "/subagent coder").
        const agent = discovery.agents.find(
          (a) => a.name.toLowerCase() === cmd,
        );
        if (!agent) {
          const rolesCfg = readSubagentRoles(ctx);
          const arg = args.trim().toLowerCase();
          const roleName = arg.startsWith("@") ? arg.slice(1) : arg;
          // Resolve the role key case-insensitively (role names are free-form).
          const roleKey = Object.keys(rolesCfg.roles).find((k) => k.toLowerCase() === roleName);
          const roleChain = roleKey !== undefined ? rolesCfg.roles[roleKey] : undefined;
          const role = roleKey !== undefined && roleChain !== undefined
            ? { key: roleKey, chain: roleChain }
            : undefined;
          if (role) {
            const { key, chain } = role;
            const chainText = Array.isArray(chain) ? chain.join(" → ") : String(chain);
            const users = discovery.agents.filter((a) => getModelCandidates(a).some((c) => c.toLowerCase().split(":")[0] === `@${key.toLowerCase()}`));
            const overrides = Object.entries(rolesCfg.agentModels).filter(([, v]) => v.toLowerCase().split(":")[0] === `@${key.toLowerCase()}`);
            const defaultText = DEFAULT_ROLES[key] !== undefined
              ? (Array.isArray(DEFAULT_ROLES[key]) ? (DEFAULT_ROLES[key] as string[]).join(" → ") : String(DEFAULT_ROLES[key]))
              : "(custom role)";
            pi.sendMessage({
              customType: "ceulen-subagent",
              content: [
                `Role: @${key}`,
                `Chain: ${chainText} → parent fallback`,
                `Default: ${defaultText}`,
                users.length > 0 ? `Agents using @${key}: ${users.map((a) => a.name).join(", ")}` : `No agent references @${key} yet`,
                overrides.length > 0 ? `Overrides via @${key}: ${overrides.map(([n]) => n).join(", ")}` : "",
                "",
                `Edit with /subagent (roles editor) or ~/.pi/agent/settings.json → subagent.roles.`,
              ].filter(Boolean).join("\n"),
              display: true,
            });
            return;
          }
          ctx.ui.notify(`Unknown agent: "${args.trim()}". Use /subagent list to list all.`, "error");
          return;
        }
        const rolesCfg = readSubagentRoles(ctx);
        pi.sendMessage({
          customType: "ceulen-subagent",
          content: [
            `Agent: ${agent.name} (${agent.source})`,
            `Description: ${agent.description}`,
            `Models: ${describeAgentModels(agent, rolesCfg)}`,
            `Thinking: ${effectiveAgentThinking(agent, rolesCfg) || "off"}${rolesCfg.agentThinking[agent.name] ? " (settings override)" : ""}`,
            `Tools: ${agent.tools?.join(", ") || "all default"}`,
            `Source file: ${agent.filePath}`,
            "",
            "--- System Prompt ---",
            agent.systemPrompt,
          ].join("\n"),
          display: true,
        });
        return;
      }

      // Bare /subagent — print the effective role mapping (editor lives in /config).
      await openRolesSummary();
    },
  });

  /** Map AgentColor (from agent frontmatter) to ThemeColor (for pi TUI). */
  const AGENT_TO_THEME_COLOR: Record<AgentColor, ThemeColor> = {
    red: "error",
    blue: "accent",
    green: "success",
    yellow: "warning",
    purple: "syntaxType",
    orange: "syntaxString",
    pink: "customMessageLabel",
    cyan: "syntaxVariable",
  };

  /** Resolve agent-defined color to a valid ThemeColor for thread creation. */
  const agentToThemeColor = (agentName: string): ThemeColor | undefined => {
    const ctx = currentCtx;
    if (!ctx) return undefined;
    const agent = discoverAgents(ctx.cwd, "both", bundledAgentsDir).agents.find(a => a.name === agentName);
    return agent?.color ? AGENT_TO_THEME_COLOR[agent.color] : undefined;
  };

  /** Look up agent color by name for TUI rendering. */
  const resolveAgentColor = (name: string): ThemeColor => {
    const ctx = currentCtx;
    if (!ctx) return "accent";
    const found = discoverAgents(ctx.cwd, "both", bundledAgentsDir).agents.find(a => a.name === name);
    return found?.color ? AGENT_TO_THEME_COLOR[found.color] : "accent";
  };

  /**
   * Effective runner across ALL THREE visible-pane backends.
   *
   * herdr TUI (`HERDR_ENV=1`, `herdr` CLI) keeps its exact existing semantics
   * (lib/herdr.ts resolveEffectiveRunner: explicit params, errors, probe).
   * rex (`REX_SESSION`, `rex` CLI) and herdr-app (`HC_TERMINAL_ID`,
   * `herdr-app` + `hc`) are AUTO fallbacks: when no explicit runner was named
   * and the TUI path did not claim the call, delegate to that backend's panes.
   * Both markers are independent (Rex sets REX_SESSION, herdr-core sets
   * HC_TERMINAL_ID) and either can be present alone, so each probe stands on
   * its own. An explicit `runner:"herdr"` never silently re-routes — its
   * "not running inside herdr" error stays.
   */
  async function resolveRunner(
    requested: "sdk" | "herdr" | undefined,
    subagentSettings: { herdr?: unknown } | undefined,
  ): Promise<{ runner: RunnerKind; error?: string }> {
    const tui = await resolveEffectiveRunner(requested, subagentSettings, herdrCli.exec);
    if (tui.runner === "herdr" || tui.error || requested !== undefined) return tui;
    if (rexEnvDetected() && !rexDisabled(subagentSettings) && await probeRexBinary(rexCli.exec)) {
      return { runner: "rex" };
    }
    if (!herdrAppEnvDetected() || herdrAppDisabled(subagentSettings)) return tui;
    if (!await probeHerdrAppBinary(herdrAppCli.exec)) return tui;
    return { runner: "herdr-app" };
  }

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: [
      "Delegate tasks to specialized subagents with isolated context (SDK-based, minimal overhead).",
      "Modes: single (agent + task), parallel (tasks array, max 8, 4 concurrent), chain (sequential with {previous}).",
      "Task control: operation \"status\" or \"cancel\" with taskId inspects/cancels an existing background task without starting an agent.",
      "Background: single mode accepts background:true to run detached; completion arrives as a follow-up turn.",
      `Default agent scope is "user" (from ${path.join(getAgentDir(), "agents")}).`,
      `To enable project-local agents in ${CONFIG_DIR_NAME}/agents, set agentScope: "both" or "project".`,
    ].join(" "),
    parameters: SubagentParams,
    promptSnippet: "Delegate tasks to specialized sub-agents with automatic role-based model routing",
    promptGuidelines: [
      "Use subagent to delegate work that would flood the main context with search results or file contents.",
      "Modes: single {agent, task}, parallel {tasks: [...]} (max 8, 4 concurrent), chain {chain: [...]} (sequential with {previous}).",
      "Bundled agents: scout (fast recon), tester (verification), worker (implementation), planner (planning), reviewer (review). Model tier + thinking are auto-routed per task via the classifier; roles pin the pools (/config → Tasks → Subagents).",
      "For background single tasks use background:true — you will be notified on completion; DO NOT poll or sleep.",
      'Task control by taskId: operation "status" (snapshot + liveness age), "wait" (block until settled or waitTimeoutMs, then snapshot), "cancel" (abort). A task producing output is NEVER hard-killed; only total silence (idle timeout) aborts it. "STALLED" in a snapshot means no child activity — cancel it or keep waiting.',
      "Set solutionSpace when a task's openness isn't obvious from its text — it feeds tier/thinking routing.",
      "Inside herdr (TUI or app) or Rex, a single dispatch that names neither runner nor background may be sent to background by the task classifier (long/self-contained work) — pass runner or background explicitly to force one.",
      "Worktree-sandboxed agents return their diff as a patch block in the result; pass merge: \"3way\" to auto-apply it to the parent checkout (git apply --3way; conflicts reported, never silently resolved).",
      `Runner: "sdk" runs agents in-process (lean, default outside a multiplexer); "herdr" delegates to visible interactive pi panes (one tab per agent type, one pane per instance) — the default inside the herdr TUI (HERDR_ENV), inside a Herdr app/core terminal (HC_TERMINAL_ID, via herdr-app + hc), and inside a Rex terminal (REX_SESSION, via the rex CLI). Pane children share the working tree and skip worktree isolation; background:true always uses the sdk runner.`,
      "Use /subagent list to list all available agents, /subagent <name> for agent details, /subagent @role for role detail.",
    ],
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      // Surface env-var timeout warnings collected at module load. The
      // interactive TUI swallows module-load stderr, so notify on launch.
      for (const msg of flushWarnings()) {
        ctx.ui?.notify?.(msg, "warning");
      }
      const agentScope: AgentScope = params.agentScope ?? "user";
      const discovery = discoverAgents(ctx.cwd, agentScope, bundledAgentsDir);
      const agents = discovery.agents;

      // Trusted configuration — never from tool params.
      const trusted = getTrustedConfig(ctx);
      const confirmProjectAgents = !trusted.allowUnconfirmedProjectAgents;
      const allowExternalCwd = trusted.allowExternalCwd;

      // Resolve workspace root for cwd validation.
      const workspaceRoot = ctx.cwd;

      const hasChain = (params.chain?.length ?? 0) > 0;
      const hasTasks = (params.tasks?.length ?? 0) > 0;
      const hasSingle = Boolean(params.agent && params.task);
      const modeCount = Number(hasChain) + Number(hasTasks) + Number(hasSingle);

      // Runner resolution: explicit param wins; default auto-detects herdr
      // (HERDR_ENV=1 + herdr binary answering, unless subagent.herdr:"off"
      // or the PI_SUBAGENT_HERDR=off child recursion guard). Task-control
      // operations and background runs never dispatch via herdr — skip the
      // binary probe entirely.
      const skipRunnerResolution = params.runner === undefined &&
        (params.operation !== undefined || params.background === true);
      const runnerResolved = skipRunnerResolution
        ? { runner: "sdk" as const }
        : await resolveRunner(params.runner, (ctx as any).settings?.subagent ?? {});
      if (runnerResolved.error) {
        return {
          content: [{ type: "text", text: runnerResolved.error }],
          details: { mode: "single" as const, agentScope, projectAgentsDir: discovery.projectAgentsDir, results: [] },
          isError: true,
        };
      }
      // background:true always runs the in-process SDK runner (herdr tasks are
      // foreground) — keep the details stamp honest.
      const runnerKind: RunnerKind = params.background ? "sdk" : runnerResolved.runner;
      const herdrActive = runnerKind !== "sdk";

      // Worktree isolation / merge:"3way" is an SDK-runner feature — herdr
      // children share the parent's working tree, so a silent drop would turn
      // an explicit isolation request into unmerged edits in the shared tree.
      // Covers explicit merge params AND agent-level sandbox:"worktree".
      const requestedMerge = params.merge || params.tasks?.some((t) => t.merge) || params.chain?.some((c) => c.merge);
      const worktreeAgentRequested = [params.agent, ...(params.tasks ?? []).map((t) => t.agent), ...(params.chain ?? []).map((c) => c.agent)]
        .some((n) => agents.find((a) => a.name === n)?.sandbox === "worktree");
      if (herdrActive && (requestedMerge || worktreeAgentRequested)) {
        return {
          content: [{ type: "text", text: `Worktree isolation${requestedMerge ? " / merge:\"3way\"" : ""} requires runner:"sdk" — herdr/herdr-app/rex children share the parent's working tree. Re-run with runner:"sdk"${requestedMerge ? " or drop merge" : ""}.` }],
          details: { mode: "single" as const, agentScope, projectAgentsDir: discovery.projectAgentsDir, results: [] },
          isError: true,
        };
      }

      const makeDetails =
        (mode: "single" | "parallel" | "chain") =>
        (results: SubAgentResult[]): SubagentDetails => ({
          mode,
          agentScope,
          projectAgentsDir: discovery.projectAgentsDir,
          results,
          runner: herdrActive ? runnerKind : undefined,
        });

      // Task-control results (operation status/cancel) describe an existing
      // background task — they ran nothing themselves, so they must not
      // inherit the ambient herdr stamp (a status lookup of an SDK task would
      // otherwise be labeled runner:"herdr").
      const opDetails = (): SubagentDetails => {
        const details = makeDetails("single")([]);
        details.runner = undefined;
        return details;
      };

      // Validate execution request before any processing.
      const validationErrors = validateExecutionRequest({
        agentName: params.agent,
        task: params.task,
        tasks: params.tasks,
        chain: params.chain,
        timeout: params.timeout,
      });
      if (validationErrors.length > 0) {
        const errorMessages = validationErrors.map((e) => `  • ${e.field}: ${e.message}`).join("\n");
        return {
          content: [{ type: "text", text: `Invalid parameters:\n${errorMessages}` }],
          details: opDetails(),
          isError: true,
        };
      }

      // Control requests (status/cancel) legitimately have no mode — handle
      // them before the mode-count validation rejects them.
      if (params.operation === "status" || params.operation === "cancel" || params.operation === "wait") {
        const taskId = params.taskId;
        if (!taskId) {
          return {
            content: [{ type: "text" as const, text: `Missing taskId for operation "${params.operation}". Provide the taskId returned when the task was started.` }],
            details: opDetails(),
            isError: true,
          };
        }
        const bgTask = getBackgroundTask(taskId);
        if (params.operation === "status" || params.operation === "wait") {
          // wait: block until the task settles or the wait window ends, then
          // return the same snapshot status returns — early-exit on settle.
          if (params.operation === "wait" && bgTask?.status === "running") {
            const waitMs = Math.min(Math.max(params.waitTimeoutMs ?? 60_000, 1000), 600_000);
            const deadline = Date.now() + waitMs;
            while (bgTask.status === "running" && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 500));
              if (signal?.aborted) break;
            }
          }
          if (!bgTask) {
            // Evicted after the 60s post-completion retention — fall back to
            // the durable history so a finished task doesn't read as "never existed".
            // Background entries only: foreground fg-* ids write a running
            // entry at start, so a completed fg task is upserted WITHOUT the
            // background flag and never matches this filter.
            const hist = readHistory(path.join(ctx.cwd, CONFIG_DIR_NAME)).find((e) => e.id === taskId && e.background);
            if (hist) {
              const terminal = hist.status === "completed" || hist.status === "failed" || hist.status === "aborted" || hist.status === "timeout";
              const paren = terminal
                ? "finished — no longer retained in memory"
                : `history shows ${hist.status} — not live in this session`;
              const lines = [
                `Task ${hist.id} (${hist.agent}): ${hist.status} (${paren})`,
                `Task: ${hist.task}`,
              ];
              if (hist.summary) lines.push(`Summary: ${hist.summary}`);
              return { content: [{ type: "text" as const, text: lines.join("\n") }], details: opDetails() };
            }
            return { content: [{ type: "text" as const, text: `No background task with id "${taskId}".` }], details: opDetails() };
          }
          const snap = snapshotTask(bgTask);
          const lines = [
            `Task ${snap.id} (${snap.agent}): ${snap.status}`,
            `Elapsed: ${Math.round(snap.elapsedMs / 1000)}s`,
            `Task: ${snap.task}`,
          ];
          if (snap.result) {
            lines.push(`Output: ${String(snap.result.output).slice(0, 2000)}`);
            if (snap.result.patchLines) lines.push(`Patch: ${snap.result.patchLines} diff lines (worktree)`);
          } else {
            // Liveness from the thread store's last SDK-event timestamp: a low
            // age means the child has a pulse; a high age means it is stalled
            // (the idle timer will abort it at subagent.idleTimeoutMins).
            const thread = threadStore.getThread(bgTask.threadId);
            const lastEventAt = thread?.lastActivityAt ?? thread?.createdAt;
            const idleForS = lastEventAt ? Math.round((Date.now() - lastEventAt) / 1000) : null;
            const liveness = idleForS === null
              ? "(still running)"
              : idleForS <= 30
                ? `(still running — last activity ${idleForS}s ago)`
                : `(still running — STALLED: no child activity for ${idleForS}s; it will be aborted by the idle timeout) — call again with operation "cancel" to stop it now, or keep waiting`;
            lines.push(liveness);
          }
          return { content: [{ type: "text" as const, text: lines.join("\n") }], details: opDetails() };
        }

        // cancel
        const result = cancelBackgroundTask(taskId);
        if (result.outcome === "not_found") {
          return { content: [{ type: "text" as const, text: `No background task with id "${taskId}".` }], details: opDetails(), isError: true };
        }
        if (result.outcome === "already_done") {
          return { content: [{ type: "text" as const, text: `Task ${taskId} already finished (${result.task?.status}).` }], details: opDetails() };
        }
        return { content: [{ type: "text" as const, text: `Cancelled background task ${taskId}.` }], details: opDetails() };
      }

      // Validate: exactly one mode
      if (modeCount !== 1) {
        const available = agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
        return {
          content: [
            {
              type: "text",
              text: [
                "Invalid parameters. Provide exactly one mode:",
                "  single: { agent, task }",
                "  parallel: { tasks: [...] }",
                "  chain: { chain: [...] }",
                `Available agents: ${available}`,
              ].join("\n"),
            },
          ],
          details: makeDetails("single")([]),
          isError: true,
        };
      }

      // Handle project-local agent confirmation
      // Security: confirmation policy comes from trusted config, never from tool params.
      if (agentScope === "project" || agentScope === "both") {
        const requestedAgentNames = new Set<string>();
        if (params.chain) for (const s of params.chain) requestedAgentNames.add(s.agent);
        if (params.tasks) for (const t of params.tasks) requestedAgentNames.add(t.agent);
        if (params.agent) requestedAgentNames.add(params.agent);

        const projectAgentsRequested = Array.from(requestedAgentNames)
          .map((name) => agents.find((a) => a.name === name))
          .filter((a): a is AgentConfig => a?.source === "project");

        if (projectAgentsRequested.length > 0) {
          if (confirmProjectAgents) {
            const dir = discovery.projectAgentsDir ?? "(unknown)";
            if (trustedProjectAgentDirs.has(dir)) {
              // Previously approved "Trust for this session" for this agents dir.
            } else if (ctx.hasUI) {
              const names = projectAgentsRequested.map((a) => a.name).join(", ");
              const choice = await ctx.ui.select(
                `Run project-local agents?\n\nAgents: ${names}\nSource: ${dir}\n\nProject agents are repo-controlled. Only continue for trusted repositories.`,
                ["Allow once", "Trust for this session", "Deny"],
              );
              if (choice !== "Allow once" && choice !== "Trust for this session") {
                return {
                  content: [{ type: "text", text: "Canceled: project-local agents not approved." }],
                  details: makeDetails(hasChain ? "chain" : hasTasks ? "parallel" : "single")([]),
                };
              }
              if (choice === "Trust for this session") trustedProjectAgentDirs.add(dir);
            } else {
              // Fail closed in headless sessions.
              return {
                content: [{
                  type: "text",
                  text: "Project agents require explicit user approval. "
                    + "Enable the trusted project-agent setting to use them in headless mode.",
                }],
                details: makeDetails(hasChain ? "chain" : hasTasks ? "parallel" : "single")([]),
              };
            }
          }
          // else: allowUnconfirmedProjectAgents is true — skip confirmation.
        }
      }

      const modelRegistry = ctx.modelRegistry;
      const modelRuntime = (modelRegistry as any).runtime;
      const authStorage = (modelRegistry as any).authStorage;

      // Roles + routing + timeouts are read once per execute() call so every
      // child in this run sees a consistent mapping (settings-driven — a
      // /config save applies live, no /reload).
      const rolesCfg: RolesConfig = readSubagentRoles(ctx);
      const subSettings = readSubagentSettings(ctx);

      // Parent session's registered tool names. Agents that omit `tools` inherit
      // the full set (minus the denylist); agents with an explicit `tools` line
      // are validated against built-ins ∪ this set.
      const parentToolNames = pi.getAllTools().map((t) => t.name);
      const projectTrusted = ctx.isProjectTrusted();

      // Helper: resolve a safe child working directory.
      function resolveChildCwd(childCwd: string | undefined): string {
        const safe = resolveSafeCwd({ workspaceRoot, childCwd, allowExternalCwd });
        if (safe.error) {
          throw new Error(safe.error);
        }
        return safe.path;
      }

      // Helper: stable history id for a foreground run (shared between the
      // running entry written at start and the completion entry).
      function makeForegroundHistoryId(startedAt: number): string {
        return `fg-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      }

      // Helper: record a running foreground task so a crash mid-run shows as
      // "interrupted" after restart (completion upserts by id and replaces it).
      function recordForegroundStart(entryId: string, agentName: string, taskText: string, startedAt: number): void {
        try {
          appendHistory(path.join(ctx.cwd, CONFIG_DIR_NAME), {
            id: entryId,
            agent: agentName,
            task: taskText,
            status: "running",
            startedAt,
          });
        } catch { /* history file not writable — non-fatal */ }
      }

      // Helper: record a completed foreground task to the history registry.
      // ponytail: best-effort — history is non-fatal metadata for /subagent history.
      function recordForegroundHistory(
        entryId: string,
        agentName: string,
        taskText: string,
        result: SubAgentResult,
        startedAt: number,
        background = false,
      ): void {
        try {
          const output = getFinalOutput(result.messages) || getResultOutput(result) || "";
          const structured = parseStructuredResult(output);
          const status = isFailedResult(result)
            ? result.stopReason === "timeout"
              ? "timeout"
              : result.stopReason === "aborted"
                ? "aborted"
                : "failed"
            : "completed";
          appendHistory(path.join(ctx.cwd, CONFIG_DIR_NAME), {
            id: entryId,
            agent: agentName,
            task: taskText,
            status,
            startedAt,
            completedAt: Date.now(),
            summary: structured.summary,
            background,
            model: result.model,
            thinking: result.thinking,
            advisorRounds: result.advisorRounds,
          });
        } catch { /* history file not writable — non-fatal */ }
      }

      // Helper: validate and normalise tools for an agent. Returns the effective
      // tool list and whether extensions must be loaded (any non-built-in tool).
      function resolveChildTools(agentTools: string[] | undefined, sandbox?: string, readOnly?: boolean): { tools: string[]; loadExtensions: boolean } {
        // Omitted tools => inherit all parent tools (Claude Code model).
        let rawTools = agentTools ?? parentToolNames;
        // sandbox overrides tools: silently strip mutation tools, not an error
        if (sandbox === "read-only") {
          rawTools = rawTools.filter(t => READ_ONLY_TOOLS.includes(t));
          if (rawTools.length === 0) rawTools = [...READ_ONLY_TOOLS];
        }
        const effectiveReadOnly = readOnly || sandbox === "read-only";
        const result = validateAgentTools({ tools: rawTools, readOnly: effectiveReadOnly, availableTools: parentToolNames });
        if (result.errors.length > 0) {
          throw new Error(`Tool validation errors: ${result.errors.join("; ")}`);
        }
        return { tools: result.tools, loadExtensions: needsExtensions(result.tools) };
      }

      // Helper: uniform error SubAgentResult — single source for every
      // hand-rolled failure literal (unknown agent, model exhaustion,
      // validation, herdr delegation, sibling cancellation).
      function makeErrorResult(agentName: string, task: string, message: string, stopReason = "error"): SubAgentResult {
        return {
          agent: agentName, task, exitCode: 1, status: "error", stopReason,
          messages: [], stderr: message,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
          errorMessage: message,
        };
      }

      // Helper: widget progress snapshot from a pane lifecycle state.
      function herdrProgress(agentName: string, task: string, state: string, startedAt: number, timeoutMs: number, kind: "herdr" | "herdr-app" | "rex" = "herdr"): SubAgentProgress {
        const now = Date.now();
        return {
          label: `${kind}: ${state}`,
          at: now,
          elapsedMs: now - startedAt,
          inactivityDeadline: now + timeoutMs,
          hardDeadline: startedAt + timeoutMs,
          result: {
            agent: agentName, task, exitCode: -1, messages: [], stderr: "",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
          },
        };
      }

      // Classifier routing (mode: classify): one Jev round-trip asks tier +
      // effort. Precedence — pins beat dynamic, dynamic beats defaults:
      // agentModels pin skips the call; agentThinking pin skips effort only;
      // the verdict otherwise amends the frontmatter-derived defaults. Shared
      // by the SDK (runOne) and herdr (prepareHerdrOne) runners so the chosen
      // model/thinking never depends on how the child is dispatched.
      async function routedChain(
        agent: AgentConfig,
        task: string,
        solutionSpace?: string,
        precomputed?: RoutingVerdict,
      ): Promise<{ chain: ExpandedCandidates; defaultThinking: SubagentThinkingLevel | undefined; error?: string }> {
        let tierOverride: string[] | undefined;
        let classifierThinking: SubagentThinkingLevel | undefined;
        // A precomputed verdict already carries tier/effort (single-mode
        // dispatch decision) — never ask Jev twice for the same dispatch.
        const verdict = precomputed ?? await classifyTask(ctx, subSettings.routing, agent, task, solutionSpace ?? params.solutionSpace, rolesCfg);
        if (verdict?.applied && verdict.tier) {
          const tierChain = rolesCfg.roles[verdict.tier];
          if (tierChain !== undefined) tierOverride = Array.isArray(tierChain) ? tierChain : [tierChain];
        }
        if (verdict?.applied && verdict.effort) {
          const level = (THINKING_LEVELS as readonly string[]).includes(verdict.effort) ? verdict.effort as SubagentThinkingLevel : undefined;
          if (level) classifierThinking = level;
        }
        const chain = tierOverride
          ? expandModelCandidates(tierOverride, rolesCfg.roles)
          : resolveAgentModelChain(agent, rolesCfg);
        return {
          chain,
          defaultThinking: classifierThinking ?? effectiveAgentThinking(agent, rolesCfg),
          // A typo'd `@alias` must FAIL LOUD: an empty candidate list would
          // otherwise read as "use the parent model" (resolveModel's fallback)
          // and silently dispatch the child on the parent model. Only when
          // NOTHING resolves — one bad entry beside a resolvable chain is a
          // diagnostic, not a dispatch failure. Both runners share this path.
          error: chain.unresolved.length > 0 && chain.candidates.length === 0
            ? `Unresolved model role(s): ${chain.unresolved.join(", ")} — fix the agent frontmatter or subagent.roles.`
            : undefined,
        };
      }

      /** Shared prelude for BOTH visible-pane backends: validate the agent,
       *  route model+thinking, resolve the lifetime cap and the safe cwd.
       *  Keeps the TUI and herdr-app prepares from drifting apart. */
      async function resolvePaneDispatch(
        agentName: string,
        task: string,
        cwd: string | undefined,
        timeoutMs: number | undefined,
        solutionSpace?: string,
        verdict?: RoutingVerdict,
      ): Promise<{
        agentType: string;
        systemPrompt: string;
        model: string;
        thinking?: string;
        tools?: string[];
        readOnly: boolean;
        cwd: string;
        timeoutMs: number;
      } | { error: string }> {
        const agent = agents.find((a) => a.name === agentName);
        if (!agent) return { error: `Unknown agent: "${agentName}".` };
        const { chain: agentChain, defaultThinking, error: chainError } = await routedChain(agent, task, solutionSpace, verdict);
        if (chainError) return { error: chainError };
        const resolved = await resolveModelWithColdStartRetry(ctx, agentChain.candidates);
        if (!resolved.model) {
          return { error: `No model resolved for agent "${agentName}" (tried: ${resolved.attempted.join(", ") || "none"}).` };
        }
        // Pane children run full pi — they need SOME lifetime cap so an
        // unattended pane can't run forever. The IDLE window is NOT a lifetime
        // cap (live incident 2026-10-06: a healthy 13-min chapter write was
        // abandoned at the default 3-min idle window — the pane kept working,
        // the parent read "timeout"). Wall-clock cap = the OPT-IN hard cap;
        // when it is off, the unattended-pane guard is the MAX absolute cap
        // (60 min), NOT the idle window.
        const timeouts = resolveChildTimeouts({ requested: timeoutMs, agentTimeoutMins: agent.timeout, idleTimeoutMins: subSettings.idleTimeoutMins, hardTimeoutMins: subSettings.hardTimeoutMins });
        if (timeouts.error) return { error: timeouts.error };
        const hardTimeoutMs = timeouts.hardTimeoutMs ?? MAX_TIMEOUT_MS;
        if (!hardTimeoutMs) return { error: "Invalid pane timeout configuration." };
        const safe = resolveSafeCwd({ workspaceRoot, childCwd: cwd, allowExternalCwd });
        if (safe.error) return { error: safe.error };
        const systemPrompt = params.instructions
          ? `${agent.systemPrompt}\n\n## Task Contract\n${params.instructions.slice(0, MAX_INSTRUCTIONS_LENGTH)}`
          : agent.systemPrompt;
        return {
          agentType: agent.name,
          systemPrompt,
          model: `${resolved.model.provider}/${resolved.model.id}`,
          thinking: agentChain.thinkingByCandidate.get(resolved.matchedCandidate ?? "") ?? defaultThinking,
          tools: agent.tools,
          readOnly: agent.sandbox === "read-only",
          cwd: safe.path,
          timeoutMs: hardTimeoutMs,
        };
      }

      // Helper (herdr runner): validate + create topology + start the child pi,
      // without prompting — so parallel dispatch can materialise every pane
      // up front before any work starts.
      async function prepareHerdrOne(
        agentName: string,
        task: string,
        cwd: string | undefined,
        timeoutMs: number | undefined,
        solutionSpace?: string,
        verdict?: RoutingVerdict,
      ): Promise<{ handle: HerdrHandle; timeoutMs: number; startedAt: number } | { error: string }> {
        const plan = await resolvePaneDispatch(agentName, task, cwd, timeoutMs, solutionSpace, verdict);
        if ("error" in plan) return { error: plan.error };
        const startedAt = Date.now();
        try {
          const handle = await prepareHerdrTask({
            agentType: plan.agentType,
            systemPrompt: plan.systemPrompt,
            task,
            cwd: plan.cwd,
            model: plan.model,
            thinking: plan.thinking,
            tools: plan.tools,
            readOnly: plan.readOnly,
            timeoutMs: plan.timeoutMs,
          });
          return { handle, timeoutMs: plan.timeoutMs, startedAt };
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      }

      // Helper (herdr-app runner): the same prelude, delegated to app panes.
      async function prepareHerdrAppOne(
        agentName: string,
        task: string,
        cwd: string | undefined,
        timeoutMs: number | undefined,
        solutionSpace?: string,
        verdict?: RoutingVerdict,
      ): Promise<{ handle: HerdrAppHandle; timeoutMs: number; startedAt: number } | { error: string }> {
        const plan = await resolvePaneDispatch(agentName, task, cwd, timeoutMs, solutionSpace, verdict);
        if ("error" in plan) return { error: plan.error };
        const startedAt = Date.now();
        try {
          const handle = await prepareHerdrAppTask({
            agentType: plan.agentType,
            systemPrompt: plan.systemPrompt,
            task,
            cwd: plan.cwd,
            model: plan.model,
            thinking: plan.thinking,
            tools: plan.tools,
            readOnly: plan.readOnly,
            timeoutMs: plan.timeoutMs,
          });
          return { handle, timeoutMs: plan.timeoutMs, startedAt };
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      }

      // Helper (rex runner): the same prelude, delegated to rex panes.
      async function prepareRexOne(
        agentName: string,
        task: string,
        cwd: string | undefined,
        timeoutMs: number | undefined,
        solutionSpace?: string,
        verdict?: RoutingVerdict,
      ): Promise<{ handle: RexHandle; timeoutMs: number; startedAt: number } | { error: string }> {
        const plan = await resolvePaneDispatch(agentName, task, cwd, timeoutMs, solutionSpace, verdict);
        if ("error" in plan) return { error: plan.error };
        const startedAt = Date.now();
        try {
          const handle = await prepareRexTask({
            agentType: plan.agentType,
            systemPrompt: plan.systemPrompt,
            task,
            cwd: plan.cwd,
            model: plan.model,
            thinking: plan.thinking,
            tools: plan.tools,
            readOnly: plan.readOnly,
            timeoutMs: plan.timeoutMs,
          });
          return { handle, timeoutMs: plan.timeoutMs, startedAt };
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      }

      // Helper (herdr + herdr-app + rex runners): full delegation (prepare +
      // prompt + collect). The backends differ only in prepare/execute/cancel,
      // so one flow keeps their abort + keep-alive semantics identical.
      async function startPaneOne(
        kind: "herdr" | "herdr-app" | "rex",
        agentName: string,
        task: string,
        cwd: string | undefined,
        parentSignal: AbortSignal | undefined,
        timeoutMs: number | undefined,
        onActivity?: (progress: SubAgentProgress) => void,
        onUpdate?: AgentToolUpdateCallback<SubagentDetails>,
        heartbeatDetails?: () => SubagentDetails,
        onHeartbeat?: () => void,
        solutionSpace?: string,
        verdict?: RoutingVerdict,
      ): Promise<SubAgentResult> {
        const app = kind === "herdr-app";
        const rex = kind === "rex";
        const prepared = rex
          ? await prepareRexOne(agentName, task, cwd, timeoutMs, solutionSpace, verdict)
          : app
            ? await prepareHerdrAppOne(agentName, task, cwd, timeoutMs, solutionSpace, verdict)
            : await prepareHerdrOne(agentName, task, cwd, timeoutMs, solutionSpace, verdict);
        if ("error" in prepared) return makeErrorResult(agentName, task, prepared.error);
        const { startedAt } = prepared;
        // Narrowing the union by `app` keeps every later access type-safe.
        const handle = prepared.handle as HerdrAppHandle & HerdrHandle & RexHandle;
        // Keep-alive parity with the SDK path: a long pane run must emit
        // onUpdate traffic or the host may idle-abort the tool call.
        const stopHeartbeat = onUpdate ? startHeartbeat(() => {
          onHeartbeat?.();
          onUpdate({ content: [{ type: "text", text: "" }], details: heartbeatDetails?.() ?? makeDetails("single")([]) });
          widget.requestRender();
        }, herdrHeartbeat.intervalMs) : undefined;
        const paneRef = kind === "herdr-app" || rex ? handle.address : handle.name;
        const progress = (state: string) => onActivity?.(
          herdrProgress(handle.agentType, task, state, startedAt, prepared.timeoutMs, kind),
        );
        let onCancel: (() => void) | undefined;
        if (parentSignal) {
          onCancel = () => {
            void (rex
              ? cancelRexAgent(paneRef, rexCli.exec)
              : kind === "herdr-app"
                ? cancelAppAgent(paneRef, herdrAppCli.exec)
                : cancelAgent(paneRef, herdrCli.exec));
          };
          // An already-aborted signal never fires its listeners — cancel now.
          if (parentSignal.aborted) onCancel();
          else parentSignal.addEventListener("abort", onCancel, { once: true });
        }
        try {
          if (rex) {
            return await executeRexTask(handle as RexHandle, {
              onState: onActivity ? progress : undefined,
              advisorWaitMs: subSettings.advisorWaitSecs * 1000,
              onAdvisorPhase: onActivity ? progress : undefined,
              signal: parentSignal,
            });
          }
          if (app) {
            return await executeHerdrAppTask(handle, {
              onState: onActivity ? progress : undefined,
              advisorWaitMs: subSettings.advisorWaitSecs * 1000,
              onAdvisorPhase: onActivity ? progress : undefined,
              signal: parentSignal,
            });
          }
          return await executeHerdrTask(handle, {
            onState: onActivity ? progress : undefined,
            // The child's own advisor reviews the settled turn and may steer a
            // correction into it — wait for that verdict before collecting, so
            // the parent never consumes a draft the child is about to fix.
            advisorWaitMs: subSettings.advisorWaitSecs * 1000,
            onAdvisorPhase: onActivity ? progress : undefined,
            signal: parentSignal,
          });
        } catch (err) {
          return makeErrorResult(agentName, task, `${kind} delegation failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          // Settled: stop the keep-alive and detach the abort listener so a
          // later abort never keystrokes a completed step's pane.
          stopHeartbeat?.();
          if (parentSignal && onCancel) parentSignal.removeEventListener("abort", onCancel);
        }
      }

      // Helper: run a single agent via SDK with security validation
      async function runOne(
        agentName: string,
        task: string,
        cwd: string | undefined,
        parentSignal?: AbortSignal,
        timeoutMs?: number,
        onProgress?: (partial: SubAgentResult) => void,
        onActivity?: (progress: SubAgentProgress) => void,
        heartbeatDetails?: () => SubagentDetails,
        onHeartbeat?: () => void,
        isReadOnly?: boolean,
        merge?: "3way",
        solutionSpace?: string,
      ): Promise<SubAgentResult> {
        const agent = agents.find((a) => a.name === agentName);

        if (!agent) {
          const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
          return makeErrorResult(agentName, task, `Unknown agent: "${agentName}". Available: ${available}.`);
        }

        const { chain: agentChain, defaultThinking, error: chainError } = await routedChain(agent, task, solutionSpace);
        if (chainError) return makeErrorResult(agentName, task, chainError);
        const resolved = await resolveModelWithColdStartRetry(ctx, agentChain.candidates);
        if (!resolved.model) {
          const tried = resolved.attempted.join(", ") || "none";
          const parentInfo = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none";
          return makeErrorResult(
            agentName, task,
            `Model not found for agent "${agentName}". Tried: ${tried}. Parent model: ${parentInfo}. Check agent definition and pi model configuration.`,
          );
        }

        // Security: validate tools, timeout, and cwd (wrapped in try/catch).
        let tools: string[];
        let loadExtensions: boolean;
        let effectiveTimeoutMs: number | undefined;
        let effectiveHardMs: number | undefined;
        let safeCwd: string;
        try {
          const resolved = resolveChildTools(agent.tools, agent.sandbox, isReadOnly);
          tools = resolved.tools;
          loadExtensions = resolved.loadExtensions;
          // Precedence: per-call timeout > agent frontmatter default > global
          // default; hard cap from settings (0 = OFF — a child producing events
          // is never hard-killed; the idle window is the hang detector).
          const timeouts = resolveChildTimeouts({ requested: timeoutMs, agentTimeoutMins: agent.timeout, globalTimeout: params.timeout, idleTimeoutMins: subSettings.idleTimeoutMins, hardTimeoutMins: subSettings.hardTimeoutMins });
          if (timeouts.error) throw new Error(timeouts.error);
          effectiveTimeoutMs = timeouts.timeoutMs;
          effectiveHardMs = timeouts.hardTimeoutMs;
          safeCwd = resolveChildCwd(cwd);
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          return makeErrorResult(agentName, task, `Validation error: ${errorMsg}`);
        }

        // Retry loop: rate-limit model fallback (candidates already role-expanded).
        // Shared with the service path — single source of truth for triedModels
        // bookkeeping and per-candidate `:thinking` resolution.
        const candidates = agentChain.candidates;

        // Transport keep-alive only: resets parent idle timeout so a long child
        // run isn't killed. The visible progress now lives in the live widget;
        // we no longer push the plain "still running…" text.
        const stopHeartbeat = onUpdate ? startHeartbeat(() => {
          onHeartbeat?.();
          onUpdate({ content: [{ type: "text", text: "" }], details: heartbeatDetails?.() ?? makeDetails("single")([]) });
          widget.requestRender();
        }) : undefined;
        try {
          return await runWithModelFallback<SubAgentResult>({
            candidates,
            parentModel: ctx.model,
            modelRegistry: ctx.modelRegistry,
            thinkingByCandidate: agentChain.thinkingByCandidate,
            defaultThinking,
            runAttempt: (model, thinkingLevel) =>
              runSubAgent({
                cwd: safeCwd,
                sandbox: agent.sandbox === "worktree" ? "worktree" : undefined,
                merge: agent.sandbox === "worktree" ? merge : undefined,
                systemPrompt: params.instructions
                ? `${agent.systemPrompt}\n\n## Task Contract\n${params.instructions.slice(0, MAX_INSTRUCTIONS_LENGTH)}`
                : agent.systemPrompt,
                task,
                tools,
                model,
                modelRuntime,
                authStorage,
                modelRegistry,
                signal: parentSignal,
                timeoutMs: effectiveTimeoutMs,
                hardTimeoutMs: effectiveHardMs,
                agentName,
                thinkingLevel,
                onMessage: onProgress,
                onProgress: onActivity,
                loadExtensions,
                projectTrusted,
              }),
            isRateLimited: (result) => isRetryableModelResult(result),
            onExhausted: (reason, triedModels, remaining) => {
              const exhaustedStderr = reason === "no-model"
                ? [
                    `All models rate-limited or unavailable.`,
                    `Tried: ${triedModels.join(" → ") || "(none)"}.`,
                    `Remaining candidates: ${remaining.join(", ") || "none"}.`,
                    `Parent: ${ctx.model?.provider}/${ctx.model?.id}.`,
                  ].join(" ")
                : [
                    `All available models exhausted.`,
                    `Tried: ${triedModels.join(" → ")}.`,
                  ].join(" ");
                return makeErrorResult(
                  agentName, task, exhaustedStderr,
                  // ponytail: exhaustive-models case; set a distinct stopReason if callers ever need to tell them apart.
                );
            },
          });
        } finally {
          stopHeartbeat?.();
        }
      }

      // --- Chain mode ---
      if (params.chain && params.chain.length > 0) {
        const results: SubAgentResult[] = [];
        let previousOutput = "";

        for (let i = 0; i < params.chain.length; i++) {
          const step = params.chain[i];
          const taskWithContext = step.task.replace(/\{previous\}/g, () => previousOutput);
          // A large step report can blow the herdr argv ceiling — truncate the
          // substituted text (SDK tasks have no ceiling and stay untouched).
          const dispatchTask = herdrActive ? truncateHerdrTask(taskWithContext) : taskWithContext;

          const thread = threadStore.createThread({
            agentName: step.agent,
            task: dispatchTask,
            mode: "chain-step",
            toolCallId: _toolCallId,
            color: agentToThemeColor(step.agent),
          });
          if (ctx.mode === "tui") widget.ensureWidget(ctx);
          const historyId = makeForegroundHistoryId(thread.createdAt);
          recordForegroundStart(historyId, step.agent, dispatchTask, thread.createdAt);
          const result = herdrActive
            ? await startPaneOne(
                runnerKind as "herdr" | "herdr-app" | "rex",
                step.agent, dispatchTask, step.cwd,
                signal, step.timeout ?? params.timeout,
                (progress) => threadStore.updateProgress(thread.id, progress),
                onUpdate,
                () => makeDetails("chain")(results),
                () => threadStore.refreshHeartbeat(thread.id),
                params.solutionSpace,
              )
            : await runOne(
                step.agent, taskWithContext, step.cwd,
                signal, step.timeout ?? params.timeout,
                (partial) => threadStore.updateThread(thread.id, { result: partial }),
                (progress) => threadStore.updateProgress(thread.id, progress),
                () => makeDetails("chain")(results),
                () => threadStore.refreshHeartbeat(thread.id),
                undefined,
                step.merge,
                params.solutionSpace,
              );
          threadStore.updateThread(thread.id, {
            status: isFailedResult(result) ? (result.stopReason === "aborted" ? "aborted" : "failed") : "completed",
            result,
          });
          recordForegroundHistory(historyId, step.agent, dispatchTask, result, thread.createdAt);
          results.push(result);

          // Herdr: a blocked pane needs human input — pause the chain instead
          // of feeding degraded output to the next step.
          if (result.stopReason === "blocked") {
            return {
              content: [{
                type: "text",
                text: `Chain paused at step ${i + 1}/${params.chain.length} (${step.agent}): the agent is blocked awaiting input. Answer it in its herdr pane (or via the herdr tool), then re-run the remaining steps.`,
              }],
              details: makeDetails("chain")(results),
            };
          }

          const isError = isFailedResult(result);
          if (isError) {
            const errorMsg = getResultOutput(result);
            if (onUpdate) {
              onUpdate({
                content: [{ type: "text", text: errorMsg }],
                details: makeDetails("chain")(results),
              });
            }
            // Include successful previous step outputs in the error content
            const prevCount = i;
            let contentText = `Chain stopped at step ${i + 1} (${step.agent}): ${errorMsg}`;
            const failedPatch = formatPatchBlock(result);
            if (failedPatch) contentText += `\n\n${failedPatch}`;
            if (prevCount > 0) {
              const prevSummaries = results
                .slice(0, prevCount)
                .map((r, j) => {
                  const out = getResultOutput(r).slice(0, 500);
                  return `Step ${j + 1} (${r.agent}): ${out}`;
                })
                .join("\n");
              contentText = `Chain stopped at step ${i + 1}/${params.chain.length}. ${prevCount} previous step(s) succeeded:\n\n${prevSummaries}\n\nError at step ${i + 1} (${step.agent}): ${errorMsg}`;
            }
            return {
              content: [{ type: "text", text: contentText }],
              details: makeDetails("chain")(results),
              isError: true,
            };
          }

          previousOutput = getFinalOutput(result.messages);

          if (onUpdate) {
            onUpdate({
              content: [{ type: "text", text: [getFinalOutput(result.messages) || "(no output)", formatPatchBlock(result)].filter(Boolean).join("\n\n") }],
              details: makeDetails("chain")(results),
            });
          }
        }

        const last = results[results.length - 1];
        // Chain deliverable: the FINAL step's output first (what callers act
        // on), then every step's report so intermediate work is not lost —
        // `{previous}` only ever carries one step forward, so without this the
        // earlier findings vanish from the result. Patches stay labeled per
        // step so the parent can merge them in order.
        const finalText = getFinalOutput(last.messages) || "(no output)";
        return {
          content: [{ type: "text", text: formatChainReport(finalText, results) }],
          details: makeDetails("chain")(results),
        };
      }

      // --- Parallel mode ---
      if (params.tasks && params.tasks.length > 0) {
        const abortOnFailure = params.abortOnFailure ?? false;
        const parallelController = new AbortController();
        let abortCause: "parent" | "sibling" | "timeout" | undefined;
        let cleanupParentSignal: (() => void) | undefined;

        // Link parent abort into parallelController so queued tasks see aborted state
        if (signal) {
          if (signal.aborted) {
            abortCause = "parent";
            parallelController.abort();
          } else {
            const onParentAbort = () => {
              if (!abortCause) abortCause = "parent";
              parallelController.abort();
            };
            signal.addEventListener("abort", onParentAbort, { once: true });
            cleanupParentSignal = () => signal.removeEventListener("abort", onParentAbort);
          }
        }

        // Wrap all remaining setup + execution so cleanupParentSignal always runs.
        let stopParallelHeartbeat: ReturnType<typeof startHeartbeat> | undefined;
        try {
          // Pre-create threads for all parallel tasks
          const parallelThreads = params.tasks.map((t) =>
            threadStore.createThread({
              agentName: t.agent,
              task: t.task,
              mode: "parallel-task",
              toolCallId: _toolCallId,
              color: agentToThemeColor(t.agent),
            }),
          );
          if (ctx.mode === "tui") widget.ensureWidget(ctx);

          const allResults: SubAgentResult[] = new Array(params.tasks.length);
          // Initialize placeholder results for streaming
          for (let i = 0; i < params.tasks.length; i++) {
            allResults[i] = {
              agent: params.tasks[i].agent,
              task: params.tasks[i].task,
              exitCode: -1,
              messages: [],
              stderr: "",
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
            };
          }

          // Herdr: materialise every pane up front so all delegated agents are
          // visible in herdr before any work starts, then submit prompts under
          // the concurrency limit below.
          const appPanes = runnerKind === "herdr-app";
          const rexPanes = runnerKind === "rex";
          // Every backend: a handle identifies its pane by `address` (app/rex)
          // or `name` (TUI) — one resolver keeps the cancel wiring honest.
          const paneRef = (h: HerdrHandle | HerdrAppHandle | RexHandle) => ("address" in h ? h.address : h.name);
          const cancelPane = (h: HerdrHandle | HerdrAppHandle | RexHandle) => {
            if (rexPanes) void cancelRexAgent(paneRef(h), rexCli.exec);
            else if (appPanes) void cancelAppAgent(paneRef(h), herdrAppCli.exec);
            else void cancelAgent(paneRef(h), herdrCli.exec);
          };
          const herdrPrepared = herdrActive
            ? await Promise.all(params.tasks.map(async (t) => {
                const startedAt = Date.now();
                const prepared = rexPanes
                  ? await prepareRexOne(t.agent, t.task, t.cwd, t.timeout ?? params.timeout, t.solutionSpace)
                  : appPanes
                    ? await prepareHerdrAppOne(t.agent, t.task, t.cwd, t.timeout ?? params.timeout, t.solutionSpace)
                    : await prepareHerdrOne(t.agent, t.task, t.cwd, t.timeout ?? params.timeout, t.solutionSpace);
                if ("error" in prepared) return { ok: false as const, error: prepared.error, startedAt };
                return { ok: true as const, handle: prepared.handle, timeoutMs: prepared.timeoutMs, startedAt: prepared.startedAt };
              }))
            : undefined;
          if (herdrPrepared) {
            const cancelAll = () => {
              for (const p of herdrPrepared) if (p.ok) cancelPane(p.handle);
            };
            if (signal) {
              if (signal.aborted) cancelAll();
              else signal.addEventListener("abort", cancelAll, { once: true });
            }
            // abortOnFailure / parent abort go through parallelController —
            // in-flight herdr agents must be cancelled too, not just queued ones.
            parallelController.signal.addEventListener("abort", cancelAll, { once: true });
            const previousCleanup = cleanupParentSignal;
            cleanupParentSignal = () => {
              previousCleanup?.();
              signal?.removeEventListener("abort", cancelAll);
              parallelController.signal.removeEventListener("abort", cancelAll);
            };
          }

          // One keep-alive for the whole herdr parallel block (per tool call,
          // not per slot) — parity with the SDK path's heartbeat.
          stopParallelHeartbeat = herdrActive && onUpdate
            ? startHeartbeat(() => {
                onUpdate({ content: [{ type: "text", text: "" }], details: makeDetails("parallel")([...allResults]) });
                widget.requestRender();
              })
            : undefined;

          const emitParallelUpdate = () => {
            if (onUpdate) {
              const running = allResults.filter((r) => r.exitCode === -1).length;
              const done = allResults.filter((r) => r.exitCode !== -1).length;
              onUpdate({
                content: [
                  {
                    type: "text",
                    text: `Parallel: ${done}/${allResults.length} done, ${running} running...`,
                  },
                ],
                details: makeDetails("parallel")([...allResults]),
              });
            }
          };

          const results = await mapWithConcurrencyLimit(
              params.tasks,
              MAX_CONCURRENCY,
              async (t, index) => {
                // Skip if already aborted by sibling failure or parent abort
                if (parallelController.signal.aborted) {
                  const preparedSkip = herdrPrepared?.[index];
                  if (preparedSkip?.ok) cancelPane(preparedSkip.handle);
                  // Sibling/parent cancellation surfaces as "aborted", not "error" —
                  // render and /subagent history key off the stopReason.
                  const skipReason =
                    abortCause === "sibling" ? "Cancelled: sibling task failed"
                    : abortCause === "timeout" ? "Cancelled: sibling task timed out"
                    : "Cancelled: parent operation aborted";
                  const skippedResult = makeErrorResult(t.agent, t.task, skipReason, "aborted");
                  threadStore.updateThread(parallelThreads[index].id, {
                    status: "aborted",
                    result: skippedResult,
                  });
                  emitParallelUpdate();
                  return skippedResult;
                }
                const historyId = makeForegroundHistoryId(parallelThreads[index].createdAt);
                recordForegroundStart(historyId, t.agent, t.task, parallelThreads[index].createdAt);
                const prepared = herdrPrepared?.[index];
                const result = prepared
                  ? prepared.ok
                    ? await (rexPanes
                      ? executeRexTask(prepared.handle as RexHandle, {
                        onState: (state) => threadStore.updateProgress(
                          parallelThreads[index].id,
                          herdrProgress(t.agent, t.task, state, prepared.startedAt, prepared.timeoutMs, "rex"),
                        ),
                        advisorWaitMs: subSettings.advisorWaitSecs * 1000,
                        signal: parallelController.signal,
                      })
                      : appPanes
                        ? executeHerdrAppTask(prepared.handle as HerdrAppHandle, {
                          onState: (state) => threadStore.updateProgress(
                            parallelThreads[index].id,
                            herdrProgress(t.agent, t.task, state, prepared.startedAt, prepared.timeoutMs, "herdr-app"),
                          ),
                          advisorWaitMs: subSettings.advisorWaitSecs * 1000,
                          signal: parallelController.signal,
                        })
                        : executeHerdrTask(prepared.handle as HerdrHandle, {
                          onState: (state) => threadStore.updateProgress(
                            parallelThreads[index].id,
                            herdrProgress(t.agent, t.task, state, prepared.startedAt, prepared.timeoutMs),
                          ),
                          // Covers abortOnFailure AND parent abort (parent abort
                          // feeds parallelController via onParentAbort).
                          signal: parallelController.signal,
                        }))
                    : makeErrorResult(t.agent, t.task, prepared.error)
                  : await runOne(
                      t.agent, t.task, t.cwd,
                      parallelController.signal, t.timeout ?? params.timeout,
                      (partial) => threadStore.updateThread(parallelThreads[index].id, { result: partial }),
                      (progress) => threadStore.updateProgress(parallelThreads[index].id, progress),
                      () => makeDetails("parallel")([...allResults]),
                      () => threadStore.refreshHeartbeat(parallelThreads[index].id),
                      undefined,
                      t.merge,
                      t.solutionSpace,
                    );
                allResults[index] = result;
                threadStore.updateThread(parallelThreads[index].id, {
                  status: isFailedResult(result) ? (result.stopReason === "aborted" ? "aborted" : "failed") : "completed",
                  result,
                });
                recordForegroundHistory(historyId, t.agent, t.task, result, parallelThreads[index].createdAt);
                // Early-abort: if this task failed and abortOnFailure is set
                if (abortOnFailure && isFailedResult(result) && !abortCause) {
                  abortCause = result.stopReason === "timeout" ? "timeout" : "sibling";
                  parallelController.abort();
                }
                emitParallelUpdate();
                return result;
              },
            );

            // Blocked herdr panes (status "partial") are neither succeeded nor
            // failed — they await human input and get their own count.
            const blockedCount = results.filter((r) => r.stopReason === "blocked").length;
            const successCount = results.filter((r) => !isFailedResult(r) && r.stopReason !== "blocked").length;
            const cancelCount = results.filter((r) => r.stopReason === "aborted" && r.errorMessage?.includes("Cancelled")).length;
            const summaries = results.map((r) => {
              const output = truncateParallelOutput(getResultOutput(r));
              const status = isFailedResult(r)
                ? `failed${r.stopReason ? ` (${r.stopReason})` : ""}`
                : r.stopReason === "blocked"
                  ? "blocked — awaiting input in its pane"
                  : "completed";
              const patch = formatPatchBlock(r);
              return `### [${r.agent}] ${status}\n\n${output}${patch ? `\n\n${patch}` : ""}`;
            });

            let headerText = `Parallel: ${successCount}/${results.length} succeeded`;
            if (blockedCount > 0) headerText += ` (${blockedCount} blocked awaiting input)`;
            if (cancelCount > 0) headerText += ` (${cancelCount} cancelled)`;
            return {
              content: [
                {
                  type: "text",
                  text: `${headerText}\n\n${summaries.join("\n\n---\n\n")}`,
                },
              ],
              details: makeDetails("parallel")(results),
            };
        } finally {
          stopParallelHeartbeat?.();
          cleanupParentSignal?.();
        }
      }

      // --- Single mode ---
      if (params.agent && params.task) {
        // Classifier-chosen dispatch (single mode, inside herdr): with neither
        // runner nor background named, Jev may answer "background" so long,
        // self-contained work detaches instead of occupying a pane and blocking
        // this turn. Explicit params always win; fail-open keeps the pane.
        let autoBackground = false;
        let dispatchVerdict: RoutingVerdict | undefined;
        if (herdrActive && params.runner === undefined && subSettings.routing.dispatch === "classify") {
          const routedAgent = agents.find((a) => a.name === params.agent);
          if (routedAgent) {
            dispatchVerdict = await classifyTask(ctx, subSettings.routing, routedAgent, params.task, params.solutionSpace, rolesCfg, { askDispatch: true });
            autoBackground = dispatchVerdict?.applied === true && dispatchVerdict.dispatch === "background";
          }
        }
        // Background: run detached, return receipt immediately, notify on completion.
        if (params.background || autoBackground) {
          const { taskId, receipt } = startBackgroundTask({
            agent: params.agent,
            task: params.task,
            cwd: params.cwd,
            timeout: params.timeout,
            merge: params.merge,
            agentColor: agentToThemeColor(params.agent),
            toolCallId: _toolCallId,
            deps: { pi, ctx, runOne, threadStore },
          });
          if (ctx.mode === "tui") widget.ensureWidget(ctx);
          // A foreground rerun of a pinned-sdk / disabled / unprobed call would
          // also run in-process — only advise when it would really delegate.
          const hint = backgroundHerdrHint(
            await wouldHerdrDelegate(params.runner, (ctx as any).settings?.subagent, herdrCli.exec) ||
            (params.runner === undefined && herdrAppEnvDetected() && !herdrAppDisabled((ctx as any).settings?.subagent)
              && await probeHerdrAppBinary(herdrAppCli.exec)) ||
            (params.runner === undefined && rexEnvDetected() && !rexDisabled((ctx as any).settings?.subagent)
              && await probeRexBinary(rexCli.exec)),
          );
          const autoNote = autoBackground
            ? "Dispatch: the task classifier chose background (long/self-contained) — pass runner or background explicitly to override."
            : "";
          const receiptText = [receipt, hint, autoNote].filter(Boolean).join("\n");
          return {
            content: [{ type: "text", text: receiptText }],
            details: { ...makeDetails("single")([]), backgroundTaskId: taskId },
          };
        }
        const thread = threadStore.createThread({
          agentName: params.agent,
          task: params.task,
          mode: "single",
          toolCallId: _toolCallId,
          color: agentToThemeColor(params.agent),
        });
        if (ctx.mode === "tui") widget.ensureWidget(ctx);
        const historyId = makeForegroundHistoryId(thread.createdAt);
        recordForegroundStart(historyId, params.agent, params.task, thread.createdAt);
        const result = herdrActive
          ? await startPaneOne(
              runnerKind as "herdr" | "herdr-app" | "rex",
              params.agent, params.task, params.cwd,
              signal, params.timeout,
              (progress) => threadStore.updateProgress(thread.id, progress),
              onUpdate,
              () => makeDetails("single")([]),
              () => threadStore.refreshHeartbeat(thread.id),
              params.solutionSpace,
              dispatchVerdict,
            )
          : await runOne(
              params.agent, params.task, params.cwd,
              signal, params.timeout,
              (partial) => threadStore.updateThread(thread.id, { result: partial }),
              (progress) => threadStore.updateProgress(thread.id, progress),
              () => makeDetails("single")([]),
              () => threadStore.refreshHeartbeat(thread.id),
              undefined,
              params.merge,
              params.solutionSpace,
            );
        threadStore.updateThread(thread.id, {
          status: isFailedResult(result) ? (result.stopReason === "aborted" ? "aborted" : "failed") : "completed",
          result,
        });
        recordForegroundHistory(historyId, params.agent, params.task, result, thread.createdAt);
        const isError = isFailedResult(result);

        if (onUpdate) {
          onUpdate({
            content: [
              { type: "text", text: getFinalOutput(result.messages) || "(running...)" },
            ],
            details: makeDetails("single")([result]),
          });
        }

        if (isError) {
          const errorMsg = getResultOutput(result);
          const patch = formatPatchBlock(result);
          return {
            content: [
              {
                type: "text",
                text: `Agent ${result.stopReason || "failed"}: ${errorMsg}${patch ? `\n\n${patch}` : ""}`,
              },
            ],
            details: makeDetails("single")([result]),
            isError: true,
          };
        }

        // Herdr panes blocked on a permission/question dialog are not
        // successes with no output — tell the model exactly what happened.
        if (result.stopReason === "blocked") {
          return {
            content: [{
              type: "text",
              text: `${params.agent} is blocked awaiting input in its herdr pane — answer it there (or via the herdr tool), then prompt again. ${result.errorMessage ?? ""}`,
            }],
            details: makeDetails("single")([result]),
          };
        }

        return {
          content: [
            { type: "text", text: [getFinalOutput(result.messages) || "(no output)", formatPatchBlock(result)].filter(Boolean).join("\n\n") },
          ],
          details: makeDetails("single")([result]),
        };
      }

      // Exhaustiveness check: the modeCount === 1 validation above ensures
      // at least one of the three branches is taken, but TS cannot prove it.
      throw new Error("unreachable");
    },

    // ------------------------------------------------------------------
    // TUI rendering
    // ------------------------------------------------------------------

    renderCall(args, theme, context) {
      const scope: AgentScope = args.agentScope ?? "user";
      const fg = theme.fg.bind(theme);
      const now = Date.now();
      const expandKey = expandKeyLabel(context);

      // Live-render driver: while the tool executes, re-render every second
      // (bash.js pattern) so elapsed + tool-call count stay fresh in the TUI.
      // The interval lives in shared renderer state, cleared by renderResult.
      const state = context.state as { interval?: ReturnType<typeof setInterval> };
      if (context.executionStarted && !state.interval) {
        state.interval = setInterval(() => context.invalidate(), 1000);
      }

      // Look up threads for this tool call (stable toolCallId).
      const threads = threadStore
        .getAllThreads()
        .filter((t) => t.toolCallId === context.toolCallId);
      const runningThread = threads.find((t) => t.status === "running");

      // Task control (status/cancel) — no agent/task; show the operation.
      // status/wait render the OMP-style live job tree over the SESSION fleet
      // (wait ops have their own toolCallId, so the per-call thread filter is
      // always empty here — the whole store is the job set).
      if (args.operation) {
        if (args.operation === "status" || args.operation === "wait") {
          // A waited background task resolves to its thread via the bg registry.
          let focusThreadId: string | undefined;
          if (args.taskId) {
            const bg = getBackgroundTask(args.taskId);
            if (bg) focusThreadId = bg.threadId;
          }
          const fleet = threadStore.getAllThreads();
          const tree = renderWaitTree({ taskId: args.taskId, focusThreadId, threads: fleet, width: 120, theme }).join("\n");
          const container = new Container();
          container.addChild(new Text(tree, 0, 0));
          return container;
        }
        return new Text(
          fg("accent", String(args.operation)) +
          fg("muted", args.taskId ? ` [${args.taskId}]` : ""),
          0, 0,
        );
      }

      // Chain
      if (args.chain && args.chain.length > 0) {
        let text =
          fg("accent", `chain (${args.chain.length} steps)`) +
          fg("muted", ` [${scope}]`);
        const cap = context.expanded ? args.chain.length : 3;
        for (let i = 0; i < Math.min(args.chain.length, cap); i++) {
          const step = args.chain[i];
          const cleanTask = step.task.replace(/\{previous\}/g, "").trim();
          const preview = cleanTask.length > 40 ? `${cleanTask.slice(0, 40)}...` : cleanTask;
          const stepThread = threads[i];
          const live = stepThread && stepThread.status === "running"
            ? "\n  " + renderLiveThreadLine(stepThread, theme, now, resolveAgentColor(step.agent))
            : "";
          text +=
            "\n  " +
            fg("muted", `${i + 1}.`) +
            " " +
            fg(resolveAgentColor(step.agent), step.agent) +
            fg("dim", ` ${preview}`) +
            live;
        }
        if (args.chain.length > cap)
          text += `\n  ${fg("muted", `... +${args.chain.length - cap} more${context.expanded ? "" : ` (${expandKey} to expand)`}`)}`;
        return new Text(text, 0, 0);
      }

      // Parallel — live line per task with a running thread.
      if (args.tasks && args.tasks.length > 0) {
        let text =
          fg("accent", `parallel (${args.tasks.length} tasks)`) +
          fg("muted", ` [${scope}]`);
        const cap = context.expanded ? args.tasks.length : 3;
        for (const t of args.tasks.slice(0, cap)) {
          const preview = t.task.length > 40 ? `${t.task.slice(0, 40)}...` : t.task;
          const taskThread = threads.find((th) => th.agentName === t.agent && th.task === t.task);
          const live = taskThread && taskThread.status === "running"
            ? "\n  " + renderLiveThreadLine(taskThread, theme, now, resolveAgentColor(t.agent))
            : "";
          text += `\n  ${fg(resolveAgentColor(t.agent), t.agent)}${fg("dim", ` ${preview}`)}${live}`;
        }
        if (args.tasks.length > cap)
          text += `\n  ${fg("muted", `... +${args.tasks.length - cap} more${context.expanded ? "" : ` (${expandKey} to expand)`}`)}`;
        return new Text(text, 0, 0);
      }

      // Single — live header while running, static summary otherwise.
      const agentName = args.agent || "...";
      const preview = args.task
        ? args.task.length > 60
          ? `${args.task.slice(0, 60)}...`
          : args.task
        : "...";
      let text =
        fg(resolveAgentColor(agentName), agentName) +
        fg("muted", ` [${scope}]`) +
        (args.background ? fg("dim", " bg") : "");
      if (runningThread) {
        text += "\n" + renderLiveThreadLine(runningThread, theme, now, resolveAgentColor(agentName));
      } else {
        text += `\n  ${fg("dim", preview)}`;
      }
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded }, theme, _context) {
      // Stop the live-render interval started by renderCall (shared state).
      const state = _context.state as { interval?: ReturnType<typeof setInterval> };
      if (state?.interval) {
        clearInterval(state.interval);
        state.interval = undefined;
      }

      const details = result.details as SubagentDetails | undefined;
      if (!details || details.results.length === 0) {
        const text = result.content[0];
        return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
      }

      const fg = theme.fg.bind(theme);
      const mdTheme = getMarkdownTheme();
      // Host-configured expand key (pi 1.5.x KeybindingHints); literal on older pi.
      const expandKey = expandKeyLabel(_context);

      // --- Single ---
      if (details.mode === "single" && details.results.length === 1) {
        const r = details.results[0];
        return renderSingleResult(r, expanded, theme, resolveAgentColor(r.agent), expandKey);
      }

      // --- Chain ---
      if (details.mode === "chain") {
        const successCount = details.results.filter((r) => !isFailedResult(r)).length;
        const icon =
          successCount === details.results.length
            ? fg("success", "✓")
            : fg("error", "✗");

        if (expanded) {
          const container = new Container();
          container.addChild(
            new Text(
              icon +
                " " +
                fg("toolTitle", theme.bold("chain ")) +
                fg("accent", `${successCount}/${details.results.length} steps`),
              0,
              0,
            ),
          );
          for (const r of details.results) {
            container.addChild(new Spacer(1));
            const stepIcon = isFailedResult(r) ? fg("error", "✗") : fg("success", "✓");
            container.addChild(
              new Text(
                fg("muted", `─── Step ${r.exitCode !== -1 ? "" : "?"}: `) +
                  fg(resolveAgentColor(r.agent), r.agent) +
                  ` ${stepIcon}` +
                  (r.bestEffort ? ` ${fg("warning", "⚠ best-effort pane capture")}` : ""),
                0,
                0,
              ),
            );
            if (r.errorMessage) {
              container.addChild(
                new Text(fg("error", `Error: ${r.errorMessage}`), 0, 0),
              );
            }
            const finalOutput = getResultOutput(r);
            if (finalOutput) {
              container.addChild(new Spacer(1));
              container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
            }
            const usageStr = formatUsageStats(r.usage, r.model);
            if (usageStr)
              container.addChild(new Text(fg("dim", usageStr), 0, 0));
          }
          const totalUsage = formatUsageStats(aggregateUsage(details.results));
          if (totalUsage) {
            container.addChild(new Spacer(1));
            container.addChild(new Text(fg("dim", `Total: ${totalUsage}`), 0, 0));
          }
          return container;
        }

        let text =
          icon +
          " " +
          fg("toolTitle", theme.bold("chain ")) +
          fg("accent", `${successCount}/${details.results.length} steps`);
        for (const r of details.results) {
          const stepIcon = isFailedResult(r) ? fg("error", "✗") : fg("success", "✓");
          const color = resolveAgentColor(r.agent);
          text += `\n  ${stepIcon} ${fg(color, r.agent)}`;
        }
        const totalUsage = formatUsageStats(aggregateUsage(details.results));
        if (totalUsage) text += `\n${fg("dim", totalUsage)}`;
        text += `\n${fg("muted", `(${expandKey} to expand)`)}`;
        return new Text(text, 0, 0);
      }

      // --- Parallel ---
      if (details.mode === "parallel") {
        const running = details.results.filter((r) => r.exitCode === -1).length;
        const successCount = details.results.filter(
          (r) => r.exitCode !== -1 && !isFailedResult(r),
        ).length;
        const failCount = details.results.filter(
          (r) => r.exitCode !== -1 && isFailedResult(r),
        ).length;
        const isRunning = running > 0;
        const icon = isRunning
          ? fg("warning", "⏳")
          : failCount > 0
            ? fg("warning", "◐")
            : fg("success", "✓");
        const status = isRunning
          ? `${successCount + failCount}/${details.results.length} done, ${running} running`
          : `${successCount}/${details.results.length} tasks`;

        if (expanded && !isRunning) {
          const container = new Container();
          container.addChild(
            new Text(
              `${icon} ${fg("toolTitle", theme.bold("parallel "))}${fg("accent", status)}`,
              0,
              0,
            ),
          );
          for (const r of details.results) {
            container.addChild(new Spacer(1));
            const taskIcon = isFailedResult(r)
              ? fg("error", "✗")
              : fg("success", "✓");
            container.addChild(
              new Text(
                fg("muted", "─── ") + fg(resolveAgentColor(r.agent), r.agent) + ` ${taskIcon}`,
                0,
                0,
              ),
            );
            container.addChild(
              new Text(fg("muted", "Task: ") + fg("dim", r.task), 0, 0),
            );
            if (r.errorMessage) {
              container.addChild(
                new Text(fg("error", `Error: ${r.errorMessage}`), 0, 0),
              );
            }
            const finalOutput = getResultOutput(r);
            if (finalOutput) {
              container.addChild(new Spacer(1));
              container.addChild(
                new Markdown(finalOutput.trim(), 0, 0, mdTheme),
              );
            }
            const taskUsage = formatUsageStats(r.usage, r.model);
            if (taskUsage)
              container.addChild(new Text(fg("dim", taskUsage), 0, 0));
          }
          const totalUsage = formatUsageStats(aggregateUsage(details.results));
          if (totalUsage) {
            container.addChild(new Spacer(1));
            container.addChild(new Text(fg("dim", `Total: ${totalUsage}`), 0, 0));
          }
          return container;
        }

        let text = `${icon} ${fg("toolTitle", theme.bold("parallel "))}${fg("accent", status)}`;
        for (const r of details.results) {
          const taskIcon =
            r.exitCode === -1
              ? fg("warning", "⏳")
              : isFailedResult(r)
                ? fg("error", "✗")
                : fg("success", "✓");
          text += `\n  ${taskIcon} ${fg(resolveAgentColor(r.agent), r.agent)}`;
        }
        if (!isRunning) {
          const totalUsage = formatUsageStats(aggregateUsage(details.results));
          if (totalUsage) text += `\n${fg("dim", totalUsage)}`;
        }
        if (!expanded) text += `\n${fg("muted", `(${expandKey} to expand)`)}`;
        return new Text(text, 0, 0);
      }

      const fallback = result.content[0];
      return new Text(fallback?.type === "text" ? fallback.text : "(no output)", 0, 0);
    },
  });

  // ---------------------------------------------------------------------------
  // herdr control tool — main-session oversight of delegated pane agents
  // ---------------------------------------------------------------------------

  /**
   * herdr-app flavor of the control tool. Same action surface, different
   * plumbing: `herdr-app do` for layout (focus/close-tab) and `hc` for the
   * terminal itself (status/read/prompt/cancel). Handles identify their pane
   * by hc ADDRESS ("t7"); `name` (the allocated label) is accepted too.
   */
  async function runAppControl(
    action: string,
    name: string,
    params: { text?: string; lines?: number; wait?: boolean; timeout?: number },
    toolResult: (text: string, isError?: boolean) => { content: { type: "text"; text: string }[]; isError: boolean; details: Record<string, unknown> },
  ) {
    const entry = findHerdrAppAgent(name);
    const address = entry?.address ?? name;
    const delegated = Boolean(entry);
    const refuseUndelegated = (verb: string) =>
      toolResult(`"${name}" was not delegated by this session — refusing to ${verb} an agent this session did not start. If this pane predates a /reload-runtime, interrupt or close it manually (hc interrupt <addr>; \`herdr-app ls\` lists tabs).`, true);
    switch (action) {
      case "list": {
        const entries = getHerdrAppRegistry();
        if (entries.length === 0) {
          return toolResult("No herdr-app-delegated agents this session. Delegation goes to app panes automatically while pi runs in a Herdr app terminal (or with subagent runner).");
        }
        const lines: string[] = [];
        for (const e of entries) {
          const info = await getAppTerminal(e.address, herdrAppCli.exec);
          lines.push(`- ${e.name} · ${e.agentType} · ${info?.status ?? "unknown"} · tab ${e.tabName} / ${e.address} — ${e.task.slice(0, 60)}${e.task.length > 60 ? "…" : ""}`);
        }
        return toolResult(`Delegated herdr-app agents (${entries.length}):\n${lines.join("\n")}`);
      }
      case "status": {
        const info = await getAppTerminal(address, herdrAppCli.exec);
        if (!info) return toolResult(`No herdr-app terminal "${name}".`, true);
        return toolResult(`${name}: ${info.status} (${info.state}; tab ${entry?.tabName ?? "?"}${entry ? ` / ${info.address}` : ""}${info.cwd ? `, cwd ${info.cwd}` : ""})`);
      }
      case "read": {
        const res = await readAppTerminal(address, params.lines ?? 120, herdrAppCli.exec);
        if (!res.ok) return toolResult(`hc read failed: ${res.text}`, true);
        return toolResult(
          res.text.trim() || (entry?.readOnly
            ? "(no readable output — the agent may be rendering on the alternate screen; prompt it and it will reply inline — it has read-only tools and cannot write files)"
            : "(no readable output — the agent may be rendering on the alternate screen; prompt it to write its report to a file)"),
        );
      }
      case "prompt": {
        if (!params.text) return toolResult('Missing text for action "prompt".', true);
        if (Buffer.byteLength(params.text, "utf8") > HERDR_TASK_BUDGET) {
          return toolResult(`Prompt exceeds the ${HERDR_TASK_BUDGET}-byte budget (delivery wrapper included) — shorten it.`, true);
        }
        if (!delegated) return refuseUndelegated("prompt");
        const text = wrapAppTaskPrompt(params.text, entry!.resultFile, entry!.readOnly);
        if (!params.wait) {
          const sent = await sendAppPrompt(address, text, herdrAppCli.exec);
          return toolResult(sent.ok ? `Prompt submitted to ${name}.` : `hc send failed: ${sent.error}`, !sent.ok);
        }
        const timeoutMs = Math.min(params.timeout ?? 120_000, MAX_TIMEOUT_MS);
        const stampBefore = await fs.stat(entry!.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "");
        const outcome = await promptAppAndWait({ address, text, timeoutMs, exec: herdrAppCli.exec });
        if (outcome.error) return toolResult(`${name}: ${outcome.error} (state: ${outcome.state})`, true);
        const collected = await collectAppResult({ handle: entry!, exec: herdrAppCli.exec });
        if (collected.source === "file") {
          const stampAfter = await fs.stat(entry!.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "");
          if (stampAfter === stampBefore) {
            return toolResult(`${name}: ${outcome.state} (no new report file content for this follow-up)`);
          }
        }
        return toolResult(`${name}: ${outcome.state}${collected.output ? `\n\n${collected.output}` : ""}`);
      }
      case "cancel": {
        if (!delegated) return refuseUndelegated("cancel");
        await cancelAppAgent(address, herdrAppCli.exec);
        return toolResult(`Interrupted ${name} (hc interrupt, plus hc kill if it was still working).`);
      }
      case "focus": {
        const tabId = entry?.tabId;
        if (!tabId) return toolResult(`No delegated herdr-app agent named "${name}" (focus needs a tab this session knows).`, true);
        const res = await focusAppTab(tabId, herdrAppCli.exec);
        return toolResult(res.ok ? `Focused tab ${entry!.tabName} (${tabId}).` : `herdr-app tab.select failed: ${res.error}`, !res.ok);
      }
      case "close-tab": {
        if (!delegated) return toolResult(`"${name}" was not delegated by this session — refusing to close tabs this session did not create.`, true);
        if (!entry!.tabCreatedHere) {
          return toolResult(`"${name}" runs in a tab that existed before this session dispatched to it (label match) — reusing it for dispatch, but refusing to close it.`, true);
        }
        const { siblings: busy, self: selfBusy } = await appTabCloseBlockers(entry!, herdrAppCli.exec);
        if (busy.length > 0) {
          return toolResult(`Refusing to close tab ${entry!.tabName}: sibling agent(s) still busy or unverifiable: ${busy.join(", ")}. Cancel them first (action "cancel") or wait until they settle.`, true);
        }
        if (selfBusy) {
          return toolResult(`"${name}" is still ${selfBusy} — cancel it first (action "cancel") or wait for it to settle before closing its tab.`, true);
        }
        const res = await closeAppTab(entry!.tabId, herdrAppCli.exec);
        if (!res.ok) return toolResult(`herdr-app tab.close failed: ${res.error}`, true);
        forgetHerdrAppTab(entry!.tabName);
        return toolResult(`Closed tab ${entry!.tabName} (all its panes).`);
      }
      case "forget": {
        if (!delegated) return toolResult(`"${name}" was not delegated by this session — nothing to forget.`, true);
        forgetHerdrAppTab(entry!.tabName);
        return toolResult(`Forgot ${name} (registry entry only — app tabs/terminals untouched).`);
      }
    }
    return toolResult(`Unknown action "${action}".`, true);
  }

  /** Control-tool handler for Rex-delegated agents (runAppControl's sibling). */
  async function runRexControl(
    action: string,
    name: string,
    params: { text?: string; lines?: number; wait?: boolean; timeout?: number },
    toolResult: (text: string, isError?: boolean) => { content: { type: "text"; text: string }[]; isError: boolean; details: Record<string, unknown> },
  ) {
    const entry = findRexAgent(name);
    const address = entry?.address ?? name;
    const delegated = Boolean(entry);
    const refuseUndelegated = (verb: string) =>
      toolResult(`"${name}" was not delegated by this session — refusing to ${verb} an agent this session did not start. If this pane predates a /reload-runtime, interrupt or close it manually (rex block close <blockId>; \`rex block ls --json\` lists blocks).`, true);
    switch (action) {
      case "list": {
        const entries = getRexRegistry();
        if (entries.length === 0) {
          return toolResult("No rex-delegated agents this session. Delegation goes to rex panes automatically while pi runs in a Rex terminal (or with subagent runner).");
        }
        const lines: string[] = [];
        for (const e of entries) {
          const info = await getRexTerminalState(e.address, rexCli.exec);
          lines.push(`- ${e.name} · ${e.agentType} · ${info?.status ?? "unknown"} · window ${e.tabId} / ${e.address} — ${e.task.slice(0, 60)}${e.task.length > 60 ? "…" : ""}`);
        }
        return toolResult(`Delegated rex agents (${entries.length}):\n${lines.join("\n")}`);
      }
      case "status": {
        const info = await getRexTerminalState(address, rexCli.exec);
        if (!info) return toolResult(`No rex terminal "${name}".`, true);
        return toolResult(`${name}: ${info.status} (${info.state}; window ${entry?.tabId ?? "?"}${entry ? ` / ${info.address}` : ""}${info.cwd ? `, cwd ${info.cwd}` : ""})`);
      }
      case "read": {
        const lines = Math.min(Math.max(Math.trunc(params.lines ?? 120), 1), 1000);
        const res = await readRexBlock(address, rexCli.exec);
        if (!res.ok) return toolResult(`rex block call format failed: ${res.text}`, true);
        const tail = res.text.split("\n").slice(-lines).join("\n").trim();
        return toolResult(
          tail || (entry?.readOnly
            ? "(no readable output — the agent may be rendering on the alternate screen; prompt it and it will reply inline — it has read-only tools and cannot write files)"
            : "(no readable output — the agent may be rendering on the alternate screen; prompt it to write its report to a file)"),
        );
      }
      case "prompt": {
        if (!params.text) return toolResult('Missing text for action "prompt".', true);
        if (Buffer.byteLength(params.text, "utf8") > HERDR_TASK_BUDGET) {
          return toolResult(`Prompt exceeds the ${HERDR_TASK_BUDGET}-byte budget (delivery wrapper included) — shorten it.`, true);
        }
        if (!delegated) return refuseUndelegated("prompt");
        const text = wrapRexTaskPrompt(params.text, entry!.resultFile, entry!.readOnly);
        if (!params.wait) {
          const sent = await sendRexPrompt(address, text, rexCli.exec);
          return toolResult(sent.ok ? `Prompt submitted to ${name}.` : `rex block send failed: ${sent.error}`, !sent.ok);
        }
        const timeoutMs = Math.min(params.timeout ?? 120_000, MAX_TIMEOUT_MS);
        const stampBefore = await fs.stat(entry!.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "");
        const outcome = await promptRexAndWait({ address, text, timeoutMs, exec: rexCli.exec });
        if (outcome.error) return toolResult(`${name}: ${outcome.error} (state: ${outcome.state})`, true);
        const collected = await collectRexResult({ handle: entry!, exec: rexCli.exec });
        if (collected.source === "file") {
          const stampAfter = await fs.stat(entry!.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "");
          if (stampAfter === stampBefore) {
            // Follow-ups reuse the same report file: unchanged content is the
            // PREVIOUS run's report, not this prompt's answer.
            return toolResult(`${name}: ${outcome.state} (no new report file content for this follow-up)`);
          }
        }
        return toolResult(`${name}: ${outcome.state}${collected.output ? `\n\n${collected.output}` : ""}`);
      }
      case "cancel": {
        if (!delegated) return refuseUndelegated("cancel");
        await cancelRexAgent(address, rexCli.exec);
        return toolResult(`Interrupted ${name} (esc, plus ctrl+c if it was still working).`);
      }
      case "focus": {
        const windowId = entry?.tabId;
        if (!windowId) return toolResult(`No delegated rex agent named "${name}" (focus needs a window this session knows).`, true);
        const res = await focusRexWindow(windowId, rexCli.exec);
        return toolResult(res.ok ? `Focused window ${windowId}.` : `rex focus failed: ${res.error}`, !res.ok);
      }
      case "close-tab": {
        if (!delegated) return toolResult(`"${name}" was not delegated by this session — refusing to close windows this session did not create.`, true);
        if (!entry!.tabCreatedHere) {
          return toolResult(`"${name}" runs in a window that existed before this session dispatched to it (label match) — reusing it for dispatch, but refusing to close it.`, true);
        }
        const { siblings: busy, self: selfBusy } = await rexWindowCloseBlockers(entry!, rexCli.exec);
        if (busy.length > 0) {
          return toolResult(`Refusing to close window ${entry!.tabId}: sibling agent(s) still busy or unverifiable: ${busy.join(", ")}. Cancel them first (action "cancel") or wait until they settle.`, true);
        }
        if (selfBusy) {
          return toolResult(`"${name}" is still ${selfBusy} — cancel it first (action "cancel") or wait for it to settle before closing its window.`, true);
        }
        const res = await closeRexWindow(entry!.tabId, rexCli.exec);
        if (!res.ok) return toolResult(`rex window close failed: ${res.error}`, true);
        forgetRexWindow(entry!.tabId);
        return toolResult(`Closed window ${entry!.tabId} (all its panes).`);
      }
      case "forget": {
        if (!delegated) return toolResult(`"${name}" was not delegated by this session — nothing to forget.`, true);
        forgetRexAgent(entry!.name);
        return toolResult(`Forgot ${name} (registry entry only — rex windows/blocks untouched).`);
      }
    }
    return toolResult(`Unknown action "${action}".`, true);
  }

  const HerdrControlParams = Type.Object({
    action: StringEnum(["list", "status", "read", "prompt", "cancel", "focus", "close-tab", "forget"] as const, {
      description:
        "list: delegated agents with live states; status: one agent's lifecycle state; " +
        "read: recent pane output (best-effort — TUI agents render on the alternate screen); " +
        "prompt: send a follow-up to the agent's session; cancel: interrupt (esc, then ctrl+c); " +
        "focus: raise the agent's tab; close-tab: close the tab of an agent this session delegated; " +
        "forget: drop a stale registry entry (e.g. after its tab was closed outside this session).",
    }),
    name: Type.Optional(Type.String({ description: "Herdr agent name (e.g. scout-1, from action \"list\"). Required for every action except list." })),
    text: Type.Optional(Type.String({ description: "Follow-up prompt text (action: prompt)." })),
    lines: Type.Optional(Type.Number({ description: "action: read — lines of recent output (default 120)." })),
    wait: Type.Optional(Type.Boolean({ description: "action: prompt — wait for a settled state and collect the report (default: submit and return immediately)." })),
    timeout: Type.Optional(Type.Number({ description: "action: prompt with wait:true — timeout in ms (default 120000)." })),
  });

  pi.registerTool({
    name: "herdr",
    label: "Herdr",
    description: [
      "Control agents this session delegated to visible panes — herdr TUI (HERDR_ENV), herdr-app (HC_TERMINAL_ID), or rex (REX_SESSION; subagent delegation is automatic in all three).",
      "Actions: list, status, read, prompt, cancel, focus, close-tab, forget.",
    ].join(" "),
    parameters: HerdrControlParams,
    promptSnippet: "Control delegated pane agents — herdr/rex (list/status/read/prompt/cancel/focus/close-tab/forget)",
    promptGuidelines: [
      "Use for oversight of delegated subagents (herdr or rex): status/read to inspect, prompt to continue an agent's session, cancel to interrupt, focus to raise its tab/window, forget to drop a stale registry entry.",
      "A blocked agent waits for human input — answer it in the pane directly, or cancel and re-delegate.",
      "prompt/cancel/forget only accept agents this session delegated and close-tab only tabs/windows it created; status/read/focus can inspect any live agent.",
      "read is best-effort: pi renders on the terminal's alternate screen, so finished reports may not be scrollback-visible (delegated tasks deliver via report files instead).",
    ],
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const toolResult = (text: string, isError = false) => ({
        content: [{ type: "text" as const, text }],
        isError,
        details: {},
      });
      const tuiMode = herdrTuiEnvDetected();
      const appMode = !tuiMode && herdrAppEnvDetected();
      const rexMode = !tuiMode && !appMode && rexEnvDetected() && await probeRexBinary(rexCli.exec);
      if (!tuiMode && !appMode && !rexMode) {
        return toolResult("Not running inside a multiplexer: no HERDR_ENV (herdr TUI), no HC_TERMINAL_ID (herdr-app), and no REX_SESSION (rex). Start pi inside a herdr pane, a Herdr app terminal, or a Rex terminal to delegate agents to visible panes.", true);
      }
      if (herdrDisabled(undefined)) {
        // Delegated child session (PI_SUBAGENT_HERDR=off): no pane control.
        return toolResult("Pane-delegation control is disabled in this session (PI_SUBAGENT_HERDR=off child guard).", true);
      }
      if (params.action !== "list" && !params.name) {
        return toolResult(`Missing name for action "${params.action}". Use an agent name from action "list" (e.g. scout-1).`, true);
      }
      const name = params.name!;
      if (appMode) return runAppControl(params.action, name, params, toolResult);
      if (rexMode) return runRexControl(params.action, name, params, toolResult);
      // Mutating actions are scoped to agents this session delegated —
      // the model must not drive (or kill) panes it never spawned.
      if ((params.action === "prompt" || params.action === "cancel") && !isDelegatedHerdrAgent(name)) {
        return toolResult(`"${name}" was not delegated by this session — refusing to ${params.action} an agent this session did not start. If this pane predates a /reload-runtime, interrupt or close it manually (herdr tab close <tabId>; tab id via herdr status).`, true);
      }
      switch (params.action) {
        case "list": {
          const entries = getHerdrRegistry();
          if (entries.length === 0) {
            return toolResult("No herdr-delegated agents this session. Delegation goes to herdr panes automatically while pi runs inside herdr (or with subagent runner:\"herdr\").");
          }
          const live = await listHerdrAgents(herdrCli.exec);
          const stateByPane = new Map(live.filter((a) => a.paneId).map((a) => [a.paneId!, a.status ?? "unknown"]));
          const lines = entries.map((e) =>
            `- ${e.name} · ${e.agentType} · ${stateByPane.get(e.paneId) ?? "unknown"} · tab ${e.tabId} / pane ${e.paneId} — ${e.task.slice(0, 60)}${e.task.length > 60 ? "…" : ""}`,
          );
          return toolResult(`Delegated herdr agents (${entries.length}):\n${lines.join("\n")}`);
        }
        case "status": {
          const info = await getAgentInfo(name, herdrCli.exec);
          if (!info) {
            return toolResult(`No herdr agent named "${name}".`, true);
          }
          return toolResult(`${name}: ${info.status ?? "unknown"} (tab ${info.tabId ?? "?"} / pane ${info.paneId ?? "?"}${info.cwd ? `, cwd ${info.cwd}` : ""})`);
        }
        case "read": {
          // Clamp scrollback size and cap the returned bytes (consistent with
          // report-file caps) — lines comes straight from the model.
          const lines = Math.min(Math.max(Math.trunc(params.lines ?? 120), 1), 1000);
          const res = await herdrCli.exec(
            "herdr",
            ["agent", "read", name, "--source", "recent-unwrapped", "--lines", String(lines)],
            { timeout: 10_000 },
          );
          const roEntry = getHerdrRegistry().find((e) => e.name === name);
          const text = res.code === 0
            ? res.stdout.trim().slice(0, MAX_REPORT_BYTES) || (roEntry?.readOnly
              ? "(no readable output — the agent may be rendering on the alternate screen; prompt it and it will reply inline — it has read-only tools and cannot write files)"
              : "(no readable output — the agent may be rendering on the alternate screen; prompt it to write its report to a file)")
            : `herdr agent read failed: ${(res.stderr || res.stdout).trim().split("\n")[0]}`;
          return toolResult(text, res.code !== 0);
        }
        case "prompt": {
          if (!params.text) {
            return toolResult('Missing text for action "prompt".', true);
          }
          if (Buffer.byteLength(params.text, "utf8") > HERDR_TASK_BUDGET) {
            return toolResult(`Prompt exceeds the ${HERDR_TASK_BUDGET}-byte budget (argv ceiling incl. delivery wrapper) — shorten it.`, true);
          }
          const entry = getHerdrRegistry().find((e) => e.name === name);
          // Delegated agents keep the delivery contract on follow-ups too
          // (report file — or inline reply for read-only children).
          const text = entry ? wrapTaskPrompt(params.text, entry.resultFile, entry.readOnly) : params.text;
          if (params.wait) {
            // F16: the schema documents the 60-min ceiling — clamp, don't
            // trust, the model-supplied timeout.
            const timeoutMs = Math.min(params.timeout ?? 120_000, MAX_TIMEOUT_MS);
            const fileStampBefore = entry
              ? await fs.stat(entry.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "")
              : "";
            // Stalled-turn recovery evidence (same baseline as the runner path).
            const stamp = entry ? await captureEvidenceStamp(entry, name, herdrCli.exec) : undefined;
            // Abortable: an aborted tool call interrupts the wait (esc to the
            // child) instead of blocking until the CLI timeout.
            const outcome = await new Promise<PromptOutcome>((resolve) => {
              let settled = false;
              const onAbort = () => {
                if (settled) return;
                settled = true;
                _signal?.removeEventListener("abort", onAbort);
                void cancelAgent(name, herdrCli.exec);
                resolve({ state: "unknown", delivered: false, error: "aborted: tool call cancelled" });
              };
              _signal?.addEventListener("abort", onAbort, { once: true });
              promptAndWait({
                name,
                text,
                timeoutMs,
                exec: herdrCli.exec,
                evidence: entry
                  ? {
                    resultFile: entry.resultFile,
                    readOnly: entry.readOnly,
                    stamp: stamp!,
                  }
                  : undefined,
              }).then((o) => {
                if (settled) return;
                settled = true;
                _signal?.removeEventListener("abort", onAbort);
                resolve(o);
              }, () => {
                if (settled) return;
                settled = true;
                _signal?.removeEventListener("abort", onAbort);
                resolve({ state: "unknown", delivered: false, error: "herdr agent prompt failed" });
              });
            });
            if (outcome.error) {
              return toolResult(`${name}: ${outcome.error} (state: ${outcome.state})`, true);
            }
            let output = "";
            if (entry) {
              const collected = await collectResult({ handle: entry, exec: herdrCli.exec });
              // Follow-ups reuse the same report file: only return its content
              // if THIS prompt changed it — otherwise the previous run's report
              // would come back as the answer.
              if (collected.source === "file") {
                const stampAfter = await fs.stat(entry.resultFile).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => "");
                if (stampAfter === fileStampBefore) {
                  // Unchanged file = the previous run's report — don't return
                  // it as the answer to this prompt.
                  return toolResult(`${name}: ${outcome.state} (no new report file content for this follow-up)`);
                }
                output = collected.output;
              } else {
                output = collected.output;
              }
            }
            return toolResult(`${name}: ${outcome.state}${output ? `\n\n${output}` : ""}`);
          }
          const res = await herdrCli.exec("herdr", ["agent", "prompt", name, text], { timeout: 15_000 });
          return toolResult(
            res.code === 0 ? `Prompt submitted to ${name}.` : `herdr agent prompt failed: ${(res.stderr || res.stdout).trim().split("\n")[0]}`,
            res.code !== 0,
          );
        }
        case "cancel": {
          await cancelAgent(name, herdrCli.exec);
          return toolResult(`Sent esc to ${name} (plus ctrl+c if it was still working).`);
        }
        case "focus": {
          const tabId = getHerdrRegistry().find((e) => e.name === name)?.tabId
            ?? (await getAgentInfo(name, herdrCli.exec))?.tabId;
          if (!tabId) {
            return toolResult(`No herdr agent named "${name}".`, true);
          }
          const res = await herdrCli.exec("herdr", ["tab", "focus", tabId], { timeout: 10_000 });
          return toolResult(
            res.code === 0 ? `Focused tab ${tabId}.` : `herdr tab focus failed: ${(res.stderr || res.stdout).trim().split("\n")[0]}`,
            res.code !== 0,
          );
        }
        case "close-tab": {
          const entry = getHerdrRegistry().find((e) => e.name === name);
          if (!entry) {
            return toolResult(`"${name}" was not delegated by this session — refusing to close tabs this session did not create. If this pane predates a /reload-runtime, close it manually (herdr tab close <tabId>; tab id via herdr status).`, true);
          }
          if (!canCloseHerdrTab(name)) {
            return toolResult(`"${name}" runs in a tab that existed before this session dispatched to it (label match) — reusing it for dispatch, but refusing to close it.`, true);
          }
          // Same-type agents share one tab: closing it kills every pane in it,
          // so refuse while the named agent or a sibling is still doing work.
          const live = await listHerdrAgents(herdrCli.exec);
          const stateByPane = new Map(live.filter((a) => a.paneId).map((a) => [a.paneId!, a.status]));
          const { siblings: busy, self: selfBusy } = herdrTabCloseBlockers(name, stateByPane);
          if (busy.length > 0) {
            return toolResult(`Refusing to close tab ${entry.tabId}: sibling agent(s) still busy or unverifiable: ${busy.join(", ")}. Cancel them first (herdr action "cancel") or wait until they settle.`, true);
          }
          if (selfBusy) {
            return toolResult(`"${name}" is still ${selfBusy} — cancel it first (herdr action "cancel") or wait for it to settle before closing its tab.`, true);
          }
          const res = await herdrCli.exec("herdr", ["tab", "close", entry.tabId], { timeout: 10_000 });
          if (res.code !== 0) {
            return toolResult(`herdr tab close failed: ${(res.stderr || res.stdout).trim().split("\n")[0]}`, true);
          }
          forgetHerdrTab(entry.tabId);
          return toolResult(`Closed tab ${entry.tabId} (all ${entry.agentType} panes in it).`);
        }
        case "forget": {
          // Registry hygiene: drops a stale entry (e.g. its tab was closed
          // outside this session). Never touches herdr state.
          if (!isDelegatedHerdrAgent(name)) {
            return toolResult(`"${name}" was not delegated by this session — nothing to forget.`, true);
          }
          forgetHerdrAgent(name);
          return toolResult(`Forgot ${name} (registry entry only — herdr panes/tabs untouched).`);
        }
      }
    },
  });
  // /agent command — switch between subagent threads.
  // When a thread is selected, the viewer replaces the main TUI (not overlay).
  pi.registerCommand("agent", {
    description: "Switch to a subagent thread to view its work in isolation",
    handler: async (_args, ctx) => {
      // Show picker overlay
      const selectedId = await showAgentPicker(ctx, buildPickerItems(threadStore.getAllThreads()));
      if (!selectedId) return; // Cancelled — stay in current view

      // Main selected — close viewer if active, return to conversation
      if (selectedId === "__main__") {
        if (activeViewerDone) {
          activeViewerDone();
          activeViewerDone = null;
        }
        return;
      }

      // Close existing viewer (if any) before opening new one
      if (activeViewerDone) {
        activeViewerDone();
        activeViewerDone = null;
      }

      // Show thread viewer (re-resolve against current store)
      const freshThreads = threadStore.getAllThreads();
      const idx = freshThreads.findIndex((t) => t.id === selectedId);
      if (idx === -1) {
        ctx.ui.notify("Selected subagent thread no longer exists.", "warning");
        return;
      }

      await showThreadViewer(ctx, freshThreads, idx);
    },
  });

  // ---------------------------------------------------------------------------
  // Module-level viewer state (so /agent can close an active viewer)
  // ---------------------------------------------------------------------------
  let activeViewerDone: (() => void) | null = null;

  // ---------------------------------------------------------------------------
  // Picker helpers (shared between /agent handler and Ctrl+P in viewer)
  // ---------------------------------------------------------------------------

  interface PickerItem { value: string; label: string; description: string }

  function buildPickerItems(threads: SubagentThread[]): PickerItem[] {
    const items: PickerItem[] = [
      { value: "__main__", label: "Main [default]", description: "(current)" },
    ];
    for (const t of threads) {
      let statusIcon: string;
      switch (t.status) {
        case "running": statusIcon = "⏳"; break;
        case "completed": statusIcon = "✓"; break;
        case "failed": statusIcon = "✗"; break;
        case "aborted": statusIcon = "✗"; break;
      }
      let modeTag = "";
      if (t.mode === "parallel-task") modeTag = " [parallel]";
      else if (t.mode === "chain-step") modeTag = " [chain]";
      const label = `${statusIcon} ${t.agentName}${modeTag}`;
      const desc = t.task.length > 60 ? `${t.task.slice(0, 57)}...` : t.task;
      items.push({ value: t.id, label, description: desc });
    }
    return items;
  }

  async function showAgentPicker(
    ctx: { ui: { custom: <T>(factory: any, opts?: any) => Promise<T> } },
    items: PickerItem[],
  ): Promise<string | null> {
    return ctx.ui.custom<string | null>((tui: any, theme: any, _kb: any, done: (value: string | null) => void) => {
      const container = new Container();
      container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));
      container.addChild(new Text(theme.fg("accent", theme.bold("Subagents")), 1, 0));
      container.addChild(new Text(theme.fg("dim", "⌥ + ← previous, ⌥ + → next."), 1, 0));

      const selectList = new SelectList(
        items.map((it) => ({ value: it.value, label: it.label, description: it.description })),
        Math.min(items.length + 2, 15),
        {
          selectedPrefix: (t: string) => theme.fg("accent", t),
          selectedText: (t: string) => theme.fg("accent", t),
          description: (t: string) => theme.fg("muted", t),
          scrollInfo: (t: string) => theme.fg("dim", t),
          noMatch: (t: string) => theme.fg("warning", t),
        },
      );
      selectList.onSelect = (item) => done(item.value);
      selectList.onCancel = () => done(null);
      container.addChild(selectList);

      container.addChild(new Text(
        `${theme.fg("dim", "↑↓ navigate · enter select · esc back")}`,
        1, 0,
      ));

      container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));

      return {
        render: (w: number) => container.render(w),
        invalidate: () => container.invalidate(),
        handleInput: (data: string) => { selectList.handleInput(data); tui.requestRender(); },
      };
    }, { overlay: true });
  }

  // Helper: show thread viewer as overlay so editor remains visible.
  // Uses dynamic thread list + store subscriptions for live progress.
  // Ctrl+P opens picker overlay to jump to any thread.
  async function showThreadViewer(
    ctx: { ui: { custom: <T>(factory: any, opts?: any) => Promise<T> } },
    _threads: SubagentThread[],
    startIndex: number,
  ): Promise<void> {
    let currentIndex = startIndex;

    // Resolve thread list dynamically
    const getThreads = () => threadStore.getAllThreads();

    // Overlay mode: viewer appears above editor, Esc dismisses
    await ctx.ui.custom<void>((tui: any, theme: any, _kb: any, done: () => void) => {
      let unsubscribe: (() => void) | undefined;
      let closed = false;

      const cleanup = () => {
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = undefined;
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        activeViewerDone = null;
        done();
      };

      // Track this viewer so /agent can close it before opening a new one
      activeViewerDone = close;

      function makeCallbacks(): ThreadViewerCallbacks {
        const list = getThreads();
        return {
          onClose: close,
          onPrev: () => {
            const current = getThreads();
            if (currentIndex > 0) {
              currentIndex--;
              viewer.setThread(current[currentIndex], makeCallbacks());
              tui.requestRender();
            }
          },
          onNext: () => {
            const current = getThreads();
            if (currentIndex < current.length - 1) {
              currentIndex++;
              viewer.setThread(current[currentIndex], makeCallbacks());
              tui.requestRender();
            }
          },
          hasPrev: currentIndex > 0,
          hasNext: currentIndex < list.length - 1,
        };
      }

      const list = getThreads();
      if (list.length === 0 || currentIndex < 0 || currentIndex >= list.length) {
        close();
        return {
          render: (_w: number) => [],
          invalidate: () => {},
          handleInput: (_data: string) => {},
          dispose: () => {
          cleanup();
          if (activeViewerDone === close) activeViewerDone = null;
          closed = true;
        },
        };
      }

      const viewer = new ThreadViewer(list[currentIndex], makeCallbacks(), theme);
      let pickerOpen = false;

      // Subscribe to thread store for live updates (after viewer is created)
      unsubscribe = threadStore.subscribe(() => {
        const current = getThreads();
        if (current.length === 0) {
          close();
          return;
        }
        currentIndex = Math.min(currentIndex, current.length - 1);
        viewer.setThread(current[currentIndex], makeCallbacks());
        tui.requestRender();
      });

      return {
        render: (w: number) => viewer.render(w),
        invalidate: () => viewer.invalidate(),
        handleInput: (data: string) => {
          // Ctrl+P opens the picker to jump between threads
          if (data === "\x10") {
      if (!pickerOpen) {
        pickerOpen = true;
        openThreadPicker().finally(() => { pickerOpen = false; });
      }
            return;
          }
          viewer.handleInput(data);
          tui.requestRender();
        },
        dispose: () => {
          cleanup();
          if (activeViewerDone === close) activeViewerDone = null;
          closed = true;
        },
      };

      // Opens picker overlay on top of viewer to jump to any thread
      async function openThreadPicker() {
        const items = buildPickerItems(getThreads());
        const selectedId = await showAgentPicker(ctx, items);
        if (!selectedId) return;
        if (selectedId === "__main__") { close(); return; }
        const idx = getThreads().findIndex((t) => t.id === selectedId);
        if (idx >= 0) {
          currentIndex = idx;
          viewer.setThread(getThreads()[currentIndex], makeCallbacks());
          tui.requestRender();
        }
      }
    }, { overlay: true, overlayOptions: { maxHeight: "70%" } }); // Overlay: editor stays visible below
  }
  // ── /diff + /review ───────────────────────────────────────────────────────
  // One shared Git scope (lib/review-scope.ts), two consumers: /diff renders
  // it, /review hands it to the bundled `reviewer` agent as a LEAN SDK child.
  // Both live here because the reviewer contract, the model pool and the
  // fallback chain belong to this module — and the kill switch must gate both
  // halves (a /review with no reviewer to dispatch is a lie).
  const runGitScopeCommands = {
    async collect(args: string, ctx: ExtensionContext) {
      const parsed = parseReviewScope(args);
      if (!parsed.ok) return { ok: false as const, error: parsed.error };
      const collected = await collectReviewScope(ctx.cwd, parsed.scope);
      if (!collected.ok) return { ok: false as const, error: collected.error };
      return { ok: true as const, scope: collected.scope, requested: parsed.scope };
    },
  };

  pi.registerCommand("diff", {
    description: "Show the working-tree diff (staged, unstaged, untracked) in a scrollable view. Usage: /diff [--base <ref>] [-- <path>]",
    handler: async (args, ctx) => {
      // Host-only: an in-process child (a2a dispatch / subagent child) can be
      // handed "/diff" as task text and pi expands extension commands by
      // default — running one there would emit into the HOST's stdout.
      if (isChildSession(ctx.sessionManager)) return;
      const out = await runGitScopeCommands.collect(args, ctx);
      if (!out.ok) {
        // ui.notify is a no-op in print mode — a piped run would exit 0 with an
        // empty file and no hint that the arguments were wrong.
        reportHostStatus(ctx, out.error, "error");
        return;
      }
      const { scope } = out;
      if (ctx.mode === "tui" && ctx.hasUI) {
        await showDiffView(ctx, scope);
        return;
      }
      // json hosts have no ui.notify and /diff persists no entry (the view IS
      // its output), so a raw text channel would emit nothing. Persist the
      // rendered scope as an entry — that ships as an `entry_appended` event.
      if (ctx.mode === "json") {
        pi.appendEntry("ceulen-diff", { text: renderScope(scope, { bodies: true }) });
        return;
      }
      emitHostVisible(ctx, renderScope(scope, { bodies: true }));
    },
  });

  pi.registerCommand("review", {
    description: "Review the working-tree diff (staged, unstaged, untracked) with the bundled reviewer agent. Sends the selected code to the reviewer model. Usage: /review [--base <ref>] [-- <path>]",
    handler: async (args, ctx) => {
      // TUI renders the persisted `ceulen-review` entry; only off-TUI hosts
      // need the text channel — emitting in the TUI would render the whole
      // report a second time as a notification.
      // Host-only (see /diff): a child must never run a review or spend the
      // host's reviewer model.
      if (isChildSession(ctx.sessionManager)) return;
      const emitReview = (text: string) => {
        if (needsTextOutput(ctx as never)) emitHostVisible(ctx, text);
      };
      const out = await runGitScopeCommands.collect(args, ctx);
      if (!out.ok) {
        // ui.notify is a no-op in print mode — a piped run would exit 0 with an
        // empty file and no hint that the arguments were wrong.
        reportHostStatus(ctx, out.error, "error");
        return;
      }
      const { scope } = out;
      if (scope.files.length === 0) {
        // This path appends no entry, so emitReview's TUI no-op would leave the
        // user with no feedback at all — a one-line notify is not the
        // double-render the gate exists for.
        const view = { scopeLabel: scope.scopeLabel, failure: undefined, report: { summary: "Nothing to review — the working tree has no changes in scope.", findings: [] } };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      const reviewer = discoverAgents(ctx.cwd, "both", bundledAgentsDir).agents.find((a) => a.name === "reviewer");
      if (!reviewer) {
        const view = { scopeLabel: scope.scopeLabel, failure: "the bundled reviewer agent is not available — reinstall ceulen or check the agents directory." };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      // Reviewer model/effort pins + the role fallback chain, exactly as the
      // subagent tool resolves them (no second resolution path).
      const rolesCfg = readSubagentRoles(ctx);
      const chain = resolveAgentModelChain(reviewer, rolesCfg);
      if (chain.unresolved.length > 0 && chain.candidates.length === 0) {
        const view = { scopeLabel: scope.scopeLabel, failure: `Unresolved model role(s): ${chain.unresolved.join(", ")} — fix subagent.roles.` };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }
      const resolved = await resolveModelWithColdStartRetry(ctx, chain.candidates);
      if (!resolved.model) {
        const view = {
          scopeLabel: scope.scopeLabel,
          failure: `no reviewer model resolved (tried: ${resolved.attempted.join(", ") || "none"}). Configure subagent.roles or a parent model.`,
        };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      const subSettings = readSubagentSettings(ctx);
      const timeouts = resolveChildTimeouts({
        agentTimeoutMins: reviewer.timeout,
        idleTimeoutMins: subSettings.idleTimeoutMins,
        hardTimeoutMins: subSettings.hardTimeoutMins,
      });
      if (timeouts.error) {
        const view = { scopeLabel: scope.scopeLabel, failure: timeouts.error };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      if (ctx.mode === "tui" && ctx.hasUI) ctx.ui.notify(`Reviewing ${scope.files.length} file(s)…`, "info");

      // LEAN child: read-only built-ins only, no inherited extensions. A local
      // user/project reviewer override can therefore never smuggle in bash or a
      // mutator — the tool list is fixed here, not from frontmatter.
      // Rate-limit fallback reuses runWithModelFallback (the subagent tool's
      // single source of truth), so /review honours the same chain + thinking
      // resolution and never invents a second resolution path.
      const result = await runWithModelFallback<SubAgentResult>({
        candidates: chain.candidates,
        parentModel: ctx.model,
        modelRegistry: ctx.modelRegistry,
        thinkingByCandidate: chain.thinkingByCandidate,
        defaultThinking: effectiveAgentThinking(reviewer, rolesCfg),
        runAttempt: (model, thinkingLevel) => runSubAgent({
          cwd: ctx.cwd,
          systemPrompt: reviewer.systemPrompt,
          task: reviewPayload(scope),
          tools: ["read", "grep", "find", "ls"],
          model,
          modelRuntime: (ctx.modelRegistry as any).runtime,
          authStorage: (ctx.modelRegistry as any).authStorage,
          modelRegistry: ctx.modelRegistry,
          signal: ctx.signal,
          timeoutMs: timeouts.timeoutMs ?? 3 * 60_000,
          hardTimeoutMs: REVIEW_WALL_MS,
          agentName: "reviewer",
          thinkingLevel,
          loadExtensions: false,
          projectTrusted: ctx.isProjectTrusted(),
        }),
        isRateLimited: (r) => isRetryableModelResult(r),
        onExhausted: (reason, tried) => ({
          agent: "reviewer",
          task: "",
          exitCode: 1,
          status: "error" as const,
          stopReason: "error",
          messages: [],
          stderr: "",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
          errorMessage: `no reviewer model available (${reason}); tried: ${tried.join(" -> ") || "none"}.`,
        }),
      });

      const modelName = result.model ?? `${resolved.model.provider}/${resolved.model.id}`;
      const output = getFinalOutput(result.messages);
      if (result.status !== "success" || !output.trim()) {
        const reason = result.errorMessage || result.stderr || (output.trim() ? `child ${result.status}` : "the reviewer returned no output");
        const view = { scopeLabel: scope.scopeLabel, model: modelName, failure: reason };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      let report: ReviewReport;
      try {
        report = parseReviewReport(output);
      } catch (err) {
        const view = {
          scopeLabel: scope.scopeLabel,
          model: modelName,
          failure: `unusable reviewer response — ${err instanceof Error ? err.message : String(err)}`,
        };
        pi.appendEntry("ceulen-review", view);
        emitReview(renderReviewView(view));
        return;
      }

      // Staleness: if the scope moved while the child ran, the verdict covers a
      // tree that no longer exists. Never report that as a complete clean review.
      let stale: string | undefined;
      try {
        const recollected = await collectReviewScope(ctx.cwd, out.requested);
        if (!recollected.ok) stale = `the scope could not be re-verified (${recollected.error}) — the report may be stale.`;
        else if (recollected.scope.fingerprint !== scope.fingerprint) stale = "the working tree changed while the reviewer ran — the report may be stale.";
      } catch {
        stale = "the scope could not be re-verified — the report may be stale.";
      }

      const view = { scopeLabel: scope.scopeLabel, model: modelName, report, stale };
      pi.appendEntry("ceulen-review", view);
      emitReview(renderReviewView(view));
    },
  });

}
