import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isChildSession } from "../../../lib/child-session.js";
import { discoverAgents } from "../lib/agents.ts";
import { runWithModelFallback, type ResolvedModel } from "../lib/model.ts";
import { collectReviewScope, parseReviewScope, renderScope } from "../lib/review-scope.ts";
import {
  emitHostVisible,
  needsTextOutput,
  parseReviewReport,
  renderReviewView,
  reportHostStatus,
  REVIEW_WALL_MS,
  reviewPayload,
  showDiffView,
  type ReviewReport,
} from "../lib/review-commands.ts";
import { effectiveAgentThinking, readSubagentRoles, resolveAgentModelChain } from "../lib/roles.ts";
import { getFinalOutput, runSubAgent, type SubAgentResult } from "../lib/runner.ts";
import { isRetryableModelResult, resolveChildTimeouts } from "../lib/security.ts";
import { readSubagentSettings } from "../lib/settings.ts";

export interface ReviewCommandDeps {
  bundledAgentsDir: string;
  resolveModelWithColdStartRetry: (
    ctx: ExtensionContext,
    candidates: readonly string[],
  ) => Promise<ResolvedModel>;
}

/**
 * Registers `/diff` and `/review` — one shared Git scope (`lib/review-scope.ts`),
 * two consumers: `/diff` renders it, `/review` hands it to the bundled `reviewer`
 * agent as a lean read-only SDK child.
 */
export function registerReviewCommands(pi: ExtensionAPI, deps: ReviewCommandDeps): void {
  const { bundledAgentsDir, resolveModelWithColdStartRetry } = deps;

  const collectScope = async (args: string, ctx: ExtensionContext) => {
    const parsed = parseReviewScope(args);
    if (!parsed.ok) return { ok: false as const, error: parsed.error };
    const collected = await collectReviewScope(ctx.cwd, parsed.scope);
    if (!collected.ok) return { ok: false as const, error: collected.error };
    return { ok: true as const, scope: collected.scope, requested: parsed.scope };
  };

  pi.registerCommand("diff", {
    description: "Show the working-tree diff (staged, unstaged, untracked) in a scrollable view. Usage: /diff [--base <ref>] [-- <path>]",
    handler: async (args, ctx) => {
      if (isChildSession(ctx.sessionManager)) return;
      const out = await collectScope(args, ctx);
      if (!out.ok) {
        reportHostStatus(ctx, out.error, "error");
        return;
      }
      const { scope } = out;
      if (ctx.mode === "tui" && ctx.hasUI) {
        await showDiffView(ctx, scope);
        return;
      }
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
      if (isChildSession(ctx.sessionManager)) return;
      const emitReview = (text: string) => {
        if (needsTextOutput(ctx as never)) emitHostVisible(ctx, text);
      };
      const out = await collectScope(args, ctx);
      if (!out.ok) {
        reportHostStatus(ctx, out.error, "error");
        return;
      }
      const { scope } = out;
      if (scope.files.length === 0) {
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
