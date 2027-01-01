package com.github.continuedev.continueintellijextension.browser

/**
 * Messages for the panel that its page cannot take yet.
 *
 * What is posted to the page before it has registered its listeners is gone.
 * The page says `gui/ready` once per load; until then the messages wait here,
 * in the order sent. A later message replaces an earlier one it makes
 * pointless, and one that waits too long is given up with a log line.
 * As extensions/vscode/src/webviewOutbox.ts. Answers to what the page asked do
 * not come through here: a page that asked is listening.
 */
class WebviewOutbox(
    private val deliver: (Message) -> Unit,
    private val warn: (String) -> Unit,
    private val schedule: (delayMs: Long, task: () -> Unit) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    data class Message(val messageType: String, val data: Any?, val messageId: String)

    private data class Held(val message: Message, val expiresAt: Long)

    private val held = ArrayList<Held>()
    private var ready = false

    @Synchronized
    fun send(message: Message) {
        if (ready) {
            deliver(message)
            return
        }
        if (message.messageType in LATEST_WINS) {
            held.removeAll { it.message.messageType == message.messageType }
        }
        held.add(Held(message, now() + NOT_READY_MS))
        if (held.size > MAX_HELD) {
            drop(held.removeAt(0), "more than $MAX_HELD messages were waiting")
        }
        schedule(NOT_READY_MS) { expire() }
    }

    /** The page listens: what waited goes to it, oldest first. */
    @Synchronized
    fun ready() {
        expire()
        ready = true
        val waiting = held.toList()
        held.clear()
        waiting.forEach { deliver(it.message) }
    }

    /** The page is loading again: it does not listen until it says so. */
    @Synchronized
    fun loading() {
        ready = false
    }

    @Synchronized
    fun expire() {
        val time = now()
        val expired = held.filter { it.expiresAt <= time }
        held.removeAll(expired)
        expired.forEach { drop(it, "the panel was not ready within ${NOT_READY_MS / 1000} seconds") }
    }

    private fun drop(entry: Held, why: String) {
        warn(
            "\"${entry.message.messageType}\" was not delivered to the panel: $why. " +
                "Open the Continue tool window and run the action once it shows."
        )
    }

    companion object {
        const val NOT_READY_MS = 60_000L
        const val MAX_HELD = 50

        /** Messages where only the newest of a type matters */
        private val LATEST_WINS = setOf(
            "configUpdate",
            "focusContinueInputWithNewSession",
            "focusContinueInputWithoutClear",
            "indexProgress",
            "jetbrains/setColors",
            "navigateTo",
            "sessionUpdate",
            "setupApiKey",
        )
    }
}
