// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: JobsSelector.tsx
// © 2026 Schwarzemona All rights reserved.
import { Box, Text, useInput } from "ink";
import React, { useEffect, useState } from "react";

import {
  cancelCliTerminalJob,
  getCliTerminalJob,
  getCliTerminalJobs,
  type CliTerminalJob,
  type CliTerminalJobStatus,
} from "../coreBridge/terminalJobs.js";
import { t } from "../i18n.js";
import { truncateOutputFromStart } from "../util/truncateOutput.js";

import { defaultBoxStyles } from "./styles.js";

interface JobsSelectorProps {
  onCancel: () => void;
}

type ViewMode = "list" | "detail";

function getStatusColor(status: CliTerminalJobStatus): string {
  if (status === "running" || status === "background") return "yellow";
  if (status === "completed") return "green";
  return "red";
}

function formatDuration(job: CliTerminalJob): string {
  const endTime = job.endedAt ?? Date.now();
  return `${Math.round((endTime - job.startedAt) / 1000)}s`;
}

function getStatusLabel(status: CliTerminalJobStatus): string {
  switch (status) {
    case "running":
      return t("running", "実行中");
    case "background":
      return t("background", "バックグラウンド");
    case "completed":
      return t("completed", "完了");
    case "failed":
      return t("failed", "失敗");
    default:
      return status;
  }
}

export function JobsSelector({ onCancel }: JobsSelectorProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [jobs, setJobs] = useState(() => getCliTerminalJobs());

  // Refetch the core-backed terminal state every 1 second
  useEffect(() => {
    const interval = setInterval(() => {
      setJobs(getCliTerminalJobs());
    }, 1000);

    return () => {
      clearInterval(interval);
    };
  }, []);

  const selectedJob = selectedJobId
    ? (getCliTerminalJob(selectedJobId) ?? null)
    : null;

  useInput((input, key) => {
    // Handle key input when viewing job details
    if (viewMode === "detail") {
      // Go back to list view
      if (key.escape || input === "b") {
        setViewMode("list");
        setSelectedJobId(null);
        return;
      }
      // Cancel the selected job if it is still active
      if (input === "x" && selectedJob) {
        if (
          selectedJob.status === "running" ||
          selectedJob.status === "background"
        ) {
          void cancelCliTerminalJob(selectedJob.id);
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

    // Navigate up and down the job list
    if (key.upArrow) {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : jobs.length - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((prev) => (prev < jobs.length - 1 ? prev + 1 : 0));
      return;
    }

    // Select a job to view its details
    if (key.return && jobs[selectedIndex]) {
      setSelectedJobId(jobs[selectedIndex].id);
      setViewMode("detail");
      return;
    }
  });

  if (jobs.length === 0) {
    return (
      <Box {...defaultBoxStyles("blue")}>
        <Text color="blue" bold>
          {t("Background Jobs", "バックグラウンドジョブ")}
        </Text>
        <Text> </Text>
        <Text color="gray">
          {t("No background jobs", "バックグラウンドジョブはありません")}
        </Text>
        <Text> </Text>
        <Text color="gray">{t("Press Esc to go back", "Esc で戻ります")}</Text>
      </Box>
    );
  }

  if (viewMode === "detail" && selectedJob) {
    const { output: lastOutput } = truncateOutputFromStart(selectedJob.output, {
      maxLines: 10,
      maxChars: 2000,
    });

    return (
      <Box {...defaultBoxStyles("blue")} flexDirection="column">
        <Text color="blue" bold>
          {t("Job Details", "ジョブの詳細")}
        </Text>
        <Text color="gray">
          {t(
            "Press Esc/b to go back, x to cancel job",
            "Esc/b で戻る、x でジョブをキャンセル",
          )}
        </Text>
        <Text> </Text>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">ID:</Text>
          <Text color="cyan">{selectedJob.id}</Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">{t("Status:", "状態:")}</Text>
          <Text color={getStatusColor(selectedJob.status)}>
            {getStatusLabel(selectedJob.status)}
          </Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Text color="gray">{t("Duration:", "経過時間:")}</Text>
          <Text>{formatDuration(selectedJob)}</Text>
        </Box>

        {selectedJob.command && (
          <Box flexDirection="row" gap={1}>
            <Text color="gray">{t("Command:", "コマンド:")}</Text>
            <Text>{selectedJob.command}</Text>
          </Box>
        )}

        {selectedJob.completionStatus && (
          <Box flexDirection="row" gap={1}>
            <Text color="gray">{t("Completion:", "完了状態:")}</Text>
            <Text>{selectedJob.completionStatus}</Text>
          </Box>
        )}

        <Text> </Text>
        <Text color="gray">
          {t("Last 10 lines of output:", "出力の直近10行:")}
        </Text>
        <Box borderStyle="single" borderColor="gray" paddingX={1}>
          <Text>{lastOutput || t("(no output)", "(出力なし)")}</Text>
        </Box>
      </Box>
    );
  }

  // List screen
  return (
    <Box {...defaultBoxStyles("blue")}>
      <Text color="blue" bold>
        {t("Background Jobs", "バックグラウンドジョブ")} ({jobs.length})
      </Text>
      <Text color="gray">
        {t(
          "↑/↓ to navigate, Enter to view details, Esc to exit",
          "↑/↓ で移動、Enter で詳細表示、Esc で終了",
        )}
      </Text>
      <Text> </Text>

      {jobs.map((job, index) => {
        const isSelected = index === selectedIndex;
        const prefix = isSelected ? "❯ " : "  ";
        const command =
          job.command || t("(terminal command)", "(ターミナルコマンド)");

        return (
          <Box key={job.id} flexDirection="row" gap={1}>
            <Text color={isSelected ? "cyan" : undefined}>{prefix}</Text>
            <Text color={getStatusColor(job.status)}>
              {getStatusLabel(job.status).padEnd(10)}
            </Text>
            <Text color="cyan">{job.id}</Text>
            <Text color="gray">({formatDuration(job)})</Text>
            <Text>
              {command.substring(0, 30)}
              {command.length > 30 ? "..." : ""}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
