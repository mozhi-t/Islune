import java.io.File
import javax.inject.Inject
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.logging.LogLevel
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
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

    @TaskAction
    fun assemble() {
        val rootDirRel = rootDirRel ?: throw GradleException("rootDirRel cannot be null")
        val target = target ?: throw GradleException("target cannot be null")
        val release = release ?: throw GradleException("release cannot be null")

        execOperations.exec {
            workingDir(File(projectDir, rootDirRel))
            if (Os.isFamily(Os.FAMILY_WINDOWS)) {
                commandLine("cmd.exe", "/d", "/c", "pnpm")

                val ndk = ndkHome.get()
                val clangBin = "$ndk/toolchains/llvm/prebuilt/windows-x86_64/bin"
                val rustTarget = if (target == "armv7") "armv7_linux_androideabi" else "${target}_linux_android"
                val clangTarget = if (target == "armv7") "armv7a-linux-androideabi" else "$target-linux-android"

                // OpenSSL uses a POSIX shell, which treats Windows backslashes as escapes.
                environment("NDK_HOME", ndk)
                environment("ANDROID_NDK_HOME", ndk)
                environment("CC_$rustTarget", "$clangBin/clang.exe")
                environment("AR_$rustTarget", "$clangBin/llvm-ar.exe")
                environment("CFLAGS_$rustTarget", "--target=$clangTarget${androidMinSdk.get()}")
            } else {
                executable("pnpm")
            }

            args("tauri", "android", "android-studio-script")
            if (logger.isEnabled(LogLevel.DEBUG)) {
                args("-vv")
            } else if (logger.isEnabled(LogLevel.INFO)) {
                args("-v")
            }
            if (release) {
                args("--release")
            }
            args("--target", target)
        }.assertNormalExitValue()
    }
}
