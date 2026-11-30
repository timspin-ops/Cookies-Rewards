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

shell.Run "http://127.0.0.1:3456", 1, False
