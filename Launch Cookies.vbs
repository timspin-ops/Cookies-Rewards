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
  shell.Run "cmd /c " & nodeExe & " """ & appDir & "\server.js""", 0, False
  WScript.Sleep 1600
End If

shell.Run "http://127.0.0.1:3456", 1, False
