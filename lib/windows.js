const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

function runPowerShell(script, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

async function listDrives() {
  if (process.platform === 'linux') {
    const home = os.homedir();
    return [{
      id: 'Home',
      path: `${home}${path.sep}`,
      label: 'Home folder',
      kind: 'Local folder',
      isRemovable: false,
      freeBytes: 0,
      totalBytes: 0,
    }];
  }

  try {
    const script =
      "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,VolumeName,FreeSpace,Size | ConvertTo-Json -Compress";
    const out = await runPowerShell(script, 8000);
    if (!out) return [];
    const parsed = JSON.parse(out);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items.map((d) => {
      const driveType = Number(d.DriveType);
      let kind = 'Drive';
      if (driveType === 2) kind = 'USB / Flash Drive';
      else if (driveType === 3) kind = 'Local Disk';
      else if (driveType === 4) kind = 'Network Drive';
      return {
        id: d.DeviceID,
        path: `${d.DeviceID}\\`,
        label: d.VolumeName || kind,
        kind,
        isRemovable: driveType === 2,
        freeBytes: Number(d.FreeSpace || 0),
        totalBytes: Number(d.Size || 0),
      };
    });
  } catch {
    return [];
  }
}

async function browseForFolder(initialPath = '') {
  if (process.platform === 'linux') {
    const args = [
      '--file-selection',
      '--directory',
      '--title=Select Cookies Reward Center backup folder',
    ];
    if (initialPath) args.push(`--filename=${initialPath}`);

    return new Promise((resolve, reject) => {
      execFile('zenity', args, { timeout: 120000 }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 1) {
            resolve(null);
            return;
          }
          if (err.code === 'ENOENT') {
            reject(new Error('Folder picker is unavailable. Install zenity or type a folder path instead.'));
            return;
          }
          reject(new Error(stderr || err.message));
          return;
        }
        resolve(stdout.trim() || null);
      });
    });
  }

  const safeInit = String(initialPath || '').replace(/'/g, "''");
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.StartPosition = 'Manual'
$owner.Location = New-Object System.Drawing.Point(-32000, -32000)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.ShowInTaskbar = $false
$owner.Show() | Out-Null
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Select Backup Folder or USB Flash Drive for Cookies Reward Center'
$dialog.ShowNewFolderButton = $true
if ('${safeInit}' -and (Test-Path '${safeInit}')) { $dialog.SelectedPath = '${safeInit}' }
$result = $dialog.ShowDialog($owner)
$owner.Close()
$owner.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }
`;

  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', script],
      { timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
          return;
        }
        const selected = stdout.trim();
        resolve(selected || null);
      }
    );
  });
}

function openInExplorer(targetPath, selectFile = false) {
  return new Promise((resolve) => {
    if (process.platform === 'linux') {
      execFile('xdg-open', [targetPath], () => resolve(true));
      return;
    }
    const args = selectFile ? [`/select,${targetPath}`] : [targetPath];
    execFile('explorer.exe', args, () => resolve(true));
  });
}

module.exports = {
  listDrives,
  browseForFolder,
  openInExplorer,
};
