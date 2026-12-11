package com.github.aivenue.aivenueintellijextension.utils

import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.openapi.extensions.PluginId
import com.github.aivenue.aivenueintellijextension.constants.AivenueConstants
import java.nio.file.Path
import java.nio.file.Paths

/**
 * Gets the path to the Aivenue plugin directory
 *
 * @return Path to the plugin directory
 * @throws Exception if the plugin is not found
 */
fun getAivenuePluginPath(): Path {
    val pluginDescriptor =
        PluginManagerCore.getPlugin(PluginId.getId(AivenueConstants.PLUGIN_ID)) ?: throw Exception("Plugin not found")
    return pluginDescriptor.pluginPath
}

/**
 * Gets the path to the Aivenue core directory with target platform
 *
 * @return Path to the Aivenue core directory with target platform
 * @throws Exception if the plugin is not found
 */
fun getAivenueCorePath(): String {
    val pluginPath = getAivenuePluginPath()
    val corePath = Paths.get(pluginPath.toString(), "core").toString()
    val target = getOsAndArchTarget()
    return Paths.get(corePath, target).toString()
}

/**
 * Gets the path to the Aivenue binary executable
 *
 * @return Path to the Aivenue binary executable
 * @throws Exception if the plugin is not found
 */
fun getAivenueBinaryPath(): String {
    val targetPath = getAivenueCorePath()
    val os = getOS()
    val exeSuffix = if (os == OS.WINDOWS) ".exe" else ""
    return Paths.get(targetPath, "aivenue-binary$exeSuffix").toString()
}

/**
 * Gets the path to the Ripgrep executable
 *
 * @return Path to the Ripgrep executable
 * @throws Exception if the plugin is not found
 */
fun getRipgrepPath(): String {
    val targetPath = getAivenueCorePath()
    val os = getOS()
    val exeSuffix = if (os == OS.WINDOWS) ".exe" else ""
    return Paths.get(targetPath, "rg$exeSuffix").toString()
}