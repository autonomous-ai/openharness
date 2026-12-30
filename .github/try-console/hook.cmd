@echo off
rem A Muse hook for the test: logs the event, the shell variables and its parents. Muse's own data is not read.
set HX_EVENT=%1
>>C:\musetest\hooks.log echo %DATE% %TIME% %1 ComSpec=%ComSpec%
set > C:\musetest\hookenv-%1.txt
powershell -NoProfile -ExecutionPolicy Bypass -File C:\musetest\parents.ps1 %1
exit /b 0
