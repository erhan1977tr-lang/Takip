' TAKIP BT kuru: bt-kur.ps1'i pencere acmadan calistirir; bitene kadar bekler ve cikis kodunu gorevlere iletir
Dim d: d = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
WScript.Quit CreateObject("WScript.Shell").Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & d & "\bt-kur.ps1""", 0, True)
