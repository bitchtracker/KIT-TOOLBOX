// Start-up sequence that never leaves the window blank: every step runs, a failing step is reported, and the app is mounted anyway.

export interface StartupStep {
  /** what the step does, for the message ("load settings") */
  name: string;
  run: () => Promise<unknown>;
}

export interface StartupProblem {
  step: string;
  message: string;
}

/** Run the steps in order. A step that throws does not stop the ones after it; the failures are returned. */
export async function runStartup(steps: StartupStep[]): Promise<StartupProblem[]> {
  const problems: StartupProblem[] = [];
  for (const s of steps) {
    try {
      await s.run();
    } catch (e) {
      problems.push({ step: s.name, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return problems;
}
