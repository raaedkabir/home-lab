# Pangolin VPS

`PangolinVpsStack`, in the CDK app in the repo root, creates the DNS records and the Amazon SES setup for [Pangolin](https://github.com/fosrl/pangolin), which runs on a RackNerd VPS so the TrueNAS home server can be reached at `*.homelab.raaedkabir.com` without opening any ports at home.

Newt runs on TrueNAS and connects to Pangolin through a WireGuard tunnel, and Pangolin proxies requests back through that tunnel.

## What the bootstrap script does

`bootstrap.sh` prepares a new Ubuntu 24.04 VPS:

- The installed packages are up to date, and packages that are no longer needed are removed
- The ufw firewall allows SSH (22/tcp), incoming mail for addy.io (25/tcp), HTTP/HTTPS (80, 443/tcp), WireGuard for sites (51820/udp) and clients (21820/udp), and ping. The script shows the firewall status when it is done
- The latest Pangolin installer in `/root/installer`

## Deployment steps

1. Order the 2GB KVM VPS from the [RackNerd specials](https://www.racknerd.com/specials). Choose the closest location and Ubuntu 24.04. The welcome email has the IP address and the root password.

2. Set `vpsIp` in `lib/settings.ts` to the IP address, and deploy `PangolinVpsStack`, as "Deploy PangolinVpsStack" in the root `README.md` describes. Do this before you run the installer, so the DNS records are live when Pangolin requests its Let's Encrypt certificate.

3. In this folder, generate the SSH key pair and copy the public key to the VPS. `.gitignore` keeps the key pair out of git. When `ssh-copy-id` asks for a password, enter the root password from the welcome email:

   ```zsh
   ssh-keygen -t ed25519 -f ./pangolin-vps-key
   chmod 400 pangolin-vps-key
   ssh-copy-id -i pangolin-vps-key.pub root@<vps-ip>
   ```

4. Copy the bootstrap script to the VPS and run it:

   ```zsh
   scp -i pangolin-vps-key bootstrap.sh root@<vps-ip>:/root/
   ssh -i pangolin-vps-key root@<vps-ip> bash bootstrap.sh
   ```

5. SSH in and run the installer:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip>
   ./installer
   ```

   - Installation directory: `/opt/pangolin`. Create it: yes
   - Enterprise version: yes. It is free for personal use, but its features stay locked until you activate a license key (step 8)
   - PostgreSQL: no
   - Base domain: `homelab.raaedkabir.com`
   - Dashboard domain: `pangolin.homelab.raaedkabir.com` (the default)
   - Email for Let's Encrypt certificates: your email address
   - Gerbil for tunneled connections: yes
   - Email functionality (SMTP): yes
     - SMTP host: `email-smtp.ca-central-1.amazonaws.com` (Amazon SES)
     - SMTP port: `587` (the default)
     - SMTP username and password: the SMTP credentials of the `ses-pangolin` IAM user (step 2)
     - No-reply email address: `no-reply@homelab.raaedkabir.com`. SES sends only from verified domains and addresses, and the stack verifies `homelab.raaedkabir.com`
   - Server is IPv6 capable: no. The DNS records are IPv4 only
   - MaxMind GeoLite2 databases: yes
   - Install and start the containers: yes, with Docker
   - Install Docker: yes

   If `./installer` is missing, run `curl -fsSL https://static.pangolin.net/get-installer.sh | bash`.

6. Open `https://pangolin.homelab.raaedkabir.com/auth/initial-setup` and create the admin account with the setup token from the installer output (also in `docker compose logs pangolin`, run in `/opt/pangolin`). The Let's Encrypt certificate can take a few minutes to be issued.

7. In the dashboard, create a Newt site and run Newt on TrueNAS as a custom app using the Docker Compose snippet the dashboard shows. Then add a resource for each TrueNAS service that you want to expose.

8. To unlock the Enterprise features, get a free personal-use license key and activate it:

   1. Sign up at [app.pangolin.net](https://app.pangolin.net), and create an organization when it asks.
   2. Open Licenses, click Get License Key, select Personal Use, and fill in the form. You get the key immediately.
   3. Open Server Admin > License on your server (`https://pangolin.homelab.raaedkabir.com/admin/license`), and paste the key. The key is tied to the host ID of this server.

   Without a key, Pangolin has only the Community Edition features. A personal-use key allows 25 users and 25 sites. It adds a "Personal Use Only" watermark to the dashboard, the resource login pages, and the clients, and you cannot hide it.

## Integration API for Homepage

The [Homepage Pangolin widget](https://gethomepage.dev/widgets/services/pangolin/) gets sites and resources from Pangolin's [Integration API](https://docs.pangolin.net/self-host/advanced/integration-api). The API is at `https://api.homelab.raaedkabir.com/v1`. The wildcard A record already points this name to the VPS.

1. SSH in and add this line under `flags:` in `/opt/pangolin/config/config.yml`:

   ```yaml
       enable_integration_api: true
   ```

2. In `/opt/pangolin/config/traefik/dynamic_config.yml`, add the two routers under `http.routers` and the service under `http.services`:

   ```yaml
       int-api-router-redirect:
         rule: "Host(`api.homelab.raaedkabir.com`)"
         service: int-api-service
         entryPoints:
           - web
         middlewares:
           - redirect-to-https
           - badger

       int-api-router:
         rule: "Host(`api.homelab.raaedkabir.com`)"
         service: int-api-service
         entryPoints:
           - websecure
         tls:
           certResolver: letsencrypt
   ```

   ```yaml
       int-api-service:
         loadBalancer:
           servers:
             - url: "http://pangolin:3003"
   ```

3. Restart Pangolin and Traefik:

   ```zsh
   cd /opt/pangolin
   docker compose restart pangolin traefik
   ```

   Open `https://api.homelab.raaedkabir.com/v1/docs`. The Swagger UI shows when the API is on. Traefik gets the Let's Encrypt certificate on the first request, so this can take a minute.

4. In the dashboard, open the organization's API keys and create a key with only the List Sites and List Resources permissions. The API is public, so do not give the key more permissions. Copy the key, because Pangolin shows it only once. The organization ID is in the dashboard URL, after `pangolin.homelab.raaedkabir.com/`.

5. Add the widget to the service in Homepage's `services.yaml`. Homepage adds `/v1` to the URL:

   ```yaml
   widget:
     type: pangolin
     url: https://api.homelab.raaedkabir.com
     key: <api-key>
     org: <org-id>
   ```

## Monitor the VPS with Beszel

The [Beszel](https://beszel.dev) hub runs on TrueNAS at `https://beszel.nas.raaedkabir.com`, which only the LAN can reach. An agent on the VPS connects out to the hub through Pangolin, so no port opens on the VPS or at home.

Install the agent as a binary, not with Docker. Only the binary agent shows pending package updates and the logs of systemd services.

1. In the Pangolin dashboard, create a public resource for the hub:

   - Type: HTTP(S)
   - Domain: `beszel.homelab.raaedkabir.com`
   - Target: the TrueNAS site, `http`, `beszel`, port `8090`, with an HTTP health check on `/api/health`
   - Authentication: keep Platform SSO on
   - Access Rules: turn on Enable Rules, and add a rule with the action Bypass Auth, the match type Path, and the value `/api/beszel/agent-connect`

   The agent cannot log in to Pangolin, so the rule lets it through on this one path. The hub checks the agent's token there. All other paths need the Pangolin login.

2. In Beszel, click Add System and open the Binary tab. Enter the name `Pangolin VPS` and the IP address of the VPS. Click Copy Linux command, and then click Add System.

3. SSH in and run the copied command, but change the URL at the end to `https://beszel.homelab.raaedkabir.com`. The copied command has the LAN address of the hub, which the VPS cannot reach.

   When the script asks about automatic daily updates, answer `n`. The agent can control Docker, so update it by hand. Do not open port 45876 in ufw, because the agent connects out to the hub.

4. Make sure that the agent connects. The log must show `WebSocket connected`, and Beszel must show the VPS as up:

   ```zsh
   journalctl -u beszel-agent -n 20
   ```

   If the log shows `connection timed out` for a LAN address, the agent still has the LAN address of the hub. Change it and restart the agent:

   ```zsh
   sed -i 's|beszel.nas.raaedkabir.com|beszel.homelab.raaedkabir.com|' /etc/systemd/system/beszel-agent.service
   systemctl daemon-reload
   systemctl restart beszel-agent
   ```

5. In Beszel, click the Network Monitors icon in the top bar. Do not use the page of a system, because Add Monitor there adds the monitor to that system only. Add these monitors, and select the system for each one:

   | System       | Protocol | Target                                    |
   | ------------ | -------- | ----------------------------------------- |
   | HomeNAS      | HTTP     | `https://pangolin.homelab.raaedkabir.com` |
   | HomeNAS      | ICMP     | `<vps-ip>`                                |
   | Pangolin VPS | ICMP     | `1.1.1.1`                                 |

   The agent connects through Pangolin, so Beszel also shows the VPS as down when only Pangolin is down. The HomeNAS monitors show the difference: if the HTTP monitor fails but the ICMP monitor works, the VPS runs and the problem is in Pangolin.

6. Click the bell icon of each system to set its alerts:

   - Pangolin VPS: turn on Status, CPU Usage, CPU I/O Wait, CPU Steal Time, Memory Usage, Disk Usage, Network Monitor Loss, Container Health, and Failed Services
   - HomeNAS: turn on Network Monitor Loss and Certificate Expiration, which apply to all monitors of the system

The VPS is a virtual machine, so it has no temperature, fan, S.M.A.R.T., or GPU data.

After you update the hub, update the agent too:

```zsh
ssh -i pangolin-vps-key root@<vps-ip> /opt/beszel-agent/beszel-agent update
```

## Update Pangolin

Each container runs a fixed image tag from `/opt/pangolin/docker-compose.yml`. Pangolin's [update guide](https://docs.pangolin.net/self-host/how-to-update) has the full procedure.

### Check for updates

To get a notification for each release, open the [Pangolin repository](https://github.com/fosrl/pangolin) on GitHub, open Watch > Custom, and select Releases.

1. In this folder, show the versions that the VPS runs:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip> grep image: /opt/pangolin/docker-compose.yml
   ```

2. Show the latest stable releases, or open [Pangolin releases](https://github.com/fosrl/pangolin/releases). Do not install pre-releases (`-rc`):

   ```zsh
   gh release list -R fosrl/pangolin --exclude-pre-releases --limit 10
   ```

3. Check the [security advisories](https://github.com/fosrl/pangolin/security/advisories) for vulnerabilities that the releases after yours fix. The release notes do not always mention them. If a release fixes a high or critical vulnerability, update right away.

4. Read the "How to Update" part of the notes of each release after yours. It tells you which versions of Traefik, Badger, Newt, and the Pangolin CLI the release needs, and which steps you must do yourself. Gerbil, Traefik, and Badger have their own releases: [Gerbil](https://github.com/fosrl/gerbil/releases), [Traefik](https://github.com/traefik/traefik/releases), and [Badger](https://github.com/fosrl/badger/releases).

### Upgrade

Pangolin's guide recommends that you go up one version at a time. Install the latest release of each minor version between yours and the newest one. For example, from 1.24.0, install 1.25.3, 1.26.0, 1.27.2, and then 1.28.3. Keep the Enterprise suffix in the tag: from 1.27.2 the tag is `<version>-ee`, and before that it is `ee-<version>`.

1. SSH in, and download the image of each version while Pangolin still runs. This makes the downtime shorter:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip>
   cd /opt/pangolin
   for t in ee-1.25.3 ee-1.26.0 1.27.2-ee 1.28.3-ee; do docker pull docker.io/fosrl/pangolin:$t; done
   ```

2. Stop the stack and back up the install folder. The migrations change the database, and you cannot easily downgrade without this backup:

   ```zsh
   docker compose down
   cp -a /opt/pangolin "/opt/pangolin-backup-$(date +%Y%m%d)"
   ```

3. For each version, change the `pangolin` image tag in `docker-compose.yml`, and start only Pangolin. It runs the migrations of that version:

   ```zsh
   nano docker-compose.yml
   docker compose up -d pangolin
   docker compose logs pangolin | grep -i migration
   ```

   Wait until `docker compose ps` shows `healthy` and the log shows `All migrations completed successfully`. Then do the next version. If the release notes tell you to update Badger yourself, change `version` under `experimental.plugins.badger` in `config/traefik/traefik_config.yml`.

4. After the last version, start the full stack and look at the logs:

   ```zsh
   docker compose up -d
   docker compose logs -f
   ```

   Make sure that Traefik shows `Plugins loaded`, that the TrueNAS site is online in the dashboard, and that a resource opens.

5. When the new version works, delete the images that no container uses:

   ```zsh
   docker image prune -a
   ```

If a migration fails, put the backup back and start the old version:

```zsh
docker compose down
cd /opt && rm -rf pangolin && cp -a pangolin-backup-<date> pangolin
cd /opt/pangolin && docker compose up -d
```

## Notes

- Docker opens the ports that it publishes, even if ufw blocks them. To see the ports that Pangolin publishes, run `docker port gerbil`.
- The installer puts Pangolin in `/opt/pangolin`. Its data is in `/opt/pangolin/config` and `/opt/pangolin/docker-compose.yml`. Back them up (for example, to TrueNAS) so that you can restore them on a new VPS.
