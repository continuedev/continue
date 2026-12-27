import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backgroundJobService } from "../services/BackgroundJobService.js";

import { JobsSelector } from "./JobsSelector.js";

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

function start(command: string, output = "") {
  const job = backgroundJobService.createJob(command)!;
  job.status = "running";
  job.output = output;
  return job;
}

beforeEach(() => {
  for (const j of backgroundJobService.getAllJobs()) {
    (
      backgroundJobService as unknown as { jobs: Map<string, unknown> }
    ).jobs.delete(j.id);
  }
});
afterEach(() => vi.useRealTimers());

describe("/jobs", () => {
  it("shows state, running time, id, command and the last line of each job", async () => {
    const job = start("npm run dev", "ready\nlistening on 3000\n");
    const ended = start("npm test");
    backgroundJobService.completeJob(ended.id, 1);
    const { lastFrame, unmount } = render(<JobsSelector onCancel={() => {}} />);
    await flush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Running");
    expect(frame).toContain(job.id);
    expect(frame).toContain("npm run dev");
    expect(frame).toContain("listening on 3000");
    expect(frame).toContain("Failed (exit 1)");
    // running jobs come first
    expect(frame.indexOf("npm run dev")).toBeLessThan(
      frame.indexOf("npm test"),
    );
    unmount();
  });

  it("stops the selected running job from the list with x", async () => {
    const job = start("npm run dev");
    const { stdin, lastFrame, unmount } = render(
      <JobsSelector onCancel={() => {}} />,
    );
    await flush();
    stdin.write("x");
    await flush();
    expect(job.status).toBe("cancelled");
    expect(lastFrame()).toContain("Stopped");
    unmount();
  });

  it("x stops the job that was selected, after the list reorders", async () => {
    const a = start("job-a");
    const b = start("job-b");
    const c = start("job-c");
    a.startTime = new Date(1000);
    b.startTime = new Date(2000);
    c.startTime = new Date(3000);
    const { stdin, lastFrame, unmount } = render(
      <JobsSelector onCancel={() => {}} />,
    );
    await flush();
    stdin.write("\u001b[B"); // down: job-b
    await flush();
    backgroundJobService.completeJob(a.id, 0); // a moves below the running ones
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(lastFrame()).toMatch(/\u276f[^\n]*\n?[^\n]*job-b/);
    stdin.write("x");
    await flush();
    expect(b.status).toBe("cancelled");
    expect(c.status).toBe("running");
    unmount();
  }, 15_000);
});
