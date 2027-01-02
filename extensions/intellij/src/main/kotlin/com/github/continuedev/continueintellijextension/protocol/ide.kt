package com.github.continuedev.continueintellijextension.protocol

import com.github.continuedev.continueintellijextension.Location
import com.github.continuedev.continueintellijextension.Range
import com.github.continuedev.continueintellijextension.TerminalOptions

data class WriteFileParams(
    val path: String,
    val contents: String
)

data class RemoveFileParams(val path: String)

data class WaitForProblemsParams(
    val filepath: String,
    val timeoutMs: Int
)

data class LocationParams(val location: Location)

data class DocumentSymbolsParams(val textDocumentIdentifier: String)

data class WorkspaceSymbolsParams(val query: String)

data class ShowVirtualFileParams(
    val name: String,
    val content: String
)


data class OpenFileParams(val path: String, val preserveFocus: Boolean? = null)

typealias OpenUrlParam = String

typealias getTagsParams = String

data class GetSearchResultsParams(val query: String, val maxResults: Int?)

data class GetFileResultsParams(val pattern: String, val maxResults: Int?)

data class SaveFileParams(val filepath: String)

data class FileExistsParams(val filepath: String)

data class ReadFileParams(val filepath: String)

data class ShowDiffParams(
    val filepath: String,
    val newContents: String,
    val stepIndex: Int
)

data class ShowLinesParams(
    val filepath: String,
    val startLine: Int,
    val endLine: Int
)

data class ReadRangeInFileParams(
    val filepath: String,
    val range: Range
)


data class GetDiffParams(val includeUnstaged: Boolean)

data class GetBranchParams(val dir: String)

data class GetRepoNameParams(val dir: String)

data class GetGitRootPathParams(val dir: String)

data class ListDirParams(val dir: String)

data class GetFileStatsParams(val files: List<String>)

data class RunCommandParams(val command: String?, val options: TerminalOptions?)
