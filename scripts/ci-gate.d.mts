interface Run {
  status: string;
  conclusion: string;
  url: string;
}

/** Whether a push may go ahead; `reason` says what to do when it may not. */
export function pushVerdict(push: {
  remoteRef: string;
  from: string;
  to: string;
  changed: string[];
  runs: Run[];
}): { ok: boolean; reason?: string };
