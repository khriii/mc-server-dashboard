# McServerDashboard

A clean, modern Docker management panel for running multiple isolated Minecraft servers (`itzg/minecraft-server`) with real-time console logs, resource monitoring, file management, SFTP credential rotation, `server.properties` editing, and zip backups.

> **Note:** The code in this repository is built with AI.

## Project Structure

- `frontend/` — React + TypeScript + Vite + Tailwind CSS interface
- `backend/` — Node.js + Express + Socket.IO + `dockerode` + SQLite (`better-sqlite3`) API
- `server.ts` — Thin development entry point mounting Express + Socket.IO + Vite middleware
- `Dockerfile` — Multi-stage production build (frontend + backend in a single `panel` container)
- `docker-compose.yml` — Deploys `mcserverdashboard`, `atmoz/sftp`, and the dedicated `mcnet` network

## Prerequisites

- Docker Engine 24+ and Docker Compose v2
- Linux host recommended (with `/var/run/docker.sock` accessible)

## Quick Start

1. **Copy environment configuration:**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set:
   - `JWT_SECRET` (generate with `openssl rand -hex 32`)
   - `ADMIN_USER` and `ADMIN_PASSWORD`
   - `PUBLIC_HOST` (your server's LAN IP, domain, or public IP)
   - `DATA_DIR` (ensure the host directory exists, e.g., `sudo mkdir -p /srv/minecraft/servers`)

2. **Build and launch:**
   ```bash
   docker compose up -d --build
   ```

3. **Open the panel:**
   Navigate to `http://<YOUR_SERVER_IP>:3000` and sign in with your `ADMIN_USER` and `ADMIN_PASSWORD`.
   (If `ADMIN_PASSWORD` is left blank on first run, an inline first-run setup form will let you claim the admin account once.)

## Firewall Ports

Open the following TCP ports on your host firewall (`ufw` / cloud security group):

- `3000` — McServerDashboard web panel (recommend placing behind HTTPS reverse proxy like Caddy/Nginx)
- `22` — SFTP server (`atmoz/sftp`; set `SFTP_PORT=2222` in `.env` if host OpenSSH already binds port `22`)
- `25565–25600` (or the ports assigned to your Minecraft servers)

Example with `ufw`:
```bash
sudo ufw allow 3000/tcp
sudo ufw allow 22/tcp
sudo ufw allow 25565:25600/tcp
```

## Optional Demo Mode (Docker-less Preview)

Set `DEMO_MODE=true` to test every workflow (wizard, live logs, RCON commands, metrics, file manager, config editor, and zip backups) without a running Docker daemon. Leave `DEMO_MODE=false` in production so the panel strictly uses `/var/run/docker.sock`.

## Backups & Updates

- **Server Backups:** Use the **Backups** page inside the panel to create, download, or delete compressed `.zip` snapshots of any server.
- **Database Backup:** Back up the `panel_data` Docker volume containing `mcserverdashboard.sqlite`.
- **Updating McServerDashboard:**
  ```bash
  git pull
  docker compose up -d --build
  ```

## Feature Verification Checklist

1. **Auth:** Sign in using `.env` credentials (or complete first-run setup), then test password change and adding/deleting a user under **Panel Settings**.
2. **Create Server Wizard:** Click **+ Create Server**, select software (Paper/Vanilla/Fabric/Forge), verify dynamic version loading + auto-detected Java tag, optionally upload a CurseForge `.zip` server pack, adjust RAM/CPU sliders, toggle Automatic Port Allocation off to test **Check** on a used/free port, accept EULA, and click **Launch Server**.
3. **Dashboard & Lifecycle:** Confirm `SERVER`, `HOST`, and `SERVICES` cards show live CPU/Memory/Disk bars, test inline MOTD edit, filter `All / Online / Offline`, and run Start / Restart / Stop (graceful RCON) / Kill (with confirm modal).
4. **Live Console:** Open **Console**, watch streaming logs, test autoscroll/copy/clear, run Quick Commands (`/list`, `/tps`, `/time set day`, `/weather clear`, `/save-all`, `/say ...`), and verify Docker Isolation info.
5. **File Manager & SFTP:** Upload via drag-and-drop, create folder, rename, edit a config file inline, extract a `.zip`, delete a test file, verify path confinement, and test **Regenerate Password** in the SFTP box.
6. **Server Config:** Edit `server.properties` in both **Form Editor** and **Raw Editor**, test **Save Changes** and **Save & Restart**, then update RAM/CPU/Port under **Container Resources & Port** and confirm container recreation preserves data.
7. **Backups:** Open **Backups**, create a `.zip` snapshot, download it, verify contents, and delete it.
