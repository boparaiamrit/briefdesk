; BriefDesk for Windows: a per-user installer (no admin prompt required) built with Inno Setup 6.
;
;   ISCC.exe /DAppVersion=0.2.1 /DOutputName=briefdesk-v0.2.1-windows-x64-setup /DStageDir=..\..\release\BriefDesk-v0.2.1-win64 packaging\windows\briefdesk.iss
;
; Installs briefdesk.exe, the Node 24 engine, and distributable VS Code skills into
; %LOCALAPPDATA%\BriefDesk\bin, enables Start-at-Windows-Login by default, and adds a
; Start Menu shortcut. Preserves WhatsApp session, SQLite store, downloads, and auth-token
; in %LOCALAPPDATA%\BriefDesk across upgrades and uninstalls.

#ifndef AppVersion
  #define AppVersion "0.2.1"
#endif
#ifndef OutputName
  #define OutputName "briefdesk-v0.2.1-windows-x64-setup"
#endif
#ifndef StageDir
  #define StageDir "..\..\release\BriefDesk-v0.2.1-win64"
#endif

[Setup]
AppId={{9F4C8E21-5B3A-47D2-A614-8E2D7C90F3B5}
AppName=BriefDesk
AppVersion={#AppVersion}
AppVerName=BriefDesk {#AppVersion}
AppPublisher=Amritpal Singh
AppPublisherURL=https://github.com/boparaiamrit/briefdesk
AppSupportURL=https://github.com/boparaiamrit/briefdesk/issues
AppUpdatesURL=https://github.com/boparaiamrit/briefdesk/releases
VersionInfoVersion={#AppVersion}
VersionInfoDescription=BriefDesk Windows x64 Setup
DefaultDirName={localappdata}\BriefDesk\bin
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousTasks=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\dist
OutputBaseFilename={#OutputName}
SetupIconFile=..\..\assets\briefdesk.ico
UninstallDisplayIcon={app}\briefdesk.exe
UninstallDisplayName=BriefDesk
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
CloseApplications=force
RestartApplications=no

[Messages]
WelcomeLabel2=This installs BriefDesk {#AppVersion}: your local Google Workspace (gws CLI) + WhatsApp Linked Device MCP bridge for VS Code (Claude Code & OpenAI Codex).%n%nBriefDesk runs 100% locally on 127.0.0.1, protects outgoing WhatsApp replies with duplicate-name checks, two-step confirmation, and a Send Blocklist, and starts automatically in the system tray when you sign in to Windows. No administrator rights are needed.

[Tasks]
Name: "autostart"; Description: "Start BriefDesk automatically in the system tray when Windows signs in"
Name: "desktopicon"; Description: "Add a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#StageDir}\briefdesk.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\engine\*"; DestDir: "{app}\engine"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\skills\*"; DestDir: "{app}\skills"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\scripts\*"; DestDir: "{app}\scripts"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\BriefDesk"; Filename: "{app}\briefdesk.exe"; Comment: "Daily briefings & safe WhatsApp MCP bridge for VS Code"
Name: "{autodesktop}\BriefDesk"; Filename: "{app}\briefdesk.exe"; Comment: "Daily briefings & safe WhatsApp MCP bridge for VS Code"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "BriefDesk"; ValueData: """{app}\briefdesk.exe"" --background"; Flags: uninsdeletevalue; Tasks: autostart
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "BriefDesk"; Flags: deletevalue; Tasks: not autostart

[Run]
Filename: "{app}\briefdesk.exe"; Description: "Launch BriefDesk now"; Flags: postinstall nowait skipifsilent
Filename: "{app}\briefdesk.exe"; Parameters: "--background"; Flags: nowait; Check: ShouldRelaunch

[Code]
function ShouldRelaunch(): Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:RELAUNCH|0}') = '1');
end;

procedure StopBriefDeskProcesses();
var
  Code: Integer;
begin
  Exec('taskkill.exe', '/F /IM briefdesk.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec('powershell.exe', '-NoProfile -WindowStyle Hidden -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq ''node.exe'' -and $_.CommandLine -like ''*BriefDesk*engine*index.js*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(400);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopBriefDeskProcesses();
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopBriefDeskProcesses();
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'BriefDesk');
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    MsgBox('BriefDesk has been removed. Your local WhatsApp session, downloads, and auth token remain in ' +
      ExpandConstant('{localappdata}\BriefDesk') + '. Delete that folder to erase them too.', mbInformation, MB_OK);
end;
