@echo off
REM test-all.bat - the two verification suites that run without a device.
setlocal

if "%JAVA_HOME%"=="" set "JAVA_HOME=D:\pairly-jdk17"

echo === sampler rules (plain JVM) ===
if not exist "%~dp0build\sampler-test" mkdir "%~dp0build\sampler-test"
"%JAVA_HOME%\bin\javac.exe" -encoding UTF-8 -d "%~dp0build\sampler-test" ^
  "%~dp0app\src\main\java\top\pairly\app\Sampler.java" ^
  "%~dp0app\src\main\java\top\pairly\app\Point.java" ^
  "%~dp0test\SamplerTest.java"
if errorlevel 1 exit /b 1
"%JAVA_HOME%\bin\java.exe" -Dfile.encoding=UTF-8 -cp "%~dp0build\sampler-test" top.pairly.app.SamplerTest
if errorlevel 1 exit /b 1

echo.
echo === upload contract (live server) ===
node "%~dp0test\spool-test.mjs"
if errorlevel 1 exit /b 1

endlocal
