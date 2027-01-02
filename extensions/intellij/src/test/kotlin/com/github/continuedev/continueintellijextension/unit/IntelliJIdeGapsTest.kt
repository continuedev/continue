package com.github.continuedev.continueintellijextension.unit

import com.github.continuedev.continueintellijextension.`continue`.CommandArgs
import com.github.continuedev.continueintellijextension.`continue`.FileSearch
import com.github.continuedev.continueintellijextension.constants.MessageTypes
import junit.framework.TestCase
import java.io.File
import java.nio.file.Files

class IntelliJIdeGapsTest : TestCase() {
    fun `test core file and navigation requests are routed to the IDE`() {
        val routed = MessageTypes.IDE_MESSAGE_TYPES.toSet()
        for (name in listOf(
            "removeFile",
            "waitForProblems",
            "gotoDefinition",
            "gotoTypeDefinition",
            "getReferences",
            "getDocumentSymbols",
            "getWorkspaceSymbols",
        )) {
            assertTrue("$name must be answered or core waits forever", routed.contains(name))
        }
    }

    fun `test quoted paths stay one argument`() {
        assertEquals(
            listOf("tool", "/tmp/my file", "tail"),
            CommandArgs.split("tool \"/tmp/my file\" tail"),
        )
        assertEquals(listOf("echo", "hello world"), CommandArgs.split("echo 'hello world'"))
        assertEquals(listOf("echo", "hello world"), CommandArgs.split("echo hello\\ world"))
    }

    fun `test empty command has no arguments`() {
        assertTrue(CommandArgs.split("   ").isEmpty())
    }

    fun `test file search args do not use max-count`() {
        val args = FileSearch.fileArgs("rg", "*.kt", "*.env", emptyList())
        assertFalse(args.contains("--max-count"))
        assertTrue(args.contains("--files"))
        assertTrue(args.contains("*.kt"))
        assertFalse(args.contains("--ignore-file"))
    }

    fun `test ignore file args name only the files that exist, in order`() {
        val have = setOf(".gitignore", ".continueignore")
        assertEquals(
            listOf("--ignore-file", ".continueignore", "--ignore-file", ".gitignore"),
            FileSearch.ignoreFileArgs { have.contains(it) },
        )
        assertEquals(emptyList<String>(), FileSearch.ignoreFileArgs { false })
        assertEquals(6, FileSearch.ignoreFileArgs { true }.size)
        assertEquals(
            listOf(".continuousignore", ".continueignore", ".gitignore"),
            FileSearch.IGNORE_FILE_NAMES,
        )
    }

    fun `test ignore file args skip a missing file in the folder`() {
        val folder = Files.createTempDirectory("continue-ignore-").toFile()
        try {
            File(folder, ".gitignore").writeText("*.log\n")
            assertEquals(
                listOf("--ignore-file", ".gitignore"),
                FileSearch.ignoreFileArgs(folder.path),
            )
            val globArgs = FileSearch.fileArgs(
                "rg",
                "*.kt",
                "*.env",
                FileSearch.ignoreFileArgs(folder.path),
            )
            assertTrue(globArgs.contains("--ignore-file"))
            assertTrue(globArgs.contains(".gitignore"))
            assertFalse(globArgs.contains(".continueignore"))
            assertFalse(globArgs.contains(".continuousignore"))
            val grepArgs = FileSearch.searchArgs(
                "rg",
                "hit",
                "*.env",
                10,
                FileSearch.ignoreFileArgs(folder.path),
            )
            assertTrue(grepArgs.contains(".gitignore"))
            assertFalse(grepArgs.contains(".continueignore"))
            assertFalse(grepArgs.contains(".continuousignore"))
            assertTrue(grepArgs.contains("-m"))
            assertTrue(grepArgs.contains("10"))
        } finally {
            folder.deleteRecursively()
        }
    }

    fun `test file search results are capped`() {
        val lines = FileSearch.lines("a.kt\nb.kt\n\nc.kt\n")
        assertEquals(listOf("a.kt", "b.kt", "c.kt"), lines)
        assertEquals(listOf("a.kt", "b.kt"), FileSearch.cap(lines, 2))
        assertEquals(emptyList<String>(), FileSearch.cap(lines, 0))
        assertEquals(lines, FileSearch.cap(lines, null))
    }

    fun `test workspace roots are searched and the base path is the fallback`() {
        assertEquals(
            listOf("/work/a", "/work/b"),
            FileSearch.directories(listOf("file:///work/a", "file:///work/b"), "/ignored"),
        )
        assertEquals(listOf("/proj"), FileSearch.directories(emptyList(), "/proj"))
    }

    fun `test missing workspace folders are skipped`() {
        val have = setOf("/work/a")
        assertEquals(
            listOf("/work/a"),
            FileSearch.searchableDirs(listOf("/work/a", "/work/gone"), have::contains),
        )
        try {
            FileSearch.searchableDirs(listOf("/work/gone"), have::contains)
            fail("a search with no remaining folder should throw")
        } catch (error: IllegalStateException) {
            assertEquals(
                "None of the workspace folders exists, so nothing was searched",
                error.message,
            )
        }
    }

    fun `test relative file results are joined to the root`() {
        assertEquals("/work/src/A.kt", FileSearch.displayPath("/work", "src/A.kt"))
        assertEquals("/other/A.kt", FileSearch.displayPath("/work", "/other/A.kt"))
    }

    fun `test ripgrep exit 0 and 1 are not failures`() {
        assertFalse(FileSearch.ripgrepFailed(0, "./a.kt\n1: hit"))
        assertFalse(FileSearch.ripgrepFailed(1, ""))
        assertFalse(FileSearch.ripgrepFailed(2, "./a.kt\n1: hit"))
        assertTrue(FileSearch.ripgrepFailed(2, ""))
        assertTrue(FileSearch.ripgrepFailed(127, ""))
    }

    fun `test ripgrep failure message keeps the first stderr line`() {
        assertEquals(
            "Process exited with code 2: regex parse error",
            FileSearch.ripgrepFailureMessage(2, "regex parse error\nmore"),
        )
        assertEquals(
            "Process exited with code 127",
            FileSearch.ripgrepFailureMessage(127, "  \n"),
        )
    }

    fun `test a mixed folder search keeps hits and names the failed folder`() {
        val note = FileSearch.folderSearchFailure("/work/b", "Process exited with code 2")
        assertEquals(
            "Search failed in /work/b: Process exited with code 2",
            note,
        )
        assertEquals(
            listOf("/work/a/Hit.kt", note),
            FileSearch.finishMultiFolderSearch(
                listOf("/work/a/Hit.kt"),
                listOf(note),
                true,
            ),
        )
        assertEquals(
            listOf("/work/a/Hit.kt"),
            FileSearch.finishMultiFolderGlob(
                listOf("/work/a/Hit.kt"),
                listOf(note),
                true,
            ),
        )
    }

    fun `test a folder search fails clearly when nothing succeeded`() {
        val note = FileSearch.folderSearchFailure("/work/b", "Process exited with code 127")
        try {
            FileSearch.finishMultiFolderSearch(emptyList(), listOf(note), false)
            fail("a search where no folder succeeded should throw")
        } catch (error: IllegalStateException) {
            assertEquals(note, error.message)
        }
        try {
            FileSearch.finishMultiFolderSearch(emptyList(), listOf(note), true)
            fail("a mixed search with no hits should throw rather than look empty")
        } catch (error: IllegalStateException) {
            assertEquals(note, error.message)
        }
        assertEquals(
            emptyList<String>(),
            FileSearch.finishMultiFolderSearch(emptyList(), emptyList(), true),
        )
    }
}
