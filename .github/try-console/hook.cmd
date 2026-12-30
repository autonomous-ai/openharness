@echo off
rem A test hook: the event and the time, its variable names, at once; a slow turn only when asked.
>>C:\musetest\hooks.log echo %TIME% %1
if not exist C:\musetest\hookenv-%1.txt set > C:\musetest\hookenv-%1.txt
if "%1"=="UserPromptSubmit" if exist C:\musetest\slow.flag ping -n 12 127.0.0.1 >nul
exit /b 0
