package com.github.continuedev.continueintellijextension.attention

import com.github.continuedev.continueintellijextension.browser.ContinueBrowserService.Companion.getBrowser
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.openapi.wm.WindowManager
import com.intellij.util.concurrency.AppExecutorUtil
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import javax.swing.SwingUtilities

/**
 * Raises the IDE's balloon for what [AttentionRules] says is due. While
 * something waits it looks once a second whether the person is away.
 */
@Service(Service.Level.PROJECT)
class AttentionNotifier(private val project: Project) : Disposable {
    private val rules = AttentionRules()
    private var ticking: ScheduledFuture<*>? = null

    /** The one way in: something started or stopped waiting, or ended. */
    fun notify(event: AttentionEvent) = onUiThread {
        rules.notify(event, System.currentTimeMillis(), isAway())?.let(::show)
        schedule()
    }

    private fun tick() = onUiThread {
        rules.tick(System.currentTimeMillis(), isAway()).forEach(::show)
        schedule()
    }

    private fun onUiThread(block: () -> Unit) {
        ApplicationManager.getApplication().invokeLater {
            if (!project.isDisposed) block()
        }
    }

    private fun schedule() {
        if (!rules.hasPending) {
            ticking?.cancel(false)
            ticking = null
        } else if (ticking == null) {
            ticking = AppExecutorUtil.getAppScheduledExecutorService()
                .scheduleWithFixedDelay(::tick, 1, 1, TimeUnit.SECONDS)
        }
    }

    private fun toolWindow() = ToolWindowManager.getInstance(project).getToolWindow("Continue")

    // The window the tool window is in, not ToolWindow.isActive: that one stays
    // true while the person is in another application
    private fun isAway(): Boolean {
        val toolWindow = toolWindow() ?: return true
        return AttentionRules.isAway(
            toolWindow.isVisible,
            SwingUtilities.getWindowAncestor(toolWindow.component)?.isActive == true,
            WindowManager.getInstance().getFrame(project)?.isActive == true,
        )
    }

    private fun show(event: AttentionEvent) {
        val text = AttentionRules.text(event) ?: return
        val notification = NotificationGroupManager.getInstance().getNotificationGroup("Continue")
            // A balloon renders HTML, and a chat's title can hold any text
            .createNotification(StringUtil.escapeXmlEntities(text), NotificationType.INFORMATION)
            .addAction(NotificationAction.createSimpleExpiring("Show") {
                toolWindow()?.activate {
                    project.getBrowser()?.sendToWebview(
                        "focusWaitingPrompt",
                        mapOf("sessionId" to event.sessionId, "kind" to event.kind),
                    )
                }
            })
        notification.notify(project)
        rules.raised(event) { notification.expire() }
    }

    override fun dispose() {
        ticking?.cancel(false)
    }
}
