import org.jetbrains.kotlin.gradle.tasks.KotlinCompile
import org.jetbrains.kotlin.gradle.tasks.KotlinCompilerExecutionStrategy

buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.3.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

project(":tauri-android") {
    // Kotlin's incremental cache cannot relativize Cargo registry sources on another drive.
    if (projectDir.toPath().root != rootDir.toPath().root) {
        tasks.withType<KotlinCompile>().configureEach {
            incremental = false
            compilerExecutionStrategy.set(KotlinCompilerExecutionStrategy.IN_PROCESS)
        }
    }
}

tasks.register("clean").configure {
    delete("build")
}

