package com.github.continuedev.continueintellijextension.attention

/**
 * One `attention/notify` message (core/util/attention.ts). A `reset` carries
 * only its state.
 */
data class AttentionEvent(
    val kind: String?,
    val state: String?,
    val sessionId: String?,
    val id: String? = null,
    val action: String? = null,
    /** The title of a chat that is not the one on screen, already cut short. */
    val title: String? = null,
    /** Notify now: the panel knows it is hidden. */
    val atOnce: Boolean? = null,
)

/**
 * The rules of `ui.notifyWhenWaiting`, the same as the VS Code extension's
 * (extensions/vscode/src/util/hostNotifications.ts). No clock and no IDE: the
 * caller says what time it is and whether the person is away, which means the
 * tool window is hidden, or neither its frame nor the project's is focused.
 *
 * A waiting item notifies once, after 30 s of being away; coming back starts
 * the 30 s again. An ended turn or loop notifies at once, or never. An item the
 * panel marks `atOnce` does not wait.
 */
class AttentionRules {
    private class Item(var event: AttentionEvent, var awaySince: Long?, var notified: Boolean = false) {
        /** Takes the raised notification down again. */
        var withdraw: (() -> Unit)? = null
    }

    private val items = LinkedHashMap<String, Item>()
    private val lastDone = HashMap<String, Long>()

    val hasPending: Boolean
        @Synchronized get() = items.values.any { !it.notified }

    /** The event to show now, if this one is shown at once. */
    @Synchronized
    fun notify(event: AttentionEvent, now: Long, away: Boolean): AttentionEvent? {
        val key = key(event)
        when (event.state) {
            "reset" -> {
                items.values.forEach { it.withdraw?.invoke() }
                items.clear()
            }
            "over" -> items.remove(key)?.withdraw?.invoke()
            "waiting" -> {
                val held = items[key]
                if (held != null) {
                    // Its chat went on or off the screen: the text says which chat
                    held.event = event
                } else {
                    val atOnce = event.atOnce == true
                    items[key] = Item(event, if (away) now else null, notified = atOnce)
                    if (atOnce) return event
                }
            }
            "done" -> {
                val last = lastDone[key]
                if (away && (last == null || now - last >= REPEAT_WINDOW_MS)) {
                    lastDone[key] = now
                    return event
                }
            }
        }
        return null
    }

    /** A waiting item's notification is up: take it down when the item is gone. */
    @Synchronized
    fun raised(event: AttentionEvent, withdraw: () -> Unit) {
        items[key(event)]?.withdraw = withdraw
    }

    private fun key(event: AttentionEvent) = "${event.sessionId}:${event.kind}:${event.id ?: ""}"

    /** The waiting items that have now waited long enough. */
    @Synchronized
    fun tick(now: Long, away: Boolean): List<AttentionEvent> {
        val due = mutableListOf<AttentionEvent>()
        for (item in items.values) {
            if (item.notified) continue
            if (!away) {
                item.awaySince = null
                continue
            }
            val since = item.awaySince ?: now.also { item.awaySince = it }
            if (now - since >= WAIT_MS) {
                item.notified = true
                due.add(item.event)
            }
        }
        return due
    }

    companion object {
        const val WAIT_MS = 30_000L
        const val REPEAT_WINDOW_MS = 10_000L

        /**
         * A floating or windowed tool window has a frame of its own, and the
         * project's is not the focused one while the person types in it.
         */
        fun isAway(toolWindowVisible: Boolean, toolWindowFrameActive: Boolean, projectFrameActive: Boolean): Boolean =
            !toolWindowVisible || !(toolWindowFrameActive || projectFrameActive)

        /** Fixed strings, and the title of a chat that is not on screen. */
        fun text(event: AttentionEvent): String? {
            val title = event.title?.takeIf { it.isNotEmpty() }
            val who = if (title != null) "The chat “$title”" else "Continuous"
            val loop = if (title != null) "The loop in the chat “$title”" else "The Continuous loop"
            return when (event.kind) {
                "approval" -> "$who is waiting for your approval of " + when (event.action) {
                    "command" -> "a terminal command."
                    "edit" -> "a file edit."
                    else -> "an action."
                }
                "question" -> "$who is waiting for your answer to a question."
                "plan" -> "$who has a plan for you to look at."
                "loop-waiting" -> "$loop is waiting for you."
                "turn-ended" -> "$who has finished its turn."
                "loop-stopped" -> "$loop has stopped."
                else -> null
            }
        }
    }
}
