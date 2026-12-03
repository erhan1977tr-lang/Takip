# TAKİP — BT kur görevinin kurulumu (bir kez). Bu klasörde, kuru gönderecek Windows kullanıcısıyla çalıştırın:
#   PowerShell'i açın → cd <bu klasör> → powershell -ExecutionPolicy Bypass -File .\kur.ps1
# 1) TAKİP → Entegrasyonlar → "Otomatik okuma" → "Yeni anahtar oluştur" ile aldığınız anahtarı sorar ve şifreli saklar.
# 2) "TAKIP BT kuru" görevini oluşturur: her gün 07:00, 12:30, 15:00; bilgisayar o saatte kapalıysa açılınca hemen çalışır.
# 3) Bir kez deneme gönderir; sonucu ekranda ve bt-kur.log'da görürsünüz.
# Kaldırmak için: Unregister-ScheduledTask -TaskName 'TAKIP BT kuru' -Confirm:$false
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tok = Read-Host -Prompt 'TAKİP anahtarı (btk_ ile başlar)' -AsSecureString
$plain = ([Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($tok))).Trim()
if (-not $plain.StartsWith('btk_')) { Write-Host 'Anahtar btk_ ile başlamalı.' -ForegroundColor Red; exit 1 }
# Kırpılmış anahtar, kullanıcıya bağlı DPAPI ile şifrelenip satır sonu olmadan yazılır; hemen geri okunarak denetlenir
$enc = ConvertTo-SecureString -String $plain -AsPlainText -Force | ConvertFrom-SecureString
$keyFile = Join-Path $Here 'anahtar.dat'
[IO.File]::WriteAllText($keyFile, $enc, [Text.Encoding]::ASCII)
$check = ConvertTo-SecureString -String ([IO.File]::ReadAllText($keyFile).Trim())
$back = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($check))
if ($back -ne $plain) { Write-Host 'Anahtar dosyası doğrulanamadı.' -ForegroundColor Red; exit 1 }
Write-Host 'Anahtar kaydedildi.' -ForegroundColor Green

$script = Join-Path $Here 'bt-kur.ps1'
# Görev gizli-baslat.vbs ile başlar: PowerShell penceresi hiç görünmez (görünür pencere kapatılınca denemeler yarıda kalıyordu)
$launcher = Join-Path $Here 'gizli-baslat.vbs'
if (-not (Test-Path $launcher)) { Write-Host 'gizli-baslat.vbs bu klasörde olmalı.' -ForegroundColor Red; exit 1 }
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wscript.exe" -Argument "`"$launcher`"" -WorkingDirectory $Here
$triggers = @('07:00', '12:30', '15:00') | ForEach-Object { New-ScheduledTaskTrigger -Daily -At $_ }
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 75) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'TAKIP BT kuru' -Action $action -Trigger $triggers -Settings $settings `
  -Description 'Günün BT kurunu (În unitățile BT, EUR Vânzare) TAKİP''e gönderir.' -Force | Out-Null
Write-Host "Görev oluşturuldu. Şimdi bir deneme gönderiliyor..." -ForegroundColor Green
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Once
$log = Join-Path $Here 'bt-kur.log'
if (Test-Path $log) { Get-Content -Path $log -Tail 3 }
