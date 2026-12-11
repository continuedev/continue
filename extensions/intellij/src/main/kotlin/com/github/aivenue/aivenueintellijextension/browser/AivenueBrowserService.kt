package com.github.aivenue.aivenueintellijextension.browser

import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.ui.jcef.JBCefApp

@Service(Service.Level.PROJECT)
class AivenueBrowserService(val project: Project): Disposable {

    private var browser: AivenueBrowser? = null

    init {
        load()
    }

    override fun dispose() {
        browser?.let { Disposer.dispose(it) }
        browser = null
    }

    private fun load(): AivenueBrowser? {
        if (browser != null) {
            return browser
        }
        if (!JBCefApp.isSupported()) {
            return null
        }
        val newBrowser = AivenueBrowser(project)
        Disposer.register(this, newBrowser)

        this.browser = newBrowser
        return this.browser
    }

    /**
     * Reloads the browser by disposing the current one and creating a new one.
     * This method is intended for use when browser is frozen (unresponsive).
     */
    fun reload() {
        // Store the old browser instance to be disposed later
        val oldBrowser = browser
        browser = null

        // Dispose the old browser after the new one is loaded and UI is updated.
        // This avoids race conditions. We can do this on a background thread.
        oldBrowser?.let {
            ApplicationManager.getApplication().invokeLater {
                Disposer.dispose(it)
            }
        }

        load()
    }

    companion object {

        fun Project.getBrowser(): AivenueBrowser? {
            if (isDisposed)
                return null
            return service<AivenueBrowserService>().browser
        }

    }
}
