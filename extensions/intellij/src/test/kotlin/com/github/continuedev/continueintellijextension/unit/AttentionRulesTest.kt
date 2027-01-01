package com.github.continuedev.continueintellijextension.unit

import com.github.continuedev.continueintellijextension.attention.AttentionEvent
import com.github.continuedev.continueintellijextension.attention.AttentionRules
import junit.framework.TestCase

class AttentionRulesTest : TestCase() {
    private fun approval(state: String, id: String = "a") =
        AttentionEvent("approval", state, "s", id, "command")

    fun `test notifies only after 30 s away, once per item`() {
        val rules = AttentionRules()
        assertNull(rules.notify(approval("waiting"), 0, true))
        assertTrue(rules.tick(29_999, true).isEmpty())
        assertEquals(listOf(approval("waiting")), rules.tick(30_000, true))
        rules.notify(approval("waiting"), 31_000, true)
        assertTrue(rules.tick(120_000, true).isEmpty())
        rules.notify(approval("waiting", "b"), 120_000, true)
        assertEquals(1, rules.tick(150_000, true).size)
    }

    fun `test says nothing while the person is there, and starts again on return`() {
        val rules = AttentionRules()
        rules.notify(approval("waiting"), 0, false)
        assertTrue(rules.tick(60_000, false).isEmpty())
        assertTrue(rules.tick(60_000, true).isEmpty())
        assertTrue(rules.tick(80_000, false).isEmpty())
        assertTrue(rules.tick(81_000, true).isEmpty())
        assertTrue(rules.tick(110_999, true).isEmpty())
        assertEquals(1, rules.tick(111_000, true).size)
    }

    fun `test drops an item answered before 30 s`() {
        val rules = AttentionRules()
        rules.notify(approval("waiting"), 0, true)
        rules.notify(approval("over"), 20_000, true)
        assertTrue(rules.tick(60_000, true).isEmpty())
        assertFalse(rules.hasPending)
    }

    fun `test an ended turn notifies at once when away, without repeats`() {
        val rules = AttentionRules()
        val ended = AttentionEvent("turn-ended", "done", "s")
        assertNull(rules.notify(ended, 0, false))
        assertEquals(ended, rules.notify(ended, 1, true))
        assertNull(rules.notify(ended, 2, true))
    }

    fun `test forgets what was reported when a chat starts reporting afresh`() {
        val rules = AttentionRules()
        rules.notify(approval("waiting"), 0, true)
        rules.notify(AttentionEvent(null, "reset", null), 1_000, true)
        assertFalse(rules.hasPending)
        assertTrue(rules.tick(60_000, true).isEmpty())
        rules.notify(approval("waiting"), 60_000, true)
        assertEquals(1, rules.tick(90_000, true).size)
    }

    fun `test withdraws a raised notification when its item is over or forgotten`() {
        val rules = AttentionRules()
        val withdrawn = mutableListOf<String>()
        for (id in listOf("a", "b")) rules.notify(approval("waiting", id), 0, true)
        rules.tick(30_000, true).forEach { due -> rules.raised(due) { withdrawn.add(due.id!!) } }
        assertTrue(withdrawn.isEmpty())
        rules.notify(approval("over", "a"), 40_000, false)
        assertEquals(listOf("a"), withdrawn)
        rules.notify(AttentionEvent(null, "reset", null), 50_000, false)
        assertEquals(listOf("a", "b"), withdrawn)
    }

    fun `test is away only when neither the tool window's frame nor the project's has focus`() {
        // A floating or windowed tool window has a frame of its own
        assertFalse(AttentionRules.isAway(true, toolWindowFrameActive = true, projectFrameActive = false))
        assertFalse(AttentionRules.isAway(true, toolWindowFrameActive = false, projectFrameActive = true))
        assertTrue(AttentionRules.isAway(true, toolWindowFrameActive = false, projectFrameActive = false))
        assertTrue(AttentionRules.isAway(false, toolWindowFrameActive = true, projectFrameActive = true))
    }

    fun `test an item of a hidden panel notifies at once, once, and can be withdrawn`() {
        val rules = AttentionRules()
        val event = AttentionEvent("plan", "waiting", "s", "p", title = "Fix login", atOnce = true)
        assertEquals(event, rules.notify(event, 0, true))
        var withdrawn = false
        rules.raised(event) { withdrawn = true }
        assertNull(rules.notify(event, 1, true))
        assertTrue(rules.tick(60_000, true).isEmpty())
        assertFalse(rules.hasPending)
        rules.notify(event.copy(state = "over", title = null, atOnce = null), 61_000, true)
        assertTrue(withdrawn)
    }

    fun `test an item whose chat left the screen is named in the notification`() {
        val rules = AttentionRules()
        rules.notify(approval("waiting"), 0, true)
        rules.notify(approval("waiting").copy(title = "Fix login"), 10_000, true)
        val due = rules.tick(30_000, true)
        assertEquals(
            listOf("The chat “Fix login” is waiting for your approval of a terminal command."),
            due.map { AttentionRules.text(it) },
        )
    }

    fun `test the text never carries anything from the event`() {
        assertEquals(
            "Continuous is waiting for your approval of an action.",
            AttentionRules.text(AttentionEvent("approval", "waiting", "rm -rf /", "rm -rf /", "cat /etc/passwd")),
        )
        assertNull(AttentionRules.text(AttentionEvent("rm -rf /", "done", "s")))
    }
}
