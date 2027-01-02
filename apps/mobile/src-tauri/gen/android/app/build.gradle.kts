import groovy.json.JsonSlurper
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}
// Resolve Tauri's version file in standalone Gradle builds, just as the CLI does.
fun configuredVersion(config: File) = (JsonSlurper().parse(config) as Map<*, *>)["version"] as String
val tauriConfig = file("../../../tauri.conf.json")
val versionFile = tauriConfig.resolveSibling(configuredVersion(tauriConfig))
val appVersion = configuredVersion(versionFile)
val versionParts = appVersion.substringBefore('-').substringBefore('+').split('.').map(String::toInt)
val appVersionCode = (versionParts[0] * 1_000_000 + versionParts[1] * 1_000 + versionParts[2]).coerceAtLeast(1)

android {
    compileSdk = 37
    ndkVersion = "30.0.16248370"
    namespace = "io.github.mozhit.islune.mobile"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "io.github.mozhit.islune.mobile"
        minSdk = 29
        targetSdk = 37
        // A previous CLI run can leave tauri.properties behind for a different version.
        versionName = appVersion
        versionCode = tauriProperties
            .takeIf { it.getProperty("tauri.android.versionName") == appVersion }
            ?.getProperty("tauri.android.versionCode")?.toInt() ?: appVersionCode
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    sourceSets.getByName("main").java.srcDir("../../../android")
    sourceSets.getByName("main").assets.srcDir("../../../../../../packages/ui/public")
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

val generatedTauriBuild = file("tauri.build.gradle.kts")
if (generatedTauriBuild.isFile) {
    apply(from = generatedTauriBuild)
} else {
    dependencies { implementation(project(":tauri-android")) }
}
