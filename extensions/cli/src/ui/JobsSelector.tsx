import { Box, Text, useInput } from "ink";
import React, { useEffect, useState } from "react";

import {
  BackgroundJob,
  backgroundJobService,
} from "../services/BackgroundJobService.js";
import { truncateOutputFromStart } from "../util/truncateOutput.js";

import { jobRows, orderJobs } from "./jobRows.js";
import { defaultBoxStyles } from "./styles.js";

interface JobsSelectorProps {
  onCancel: () => void;
}

type ViewMode = "list" | "detail";

function getStatusColor(status: BackgroundJob["status"]): string {
  if (status === "running" || status === "pending") return "yellow";
  if (status === "completed") return "green";
  return "red";
}

function formatDuration(job: BackgroundJob): string {
  const endTime = job.endTime ? job.endTime.getTime() : Date.now();
  return `${Math.round((endTime - job.startTime.getTime()) / 1000)}s`;
}

export function JobsSelector({ onCancel }: JobsSelectorProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [selectedJob, setSelectedJob] = useState<BackgroundJob | null>(null);
  const [jobs, setJobs] = useState(() =>
    orderJobs(backgroundJobService.getAllJobs()),
  );

  // The selection is a job, not a place: the list reorders as jobs end
  const [selectedId, setSelectedId] = useState(() => jobs[0]?.id);
  const ordered = orderJobs(jobs);
  const selected = ordered.find((j) => j.id === selectedId) ?? ordered[0];
  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  const move = (by: number) => {
    if (!selected) return;
    const next = ordered.indexOf(selected) + by;
    setSelectedId(ordered[(next + ordered.length) % ordered.length].id);
  };

  // Refetch the job details every 1 second
  useEffect(() => {
    const interval = setInterval(() => {
      if (viewMode === "detail" && selectedJob) {
        const freshJob = backgroundJobService.getJob(selectedJob.id);
        if (freshJob) {
          setSelectedJob(freshJob);
        }
      } else {
        setJobs(orderJobs(backgroundJobService.getAllJobs()));
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [viewMode, selectedJob]);

  useInput((input, key) => {
    // Handle key input when viewing job details
    if (viewMode === "detail") {
      // Go back to list view
      if (key.escape || input === "b") {
        setViewMode("list");
        setSelectedJob(null);
        return;
      }
      // Cancel the selected job if it's still active
      if (input === "x" && selectedJob) {
        const job = backgroundJobService.getJob(selectedJob.id);
        if (job && (job.status === "running" || job.status === "pending")) {
          backgroundJobService.cancelJob(selectedJob.id);
        }
        return;
      }
      return;
    }

    // Handle key input when viewing job list
    if (key.escape || (key.ctrl && input === "c")) {
      onCancel();
      return;
    }

    // Stop the selected job from the list
    if (input === "x" && selected) {
      const job = selected;
      if (job.status === "running" || job.status === "pending") {
        backgroundJobService.cancelJob(job.id);
        setJobs(orderJobs(backgroundJobService.getAllJobs()));
      }
      return;
    }

    // Navigate up and down the job list
    if (key.upArrow) {
      move(-1);
      return;
    }
    if (key.downArrow) {
      move(1);
      return;
    }

    // Select a job to view its details
    if (key.return && selected) {
      setSelectedJob(selected);
      setViewMode("detail");
      return;
    }
  });

  if (jobs.length === 0) {
    return (
      <Box {...defaultBoxStyles("blue")}>
        <Text color="blue" bold>
          Background Jobs
        </Text>
        <Text> </Text>
        <Text color="gray">No background jobs</Text>
        <Text> </Text>
        <Text color="gray">Press Esc to go back</Text>
      </Box>
    );
  }

  if (viewMode === "detail" && selectedJob) {
    const freshJob = selectedJob;
    const { output: lastOutput } = truncateOutputFromStart(freshJob.output, {
      maxLines: 10,
      maxChars: 2000,
    });

    return (
      <Box {...defaultBoxStyles("blue")} flexDirection="column">
        <Text color="blue" bold>
          Job Details
        </Text>
        <Text color="gray">Press Esc/b to go back, x to cancel job</Text>
        <Text> </Text>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">ID:</Text>
          <Text color="cyan">{freshJob.id}</Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">Status:</Text>
          <Text color={getStatusColor(freshJob.status)}>{freshJob.status}</Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">Duration:</Text>
          <Text>{formatDuration(freshJob)}</Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">Command:</Text>
          <Text>{freshJob.command}</Text>
        </Box>

        {freshJob.exitCode !== null && (
          <Box flexDirection="row" gap={1}>
            <Text color="gray">Exit Code:</Text>
            <Text color={freshJob.exitCode === 0 ? "green" : "red"}>
              {freshJob.exitCode}
            </Text>
          </Box>
        )}

        {freshJob.error && (
          <Box flexDirection="row" gap={1}>
            <Text color="gray">Error:</Text>
            <Text color="red">{freshJob.error}</Text>
          </Box>
        )}

        <Text> </Text>
        <Text color="gray">Last 10 lines of output:</Text>
        <Box borderStyle="single" borderColor="gray" paddingX={1}>
          <Text>{lastOutput || "(no output)"}</Text>
        </Box>
      </Box>
    );
  }

  // List screen
  const rows = jobRows(jobs, Date.now());
  return (
    <Box {...defaultBoxStyles("blue")}>
      <Text color="blue" bold>
        Background Jobs ({jobs.length})
      </Text>
      <Text color="gray">
        ↑/↓ to navigate, Enter to view details, x to stop a running job, Esc to
        exit
      </Text>
      <Text> </Text>

      {rows.map((row) => {
        const isSelected = row.id === selected?.id;
        const prefix = isSelected ? "❯ " : "  ";

        return (
          <Box key={row.id} flexDirection="column">
            <Box flexDirection="row" gap={1}>
              <Text color={isSelected ? "cyan" : undefined}>{prefix}</Text>
              <Text color={row.running ? "yellow" : "gray"}>
                {row.state.padEnd(16)}
              </Text>
              <Text color="gray">{row.time.padStart(7)}</Text>
              <Text color="cyan">{row.id}</Text>
              <Text>
                {row.command.substring(0, 40)}
                {row.command.length > 40 ? "..." : ""}
              </Text>
            </Box>
            {row.lastLine ? (
              <Box paddingLeft={4}>
                <Text color="gray">
                  {row.lastLine.substring(0, 100)}
                  {row.lastLine.length > 100 ? "..." : ""}
                </Text>
              </Box>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}
