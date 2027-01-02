package io.github.mozhit.islune.mobile

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Process

// A committed vault change requires a fresh Rust runtime. The launcher runs
// in a dedicated process and is accessible only to this app.
class RelaunchActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val pid = intent.getIntExtra("previousProcess", -1)
        val processes = getSystemService(android.app.ActivityManager::class.java).runningAppProcesses.orEmpty()
        if (pid != Process.myPid() && processes.any {
                it.pid == pid && it.uid == Process.myUid() && it.processName == packageName
            }) {
            Process.killProcess(pid)
        }
        startActivity(Intent.makeRestartActivityTask(android.content.ComponentName(this, MainActivity::class.java)))
        finish()
    }
}
