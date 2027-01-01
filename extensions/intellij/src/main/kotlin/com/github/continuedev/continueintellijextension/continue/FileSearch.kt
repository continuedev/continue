package com.github.continuedev.continueintellijextension.`continue`

import java.io.File

/**
 * `rg --files` does not honour `--max-count`. The file list is capped here,
 * and each workspace root is searched, not only the project base path.
 */
internal object FileSearch {
    /** Same names VS Code passes, and only when the file exists in that folder. */
    val IGNORE_FILE_NAMES = listOf(
        ".continuousignore",
        ".continueignore",
        ".gitignore",
    )

    /**
     * `--ignore-file <name>` pairs for the names that exist. `exists` answers
     * for one file name relative to the searched folder. A missing ignore
     * file makes ripgrep exit 2, which is now a failed search.
     */
    fun ignoreFileArgs(exists: (String) -> Boolean): List<String> =
        IGNORE_FILE_NAMES.flatMap { name ->
            if (exists(name)) listOf("--ignore-file", name) else emptyList()
        }

    fun ignoreFileArgs(folder: String): List<String> =
        ignoreFileArgs { name -> File(folder, name).isFile }

    fun fileArgs(
        ripgrep: String,
        pattern: String,
        defaultIgnorePattern: String,
        ignoreArgs: List<String>,
    ): List<String> {
        return listOf(
            ripgrep,
            "--files",
            "--iglob",
            pattern,
        ) + ignoreArgs + listOf(
            "--glob",
            "!{$defaultIgnorePattern}",
        )
    }

    fun searchArgs(
        ripgrep: String,
        query: String,
        defaultIgnorePattern: String,
        maxResults: Int?,
        ignoreArgs: List<String>,
    ): List<String> {
        val args = mutableListOf(
            ripgrep,
            "-i",
        )
        args.addAll(ignoreArgs)
        args.addAll(
            listOf(
                "-C",
                "2",
                "--heading",
                "--glob",
                "!{$defaultIgnorePattern}",
            ),
        )
        if (maxResults != null) {
            args.add("-m")
            args.add(maxResults.toString())
        }
        args.add("-e")
        args.add(query)
        args.add(".")
        return args
    }

    fun lines(stdout: String): List<String> =
        stdout.split("\n").map { it.trimEnd('\r') }.filter { it.isNotBlank() }

    fun cap(lines: List<String>, maxResults: Int?): List<String> {
        if (maxResults == null) return lines
        if (maxResults <= 0) return emptyList()
        return lines.take(maxResults)
    }

    fun directories(workspaceUris: List<String>, basePath: String?): List<String> {
        val fromUris = workspaceUris.mapNotNull { uri ->
            try {
                UriUtils.uriToFile(uri).path
            } catch (_: Exception) {
                null
            }
        }
        if (fromUris.isNotEmpty()) return fromUris
        return listOfNotNull(basePath)
    }

    /**
     * Workspace folders a search can run in: those that exist. A missing
     * folder made spawn fail and ended a search that had other folders.
     * Throws when folders were given and none exists.
     */
    fun searchableDirs(dirs: List<String>, exists: (String) -> Boolean): List<String> {
        val present = dirs.filter(exists)
        if (dirs.isNotEmpty() && present.isEmpty()) {
            throw IllegalStateException(
                "None of the workspace folders exists, so nothing was searched",
            )
        }
        return present
    }

    fun searchableDirs(dirs: List<String>): List<String> =
        searchableDirs(dirs) { File(it).isDirectory }

    fun displayPath(root: String, line: String): String {
        val file = File(line)
        return if (file.isAbsolute) line else File(root, line).path
    }

    /**
     * ripgrep exit 0 is hits, 1 is no matches. Exit 2 with stdout still
     * kept what it found. Anything else is a failed search.
     */
    fun ripgrepFailed(exitCode: Int, stdout: String): Boolean {
        if (exitCode == 0 || exitCode == 1) return false
        if (exitCode == 2 && stdout.isNotBlank()) return false
        return true
    }

    fun ripgrepFailureMessage(exitCode: Int, stderr: String): String {
        val reason = stderr.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }
            ?.take(300)
            .orEmpty()
        return if (reason.isEmpty()) {
            "Process exited with code $exitCode"
        } else {
            "Process exited with code $exitCode: $reason"
        }
    }

    fun folderSearchFailure(folder: String, message: String?): String {
        val reason = message?.trim().orEmpty().ifEmpty { "search failed" }
        return "Search failed in $folder: $reason"
    }

    /**
     * Hits from folders that ran, plus a note for each folder that failed.
     * Throws when no folder search succeeded, or when the folders that did
     * run found nothing and at least one folder failed: an empty result
     * would look like no matches.
     *
     * Grep results are text, so a failure note can sit after the hits. Glob
     * results are a file list: a failure note is not a filename, so
     * [finishMultiFolderGlob] keeps the hits and leaves the notes out.
     */
    fun finishMultiFolderSearch(
        hits: List<String>,
        failures: List<String>,
        anyFolderSucceeded: Boolean,
    ): List<String> {
        val kept = finishMultiFolderGlob(hits, failures, anyFolderSucceeded)
        return if (failures.isEmpty()) kept else kept + failures
    }

    /**
     * File hits from folders that ran. Failure notes stay out of the list.
     * Throws on the same empty-or-failed cases as [finishMultiFolderSearch].
     */
    fun finishMultiFolderGlob(
        hits: List<String>,
        failures: List<String>,
        anyFolderSucceeded: Boolean,
    ): List<String> {
        if (!anyFolderSucceeded || (hits.isEmpty() && failures.isNotEmpty())) {
            throw IllegalStateException(
                failures.joinToString("\n").ifEmpty { "Search failed" },
            )
        }
        return hits
    }
}
