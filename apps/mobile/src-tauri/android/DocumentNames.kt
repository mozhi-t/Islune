package io.github.mozhit.islune.mobile

internal object DocumentNames {
    private val types = mapOf(
        "md" to "text/markdown",
        "markdown" to "text/markdown",
        "txt" to "text/plain",
        "json" to "application/json",
        "csv" to "text/csv",
        "svg" to "image/svg+xml",
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "webp" to "image/webp",
        "gif" to "image/gif"
    )
    private val duplicate = Regex("""(.+)\.([A-Za-z]+) \(([0-9]+)\)""")

    fun exportType(name: String, verifiedApk: Boolean = false): String {
        if (verifiedApk && name.endsWith(".apk")) return "application/vnd.android.package-archive"
        return types[name.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
    }

    // Some providers append "(1)" after the extension for binary downloads.
    // Only normalize the staged display name. Never rename the user's document.
    fun forImport(name: String): String {
        val match = duplicate.matchEntire(name) ?: return name
        val (base, extension, index) = match.destructured
        if (extension.lowercase() !in types) return name
        return "$base ($index).$extension"
    }
}
