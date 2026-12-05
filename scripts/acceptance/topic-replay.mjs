import assert from "node:assert/strict";

export function topicReplay(issue) {
  const release = process.env.ORTH17_REPLAY === "1";
  const topicPort = 45680 + (issue - 12) * 10;
  const port = release ? Number(process.env.ORTH17_PORT_BASE ?? 45720) : topicPort;
  const dbIssue = release ? 17 : issue;
  const origin = offset => "http://127.0.0.1:" + (port + offset);
  return {
    release,
    app: origin(1),
    governance: origin(2),
    ops: origin(3),
    database: role => `postgresql://orth${dbIssue}_${role}@127.0.0.1:${port}/orth${dbIssue}`,
    originals: release ? `.orth-data/official/${issue}` : issue < 14 ? ".orth-data/originals" : ".orth-data/sources",
    evidence: release ? `.orth-data/evidence/${issue}` : ".orth-data/evidence"
  };
}

export function verifyTopicReplay(replay) {
  assert.equal(process.env.ORTH_APPLICATION_API_ORIGIN, replay.app);
  assert.equal(process.env.ORTH_GOVERNANCE_API_URL, replay.governance + "/api/governance/v1/");
  assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, replay.ops);
  assert.equal(process.env.ORTH_WORKER_DATABASE_URL, replay.database("worker"));
}
