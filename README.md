# Cookies Reward Center

A 100% local, offline-first loyalty and rewards application built for **Cookies Pet Shop**. Zero cloud dependencies, zero external npm packages, and single-file SQLite storage (`data/cookies_rewards.sqlite`).

## Quick Start (Shop Laptop)

### Delivering on a USB Flash Drive (Recommended for Shopkeepers)

1. **Before copying to your USB flash drive** (on your PC):
   - For the Windows shop laptop, double-click **`Bundle Node For Flash Drive.bat`** so `runtime\node.exe` is included. This is the Windows runtime only.
2. **Copy the `Cookies` folder** onto your USB flash drive.
3. **On the shopkeeper's Windows laptop**:
   - Open the folder on the flash drive and double-click **`Install on Shop Laptop.bat`**.
   - This installs the app to `C:\CookiesRewardCenter` (without overwriting any existing customer database), creates a **"Cookies Reward Center"** shortcut with Cookie's pug icon right on the **Desktop**, and opens the app.
   - From then on, the shopkeeper just double-clicks the **Cookies Reward Center** icon on their Desktop!

### Manual Launch (Development / This PC)

1. Double-click **`Start Cookies Reward Center.bat`**. After updating application files, use **`Restart Cookies Server.bat`** to reload the server.
2. Open your browser to **`http://127.0.0.1:3456`**.

### Linux Mint USB Installer (Separate Local Copy)

The GitHub Pages link displays the project README; it cannot run the Node server or SQLite database. Prepare a self-contained Linux Mint installer on Windows instead:

1. On Windows, double-click **`Prepare Linux USB Installer.bat`**. It downloads the official Linux Node.js runtime and checks its SHA-256 checksum, then creates **`Cookies Linux USB Installer.zip`**. This preparation step needs internet access on Windows. Do not use the Windows-only `Bundle Node For Flash Drive.bat` for the Linux laptop.
2. Copy the ZIP to your USB drive.
3. On the 64-bit Intel/AMD Linux Mint laptop, extract the ZIP, open the extracted folder in Terminal, and run:

   ```bash
   bash "Install Cookies Reward Center Linux.sh"
   ```
4. Open **Cookies Reward Center** from the desktop icon or Applications menu. Keep the terminal open while using the app; press **Ctrl+C** to stop the server.

The Linux installer includes Node.js, so the laptop needs no Git, GitHub sign-in, Node installation, or internet. Its database is stored separately at `~/.local/opt/cookies-reward-center/data/cookies_rewards.sqlite`; the bundle does not copy the Windows database. The Linux backup-folder picker uses `zenity` when installed; you can also type a backup path directly.

## Key Features

- **FIND Customer**: Search instantly by customer name, telephone number, address, or loyalty card swipe.
- **ADD Purchase**: Enter spend amount to automatically calculate and credit reward balance at the store's default `%` (or an unlocked customer-specific `%`).
- **REDEEM Rewards**: View customer balance, deduct any amount (or full balance), and get a bold **"TAKE THIS DISCOUNT TO THE TILL"** summary.
- **Update Balance & Transfer Card**: Add/remove balance adjustments or transfer the customer account and balance to a replacement card.
- **Remove Card**: From **Edit Customer**, an Admin can remove a card while keeping the customer account and rewards balance. Admins can also permanently delete the customer account and its history there.
- **1-Page Printable Receipt**: Print a clean single-page receipt showing previous balance, added/used rewards, current balance, and date/time stamp.
- **ADD New Customer & Balance Transfer**: Requires at least one of Name, Phone, or Address, plus an optional **Opening / Transfer Balance** to migrate from the old system.
- **Custom Customer % Override**: Protected by the Admin password (default **`Admin123`**, changeable in Setup) during customer setup or editing.
- **Report Page**: Interactive Day / Week / Month charts, totals, and top customer tables.
- **Setup (`⚙️`) Page**:
  - Configure default store reward `%`, currency symbol, and shop name.
  - Back up data to any folder or USB flash drive (with Windows folder picker + daily auto-backup scheduler).
  - Export all customer balances & full transaction history to **Excel (`.xlsx`)** or **PDF (`.pdf`)**, or create a ready-to-send **Email Draft (`.eml`)** with both files attached.
  - Test local USB keyboard-wedge **Card Swiper** input.
  - One-click **`DELETE TEST CUSTOMERS`** to clear the 50 pre-populated demo customers while keeping real customers untouched.

## Setting Up Git (Separate Project Space)

> Note: `git` was not installed on this machine's PATH during initial setup. If `git --version` fails, install **Git for Windows** first from `https://git-scm.com/download/win`.

Run these commands inside `c:\Users\timsp\OneDrive\Desktop\Cookies`:

```powershell
cd "c:\Users\timsp\OneDrive\Desktop\Cookies"
git init -b main
git status
git add .
git commit -m "Initial commit: Cookies Reward Center"
```

To push to a separate remote project repository (for example, on GitHub):

1. Create a new empty repository on GitHub (e.g. `cookies-reward-center`) without initializing a README or `.gitignore` (this folder already has both).
2. Link and push:

```powershell
git remote add origin https://github.com/<your-username>/cookies-reward-center.git
git push -u origin main
```

Customer databases (`data/`), backups (`backups/`), and exported reports (`exports/`, `*.eml`) are excluded in `.gitignore` so live customer data never gets pushed to Git.

## Running Automated Verification

```powershell
node tests/verify.js
```
