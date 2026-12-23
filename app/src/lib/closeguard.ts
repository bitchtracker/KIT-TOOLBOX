// What to ask before the window closes while work is still going on.
export interface ClosePrompt {
  message: string;
  okLabel: string;
  cancelLabel: string;
}

/** The confirmation prompts for a close request, in the order they must be asked; empty when closing is harmless. */
export function closePrompts(runningJobs: number, recording: boolean): ClosePrompt[] {
  const out: ClosePrompt[] = [];
  if (recording) {
    out.push({
      message: "A recording is in progress. Stop it, save it and close Kit?",
      okLabel: "Stop and save",
      cancelLabel: "Keep running",
    });
  }
  if (runningJobs > 0) {
    out.push({
      message: `${runningJobs} job${runningJobs === 1 ? " is" : "s are"} still running. Closing Kit cancels ${runningJobs === 1 ? "it" : "them"}. Close anyway?`,
      okLabel: "Cancel jobs and close",
      cancelLabel: "Keep running",
    });
  }
  return out;
}
