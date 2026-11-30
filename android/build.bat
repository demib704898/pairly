@echo off
REM build.bat - reproduce the Android build on this host.
REM
REM Two host-specific workarounds are baked in, both explained in README.md:
REM  * JDK 17 is required: JDK 21's jlink rejects the ModuleTarget attribute in
REM    platforms/android-35/core-for-system-modules.jar
REM    ("ModuleTarget is malformed: platformString missing delimiter").
REM  * The project path contains CJK characters, so AGP's path check is
REM    overridden in gradle.properties.
setlocal

if "%ANDROID_HOME%"=="" set "ANDROID_HOME=D:\dsh-mobile-sdk"
if "%JAVA_HOME%"=="" set "JAVA_HOME=%~dp0.tools\jdk17\zulu17.54.21-ca-jdk17.0.13-win_x64"
set "GRADLE=%USERPROFILE%\.gradle\wrapper\dists\gradle-8.3-all\85zykzblbyo7tjl1dp56gns1\gradle-8.3\bin\gradle.bat"

if not exist "%JAVA_HOME%\bin\java.exe" (
  echo ERROR: no JDK at %JAVA_HOME%
  echo        download a JDK 17 and set JAVA_HOME, or place one in .tools\jdk17
  exit /b 1
)
if not exist "%ANDROID_HOME%\platforms\android-35\android.jar" (
  echo ERROR: no Android SDK at %ANDROID_HOME%
  exit /b 1
)

echo ANDROID_HOME=%ANDROID_HOME%
echo JAVA_HOME=%JAVA_HOME%
echo.

REM JAVA_HOME must be on the same command line as the gradle call: a setlocal
REM assignment alone does not reach the already-running Gradle daemon.
cmd /c "set "JAVA_HOME=%JAVA_HOME%" && call "%GRADLE%" -p "%~dp0." :app:assembleDebug --console=plain %*"
if errorlevel 1 exit /b 1

echo.
echo APK: %~dp0app\build\outputs\apk\debug\app-debug.apk
endlocal
