package com.github.continuedev.continueintellijextension.unit

import com.github.continuedev.continueintellijextension.browser.WebviewOutbox
import junit.framework.TestCase

class WebviewOutboxTest : TestCase() {
    private val delivered = mutableListOf<String>()
    private val warnings = mutableListOf<String>()
    private var time = 0L
    private val outbox = WebviewOutbox(
        deliver = { delivered.add("${it.messageType} ${it.data}") },
        warn = { warnings.add(it) },
        schedule = { _, _ -> },
        now = { time },
    )

    private fun send(type: String, data: String = "") =
        outbox.send(WebviewOutbox.Message(type, data, "id"))

    fun `test a message waits until the page listens, and keeps its order`() {
        send("addToChat", "a")
        send("highlightedCode", "b")
        assertEquals(emptyList<String>(), delivered)

        outbox.ready()
        send("setupApiKey", "c")

        assertEquals(listOf("addToChat a", "highlightedCode b", "setupApiKey c"), delivered)
    }

    fun `test a later message of its kind replaces the earlier one`() {
        send("jetbrains/setColors", "old")
        send("addToChat", "kept")
        send("jetbrains/setColors", "new")

        outbox.ready()

        assertEquals(listOf("addToChat kept", "jetbrains/setColors new"), delivered)
    }

    fun `test a page that loads again is waited for`() {
        outbox.ready()
        outbox.loading()

        send("navigateTo", "history")
        assertEquals(emptyList<String>(), delivered)
        outbox.ready()

        assertEquals(listOf("navigateTo history"), delivered)
    }

    fun `test a message is given up after a minute, with a log line naming it`() {
        send("addToChat")
        time = WebviewOutbox.NOT_READY_MS
        outbox.expire()
        outbox.ready()

        assertEquals(emptyList<String>(), delivered)
        assertTrue(warnings.single().startsWith("\"addToChat\" was not delivered"))
    }

    fun `test only the newest fifty wait, and what is let go is logged`() {
        for (i in 0..WebviewOutbox.MAX_HELD) send("addToChat", "$i")

        outbox.ready()

        assertEquals(WebviewOutbox.MAX_HELD, delivered.size)
        assertEquals("addToChat 1", delivered.first())
        assertEquals(1, warnings.size)
    }
}
