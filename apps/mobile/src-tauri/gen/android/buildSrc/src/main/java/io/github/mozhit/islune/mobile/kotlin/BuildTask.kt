import java.io.File
import javax.inject.Inject
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.logging.LogLevel
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations

abstract class BuildTask : DefaultTask() {
    @get:Inject
    abstract val execOperations: ExecOperations

    @Input
    var rootDirRel: String? = null

    @Input
    var projectDir: String? = null

    @Input
    var target: String? = null

    @Input
    var release: Boolean? = null

    @get:Input
    abstract val ndkHome: Property<String>

    @get:Input
    abstract val androidMinSdk: Property<Int>

    @get:Input
    abstract val standalone: Property<Boolean>

    @get:Input
    abstract val androidPackage: Property<String>

    @get:Internal
    abstract val standaloneJniDir: DirectoryProperty

    @TaskAction
    fun assemble() {
        val rootDirRel = rootDirRel ?: throw GradleException("rootDirRel cannot be null")
        val target = target ?: throw GradleException("target cannot be null")
        val release = release ?: throw GradleException("release cannot be null")
        val tauriDir = File(projectDir, rootDirRel).canonicalFile
        val windows = Os.isFamily(Os.FAMILY_WINDOWS)
        val rustTriple = if (target == "armv7") "armv7-linux-androideabi" else "$target-linux-android"
        val clangTarget = if (target == "armv7") "armv7a-linux-androideabi" else rustTriple
        val ndk = ndkHome.get()
        val isStandalone = standalone.get()
        val workspace = tauriDir.resolve("../../..").canonicalFile
        val cargoTargetDir = workspace.resolve("target")
        val ndkToolchains = File(ndk, "toolchains/llvm/prebuilt")
        val clangBin = ndkToolchains.listFiles()?.singleOrNull { it.resolve("bin").isDirectory }?.resolve("bin")
            ?: throw GradleException("Cannot locate the Clang tools in $ndkToolchains")
        val clang = clangBin.invariantSeparatorsPath
        val executableExtension = if (windows) ".exe" else ""
        val androidApi = androidMinSdk.get()
        val packageName = androidPackage.get()
        val androidDir = File(projectDir).parentFile
        val kotlinOut = File(projectDir, "src/main/java/${packageName.replace('.', '/')}/generated")

        execOperations.exec {
            workingDir(tauriDir)
            val rustTarget = rustTriple.replace('-', '_')
            // OpenSSL's POSIX shell requires forward slashes in Windows tool paths.
            environment("NDK_HOME", ndk)
            environment("ANDROID_NDK_HOME", ndk)
            environment("CC_$rustTarget", "$clang/clang$executableExtension")
            environment("AR_$rustTarget", "$clang/llvm-ar$executableExtension")
            environment("RANLIB_$rustTarget", "$clang/llvm-ranlib$executableExtension")
            environment("CFLAGS_$rustTarget", "--target=$clangTarget$androidApi")

            if (isStandalone) {
                val cargoTarget = "CARGO_TARGET_${rustTarget.uppercase()}"
                val linkerExtension = if (windows) ".cmd" else ""
                environment("${cargoTarget}_LINKER", "$clang/$clangTarget$androidApi-clang$linkerExtension")
                environment("${cargoTarget}_RUSTFLAGS", "-Clink-arg=-landroid -Clink-arg=-llog -Clink-arg=-lOpenSLES")
                environment("TAURI_ANDROID_PROJECT_PATH", androidDir.absolutePath)
                environment("WRY_ANDROID_PACKAGE", packageName)
                environment("WRY_ANDROID_LIBRARY", LIBRARY_NAME)
                kotlinOut.mkdirs()
                environment("WRY_ANDROID_KOTLIN_FILES_OUT_DIR", kotlinOut.absolutePath)
                if (windows) {
                    // NDK and POSIX tools need a temporary directory writable from the Gradle build.
                    for (name in listOf("TEMP", "TMP", "TMPDIR")) {
                        environment(name, temporaryDir.absolutePath)
                    }
                    val path = environment.entries.first { it.key.equals("PATH", ignoreCase = true) }
                    val inheritedPath = path.value.toString()
                    val gitTools = inheritedPath.split(File.pathSeparator).asSequence()
                        .map { File(it) }
                        .filter { it.resolve("git.exe").isFile }
                        .mapNotNull { it.parentFile?.resolve("usr/bin") }
                        .firstOrNull { it.resolve("sh.exe").isFile }
                    val toolDirs = listOfNotNull(
                        File(ndk, "prebuilt/windows-x86_64/bin"),
                        workspace.resolve(".tools/msys-perl/usr/bin"),
                        File("C:/msys64/usr/bin"),
                        gitTools
                    ).filter { it.isDirectory }
                    environment(path.key, (toolDirs.map { it.absolutePath } + inheritedPath).joinToString(File.pathSeparator))
                }
                commandLine("cargo", "build", "--locked", "--lib", "--features", "custom-protocol",
                    "--target", rustTriple, "--target-dir", cargoTargetDir.absolutePath)
            } else {
                commandLine(if (windows) listOf("cmd.exe", "/d", "/c", "pnpm") else listOf("pnpm"))
                args("tauri", "android", "android-studio-script")
                if (logger.isEnabled(LogLevel.DEBUG)) {
                    args("-vv")
                } else if (logger.isEnabled(LogLevel.INFO)) {
                    args("-v")
                }
                args("--target", target)
            }

            if (release) {
                args("--release")
            }
        }.assertNormalExitValue()

        if (isStandalone) {
            val abi = when (target) {
                "aarch64" -> "arm64-v8a"
                "armv7" -> "armeabi-v7a"
                "i686" -> "x86"
                else -> target
            }
            val library = "lib$LIBRARY_NAME.so"
            val profile = if (release) "release" else "debug"
            cargoTargetDir.resolve("$rustTriple/$profile/$library")
                .copyTo(standaloneJniDir.file("$abi/$library").get().asFile, overwrite = true)
        }
    }

    companion object {
        private const val LIBRARY_NAME = "islune_mobile_lib"
    }
}
