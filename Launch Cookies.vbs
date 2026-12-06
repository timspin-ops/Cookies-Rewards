Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)

bundledNode = appDir & "\runtime\node.exe"
If fso.FileExists(bundledNode) Then
  nodeExe = """" & bundledNode & """"
Else
  nodeExe = "node"
End If

checkCmd = "powershell -NoProfile -Command ""try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 3456); $c.Close(); exit 0 } catch { exit 1 }"""
isRunning = shell.Run(checkCmd, 0, True)

If isRunning <> 0 Then
  shell.CurrentDirectory = appDir
  shell.Run nodeExe & " """ & appDir & "\server.js""", 0, False
  For attempt = 1 To 30
    WScript.Sleep 500
    isRunning = shell.Run(checkCmd, 0, True)
    If isRunning = 0 Then Exit For
  Next
  If isRunning <> 0 Then
    MsgBox "Cookies Reward Center did not start. Check that Node.js 22+ is available and try again.",  vbExclamation, "Cookies Reward Center"
    WScript.Quit 1
  End If
End If

appUrl = "http://127.0.0.1:3456"
edgeExe = ""
For Each p In Array(shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe", shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe")
  If edgeExe = "" And fso.FileExists(p) Then edgeExe = p
Next
If edgeExe <> "" Then
  profileDir = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\CookiesRewardCenter\browser"
  shell.Run """" & edgeExe & """ --app=" & appUrl & " --kiosk-printing --no-first-run --user-data-dir=""" & profileDir & """", 1, False
Else
  shell.Run appUrl, 1, False
End If
