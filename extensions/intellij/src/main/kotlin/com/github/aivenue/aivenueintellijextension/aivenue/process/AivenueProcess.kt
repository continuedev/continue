package com.github.aivenue.aivenueintellijextension.aivenue.process

import java.io.InputStream
import java.io.OutputStream

interface AivenueProcess {

    val input: InputStream
    val output: OutputStream

    fun close()

}
