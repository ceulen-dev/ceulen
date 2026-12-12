/**
 * Canonical tool classification tiers shared across plan mode and subagent
 * sandboxing. Single source of truth so READ_ONLY_TOOLS, BLOCKED_TOOLS, and
 * DENIED_CHILD_TOOLS never drift when modules add or rename tools.
 */

/** Pure read-only / research tools safe in both plan mode and read-only
 *  subagent sandboxes (no workspace/system mutation). */
export const SHARED_READ_ONLY_TOOLS: readonly string[] = [
  // Built-in reads
  "read", "grep", "find", "ls",
  // FFF fuzzy search
  "ffgrep", "fffind", "fff_multi_grep", "resolve_file", "related_files",
  // Serena read-only navigation & diagnostics
  "serena_status", "serena_list_tools", "serena_get_current_config",
  "serena_check_onboarding_performed", "serena_get_symbols_overview", "serena_find_symbol",
  "serena_find_declaration", "serena_find_implementations", "serena_find_referencing_symbols",
  "serena_search_for_pattern", "serena_get_diagnostics_for_file",
  // Munin read-only memory
  "munin_search", "munin_get", "munin_list", "munin_recent", "munin_capabilities",
  // Pure computation / read-only guidance
  "advisor", "ux_audit", "classify", "think", "tool_search", "todo",
  // Read-only external/code research
  "github", "jfind", "ast_grep", "read_pdf",
  // Web read-only research (web_interact/web_crawl/web_research/web_image/web_chat
  // act on external services and stay outside the read-only tier).
  "web_search", "web_extract", "web_map", "web_screenshot", "web_pdf", "web_a11y", "web_status",
];

/** Plan-mode-only read/planning tools (path-constrained to plans dir or Q&A). */
export const PLAN_EXTRA_READ_ONLY_TOOLS: readonly string[] = [
  "write_plan", "ask_user_question",
];

/** Direct workspace/system mutators — hard-blocked in plan mode. */
export const MUTATOR_BLOCKED_TOOLS: readonly string[] = [
  // File mutation
  "edit", "write", "apply_patch", "ast_edit", "str_replace_editor",
  // Background shell escape hatch
  "shell",
  // Serena file mutation
  "serena_replace_symbol_body", "serena_insert_before_symbol",
  "serena_insert_after_symbol", "serena_rename_symbol",
  "serena_safe_delete_symbol", "serena_replace_content",
  // Munin mutation
  "munin_store", "munin_delete", "munin_share",
  // Autonomous goal completion/mutation
  "goal",
];

/** Delegation / recursive-spawn tools denied inside child subagents. */
export const DELEGATION_TOOLS: readonly string[] = [
  "subagent", "herdr", "a2a_call", "a2a_orchestrate",
];
