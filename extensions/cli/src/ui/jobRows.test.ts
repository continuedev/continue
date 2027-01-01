import { beforeEach, describe, expect, it } from "vitest";

import { BackgroundJobService } from "../services/BackgroundJobService.js";

import { jobRow, jobRows } from "./jobRows.js";

let service: BackgroundJobService;
beforeEach(() => {
  service = new BackgroundJobService();
});
function job(command: string, output = "") {
  const j = service.createJob(command)!;
  j.status = "running";
  j.output = output;
  return j;
}

describe("a job as /jobs shows it", () => {
  it("has the same facts as the editor's list: id, command, state, time, last line", () => {
    const j = job("npm run dev", "ready\nlistening on 3000\n");
    const row = jobRow(j, j.startTime.getTime() + 65_000);
    expect(row).toEqual({
      id: j.id,
      command: "npm run dev",
      running: true,
      state: "Running",
      time: "1:05",
      lastLine: "listening on 3000",
    });
  });

  it("says how a job ended in the editor's words", () => {
    const failed = job("npm test");
    service.completeJob(failed.id, 2);
    expect(jobRow(failed, Date.now()).state).toBe("Failed (exit 2)");
    const ok = job("ls");
    service.completeJob(ok.id, 0);
    expect(jobRow(ok, Date.now()).state).toBe("Finished");
    const stopped = job("serve");
    service.cancelJob(stopped.id);
    expect(jobRow(stopped, Date.now()).state).toBe("Stopped");
    const bad = job("x");
    service.failJob(bad.id, "ENOENT", true);
    expect(jobRow(bad, Date.now()).state).toBe("Did not start");
  });

  it("lists running jobs first", () => {
    const done = job("done");
    service.completeJob(done.id, 0);
    const run = job("run");
    expect(jobRows([done, run], Date.now()).map((r) => r.id)).toEqual([
      run.id,
      done.id,
    ]);
  });
});
