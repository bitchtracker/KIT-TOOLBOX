// Pure helpers for the Environment Variables editor: reloading one scope and the system-save question.
import type { EnvVar, Scope } from "./envvars";

export interface ScopeVars {
  user: EnvVar[];
  system: EnvVar[];
}

/**
 * Apply a fresh registry read. With `only`, just that scope's saved state and edits are replaced; the other
 * scope keeps its saved state and its unsaved edits. Without it, both scopes are replaced.
 */
export function applyRead(cur: { orig: ScopeVars; draft: ScopeVars }, fresh: ScopeVars, only?: Scope): { orig: ScopeVars; draft: ScopeVars } {
  const clone = (v: EnvVar[]) => v.map((x) => ({ ...x }));
  const u = !only || only === "user";
  const s = !only || only === "system";
  return {
    orig: { user: u ? fresh.user : cur.orig.user, system: s ? fresh.system : cur.orig.system },
    draft: { user: u ? clone(fresh.user) : cur.draft.user, system: s ? clone(fresh.system) : cur.draft.system },
  };
}

/** The question asked before writing machine-wide variables (always asked, elevated or not). */
export function systemSaveQuestion(count: number, elevated: boolean): string {
  const what = `Save ${count} change${count === 1 ? "" : "s"} to System variables? They apply to every user on this PC.`;
  return elevated ? what : `${what} Windows will ask for administrator permission once.`;
}
