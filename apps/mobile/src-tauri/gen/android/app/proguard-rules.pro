# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
-keep class io.github.mozhit.islune.mobile.AndroidHost { *; }
-keep class io.github.mozhit.islune.mobile.PluginPage { *; }
-keep class io.github.mozhit.islune.mobile.PluginPosition { *; }
-keep class io.github.mozhit.islune.mobile.PluginBounds { *; }
-keep class io.github.mozhit.islune.mobile.PluginDockBounds { *; }
-keep class io.github.mozhit.islune.mobile.BackListener { *; }
