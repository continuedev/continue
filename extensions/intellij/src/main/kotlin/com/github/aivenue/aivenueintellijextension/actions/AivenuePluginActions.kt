package com.github.aivenue.aivenueintellijextension.actions

import com.github.aivenue.aivenueintellijextension.HighlightedCodePayload
import com.github.aivenue.aivenueintellijextension.RangeInFileWithContents
import com.github.aivenue.aivenueintellijextension.browser.AivenueBrowserService
import com.github.aivenue.aivenueintellijextension.browser.AivenueBrowserService.Companion.getBrowser
import com.github.aivenue.aivenueintellijextension.editor.DiffStreamService
import com.github.aivenue.aivenueintellijextension.editor.EditorUtils
import com.github.aivenue.aivenueintellijextension.services.AivenuePluginService
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.PlatformDataKeys
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.wm.ToolWindowManager
import java.io.File

class RestartAivenueProcess : AnAction() {
    override fun actionPerformed(e: AnActionEvent) {
        e.project?.service<AivenuePluginService>()?.coreMessenger?.restart()
    }
}

class AcceptDiffAction : AnAction() {
    override fun actionPerformed(e: AnActionEvent) {
        acceptHorizontalDiff(e)
        acceptVerticalDiff(e)
    }

    private fun acceptHorizontalDiff(e: AnActionEvent) {
        val aivenuePluginService = e.project?.service<AivenuePluginService>() ?: return
        aivenuePluginService.diffManager?.acceptDiff(null)
    }

    private fun acceptVerticalDiff(e: AnActionEvent) {
        val project = e.project ?: return
        val editor =
            e.getData(PlatformDataKeys.EDITOR) ?: FileEditorManager.getInstance(project).selectedTextEditor ?: return
        val diffStreamService = project.service<DiffStreamService>()
        diffStreamService.accept(editor)
    }
}

class RejectDiffAction : AnAction() {
    override fun actionPerformed(e: AnActionEvent) {
        rejectHorizontalDiff(e)
        rejectVerticalDiff(e)
    }

    private fun rejectHorizontalDiff(e: AnActionEvent) {
        e.project?.service<AivenuePluginService>()?.diffManager?.rejectDiff(null)
    }

    private fun rejectVerticalDiff(e: AnActionEvent) {
        val project = e.project ?: return
        val editor =
            e.getData(PlatformDataKeys.EDITOR) ?: FileEditorManager.getInstance(project).selectedTextEditor ?: return
        val diffStreamService = project.service<DiffStreamService>()
        diffStreamService.reject(editor)
    }
}

class FocusAivenueInputWithoutClearAction : AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project) {
        FocusActionUtil.sendHighlightedCodeWithMessageToWebview(project, "focusAivenueInputWithoutClear")
    }
}

class FocusAivenueInputAction : AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project) {
        FocusActionUtil.sendHighlightedCodeWithMessageToWebview(project, "focusAivenueInputWithNewSession")
    }
}

class NewAivenueSessionAction : AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project) {
        project.getBrowser()?.sendToWebview("focusAivenueInputWithNewSession")
    }
}

class ViewHistoryAction : AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project) {
        project.getBrowser()?.sendToWebview("navigateTo", mapOf("path" to "/history", "toggle" to true))
    }
}

class OpenConfigAction : AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project)  {
        project.getBrowser()?.sendToWebview("navigateTo", mapOf("path" to "/config", "toggle" to true))
    }
}

class ReloadBrowserAction: AivenueToolbarAction() {
    override fun toolbarActionPerformed(project: Project) {
        val toolWindow = ToolWindowManager.getInstance(project).getToolWindow("Aivenue")
            ?: return
        val browserService = project.service<AivenueBrowserService>()

        // Perform the reload and UI update on the Event Dispatch Thread
        ApplicationManager.getApplication().invokeLater {
            // Reload the browser service to get a new browser instance
            browserService.reload()

            val newBrowser = project.getBrowser() ?: return@invokeLater
            val newBrowserComponent = newBrowser.getComponent()

            val contentManager = toolWindow.contentManager
            contentManager.removeAllContents(true)

            val newContent = contentManager.factory.createContent(
                newBrowserComponent,
                null,
                false
            )
            contentManager.addContent(newContent)
            contentManager.setSelectedContent(newContent, true) // Request focus

            toolWindow.activate({
                // After activation, ensure the browser's input field gets focus
                newBrowser.focusOnInput()
            }, true)
        }
    }
}

class OpenLogsAction : AnAction() {
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        val logFile = File(System.getProperty("user.home") + "/.aivenue/logs/core.log")
        if (logFile.exists()) {
            val virtualFile = com.intellij.openapi.vfs.LocalFileSystem.getInstance().findFileByIoFile(logFile)
            if (virtualFile != null) {
                FileEditorManager.getInstance(project).openFile(virtualFile, true)
            }
        }
    }
}

object FocusActionUtil {
    fun sendHighlightedCodeWithMessageToWebview(project: Project?, messageType: String) {
        val browser = project?.getBrowser()
            ?: return
        browser.sendToWebview(messageType)
        browser.focusOnInput()
        val rif = EditorUtils.getEditor(project)?.getHighlightedRIF()
            ?: return
        val code = HighlightedCodePayload(RangeInFileWithContents(rif.filepath, rif.range, rif.contents))
        browser.sendToWebview("highlightedCode", code)
    }
}

