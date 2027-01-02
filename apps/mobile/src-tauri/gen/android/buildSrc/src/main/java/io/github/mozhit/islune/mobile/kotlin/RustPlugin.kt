import com.android.build.api.dsl.ApplicationExtension
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import org.apache.tools.ant.taskdefs.condition.Os
import org.gradle.api.DefaultTask
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.tasks.Copy
import org.gradle.api.tasks.Exec
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.get
import org.gradle.kotlin.dsl.getByType

const val TASK_GROUP = "rust"

open class Config {
    lateinit var rootDirRel: String
}

open class RustPlugin : Plugin<Project> {
    private lateinit var config: Config

    override fun apply(project: Project) = with(project) {
        config = extensions.create("rust", Config::class.java)

        val defaultAbiList = listOf("arm64-v8a", "armeabi-v7a", "x86", "x86_64");
        val abiList = (findProperty("abiList") as? String)?.split(',') ?: defaultAbiList

        val defaultArchList = listOf("arm64", "arm", "x86", "x86_64");
        val archList = (findProperty("archList") as? String)?.split(',') ?: defaultArchList

        val targetsList = (findProperty("targetList") as? String)?.split(',') ?: listOf("aarch64", "armv7", "i686", "x86_64")
        // Tauri CLI builds supply their own frontend and compile options to Gradle.
        val standalone = !providers.environmentVariable("TAURI_ANDROID_PROJECT_PATH").isPresent
        val standaloneJni = layout.buildDirectory.dir("islune/jniLibs")

        extensions.configure<ApplicationExtension> {
            if (standalone) {
                // CLI-generated symlinks can still point at a different build of the Rust library.
                sourceSets.getByName("main").jniLibs.directories.clear()
                for (profile in listOf("debug", "release")) {
                    sourceSets.getByName(profile).jniLibs.directories.add(standaloneJni.get().dir(profile).asFile.path)
                }
            }
            @Suppress("UnstableApiUsage")
            flavorDimensions.add("abi")
            productFlavors {
                create("universal") {
                    dimension = "abi"
                    ndk {
                        abiFilters += abiList
                    }
                }
                defaultArchList.forEachIndexed { index, arch ->
                    create(arch) {
                        dimension = "abi"
                        ndk {
                            abiFilters.add(defaultAbiList[index])
                        }
                    }
                }
            }
        }

        afterEvaluate {
            val sdkComponents = extensions.getByType<ApplicationAndroidComponentsExtension>().sdkComponents
            val configuredNdk = sdkComponents.ndkDirectory.map { it.asFile.invariantSeparatorsPath }
            val android = extensions.getByType<ApplicationExtension>()
            val minSdk = android.defaultConfig.minSdk
            val namespace = android.namespace
            val tauriDir = file(config.rootDirRel).canonicalFile
            val frontend = if (standalone) tasks.register("buildMobileFrontend", Exec::class.java) {
                group = TASK_GROUP
                description = "Build the Android frontend to embed in the app"
                workingDir(tauriDir.parentFile)
                commandLine(if (Os.isFamily(Os.FAMILY_WINDOWS)) {
                    listOf("cmd.exe", "/d", "/c", "pnpm", "build")
                } else {
                    listOf("pnpm", "build")
                })
            } else null
            if (standalone) {
                val configAsset = tasks.register("copyTauriConfig", Copy::class.java) {
                    from(tauriDir.resolve("tauri.conf.json"))
                    into(file("src/main/assets"))
                }
                // Lint inspects the original assets directory independently of mergeAssets.
                // Declare the producer for release lint models as well as the merged package.
                tasks.matching {
                    (it.name.startsWith("merge") && it.name.endsWith("Assets")) ||
                        it.name.contains("lint", ignoreCase = true)
                }.configureEach {
                    dependsOn(configAsset)
                }
            }

            for (profile in listOf("debug", "release")) {
                val profileCapitalized = profile.replaceFirstChar { it.uppercase() }
                val buildTask = tasks.maybeCreate(
                    "rustBuildUniversal$profileCapitalized",
                    DefaultTask::class.java
                ).apply {
                    group = TASK_GROUP
                    description = "Build dynamic library in $profile mode for all targets"
                }

                tasks["mergeUniversal${profileCapitalized}JniLibFolders"].dependsOn(buildTask)
                if (standalone) {
                    tasks.named("compileUniversal${profileCapitalized}Kotlin") { dependsOn(buildTask) }
                }

                for (targetPair in targetsList.withIndex()) {
                    val targetName = targetPair.value
                    val targetArch = archList[targetPair.index]
                    val targetArchCapitalized = targetArch.replaceFirstChar { it.uppercase() }
                    val targetBuildTask = project.tasks.register(
                        "rustBuild$targetArchCapitalized$profileCapitalized",
                        BuildTask::class.java
                    ) {
                        group = TASK_GROUP
                        description = "Build dynamic library in $profile mode for $targetArch"
                        rootDirRel = config.rootDirRel
                        projectDir = project.projectDir.path
                        target = targetName
                        release = profile == "release"
                        ndkHome.set(configuredNdk)
                        androidMinSdk.set(minSdk)
                        this.standalone.set(standalone)
                        androidPackage.set(namespace)
                        standaloneJniDir.set(standaloneJni.map { it.dir(profile) })
                        if (frontend != null) dependsOn(frontend)
                    }

                    buildTask.dependsOn(targetBuildTask)
                    tasks["merge$targetArchCapitalized${profileCapitalized}JniLibFolders"].dependsOn(
                        targetBuildTask
                    )
                    if (standalone) {
                        tasks.named("compile$targetArchCapitalized${profileCapitalized}Kotlin") {
                            dependsOn(targetBuildTask)
                        }
                    }
                }
            }
        }
    }
}
