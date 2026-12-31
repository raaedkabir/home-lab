# Pangolin VPS

`PangolinVpsStack`, in the CDK app in the repo root, creates the DNS records and the Amazon SES setup for [Pangolin](https://github.com/fosrl/pangolin), which runs on a RackNerd VPS so the TrueNAS home server can be reached at `*.homelab.raaedkabir.com` without opening any ports at home. The VPS also runs [addy.io](#email-masks-with-addyio), which makes email masks for Vaultwarden.

Newt runs on TrueNAS and connects to Pangolin through a WireGuard tunnel, and Pangolin proxies requests back through that tunnel.

## What the bootstrap script does

`bootstrap.sh` prepares a new Ubuntu 24.04 VPS:

- The installed packages are up to date, and packages that are no longer needed are removed
- The ufw firewall allows SSH (22/tcp), HTTP/HTTPS (80, 443/tcp), WireGuard for sites (51820/udp) and clients (21820/udp), incoming mail for addy.io (25/tcp), and ping. The script shows the firewall status when it is done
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
   - Enterprise version: no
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

8. Hide the Enterprise features in the dashboard, because they do not work in the Community Edition. SSH in and add this line under `flags:` in `/opt/pangolin/config/config.yml`:

   ```yaml
       disable_enterprise_features: true
   ```

   Then restart Pangolin:

   ```zsh
   cd /opt/pangolin
   docker compose restart pangolin
   ```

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
   | HomeNAS      | ICMP     | `vps.homelab.raaedkabir.com`              |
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

## Email masks with addy.io

[addy.io](https://addy.io) gives Vaultwarden email masks. A mask is an address in `mask.raaedkabir.com` that forwards email to your mailbox. You can also reply from it, so that your own address stays hidden. The Bitwarden apps create the masks through the addy.io API.

addy.io runs on the VPS in `/opt/addy`, because the VPS has a fixed IP address and can receive email on port 25. It sends email through Amazon SES. Its web page and its mail host are both `addy.homelab.raaedkabir.com`. The wildcard A record already points this name to the VPS.

1. In the SES console in ca-central-1, create the SMTP user `ses-addy`: choose SMTP settings, select IAM SMTP credentials, and enter the user name. Keep its SMTP username and password.

2. Deploy both stacks, as the root `README.md` describes. `PangolinVpsStack` has the SES identity of `mask.raaedkabir.com`, and its DKIM, DMARC, and MX records. `NasDnsStack` adds `ses-addy` to the `home-lab` group.

   SES usually verifies the domain in a few minutes. Check it on your computer. The output must be `true` and `"SUCCESS"`:

   ```zsh
   aws sesv2 get-email-identity --email-identity mask.raaedkabir.com --region ca-central-1 \
     --query '[VerifiedForSendingStatus, DkimAttributes.Status]'
   ```

3. SSH in and create the folder:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip>
   mkdir /opt/addy && cd /opt/addy
   ```

   Create `compose.yaml` in it:

   ```yaml
   # The memory limits add up to less than the VPS has free, so that addy.io runs out of memory before Pangolin does
   services:
     db:
       image: mariadb:12
       container_name: addy-db
       restart: unless-stopped
       mem_limit: 192m
       command: ["mariadbd", "--character-set-server=utf8mb4", "--collation-server=utf8mb4_unicode_ci"]
       environment:
         MARIADB_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
         MARIADB_ROOT_HOST: localhost
         MARIADB_DATABASE: anonaddy
         MARIADB_USER: anonaddy
         MARIADB_PASSWORD: ${DB_PASSWORD}
       volumes:
         - ./db:/var/lib/mysql

     redis:
       image: redis:8-alpine
       container_name: addy-redis
       restart: unless-stopped
       mem_limit: 64m
       command: ["redis-server", "--appendonly", "yes"]
       volumes:
         - ./redis:/data

     addy:
       image: anonaddy/anonaddy:1.7.5
       container_name: addy
       restart: unless-stopped
       mem_limit: 560m
       depends_on:
         - db
         - redis
       env_file: .env
       # https://github.com/anonaddy/docker#environment-variables
       environment:
         TZ: America/Toronto
         DB_HOST: db
         REDIS_HOST: redis
         APP_URL: https://addy.homelab.raaedkabir.com
         ANONADDY_DOMAIN: mask.raaedkabir.com
         ANONADDY_HOSTNAME: addy.homelab.raaedkabir.com
         ANONADDY_ENABLE_REGISTRATION: "false"
         # "0" means no admin. If this is not set, the image writes "null", and addy.io accepts mail for masks that do not exist
         ANONADDY_ADMIN_USERNAME: "0"
         ANONADDY_BANDWIDTH_LIMIT_ENABLED: "false"
         ANONADDY_NEW_ALIAS_LIMIT: 100
         POSTFIX_RELAYHOST: "[email-smtp.ca-central-1.amazonaws.com]:587"
         POSTFIX_RELAYHOST_AUTH_ENABLE: "true"
         POSTFIX_SMTP_TLS: encrypt
         POSTFIX_STRIP_SENDER_HEADER: "true"
         POSTFIX_SMTPD_TLS: may
         POSTFIX_SMTPD_TLS_CERT_FILE: /tls/cert.pem
         POSTFIX_SMTPD_TLS_KEY_FILE: /tls/key.pem
         RSPAMD_ENABLE: "true"
       volumes:
         - ./data:/data
         - ./tls:/tls:ro
         # https://docs.rspamd.com/modules/dkim_signing/
         - ./rspamd/disabled.conf:/etc/rspamd/override.d/dkim_signing.conf
         # https://docs.rspamd.com/modules/arc/
         - ./rspamd/disabled.conf:/etc/rspamd/override.d/arc.conf
       ports:
         - "25:25"
       networks:
         - default
         - pangolin

   networks:
     pangolin:
       name: pangolin_frontend
       external: true
   ```

4. Create the other files. `disabled.conf` turns off the DKIM and ARC signatures of Rspamd, because SES signs the email and can reject email with two DKIM signatures. The certificate is for TLS on port 25, where most mail servers accept a self-signed one:

   ```zsh
   mkdir tls rspamd
   echo 'enabled = false;' > rspamd/disabled.conf
   openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=addy.homelab.raaedkabir.com \
     -keyout tls/key.pem -out tls/cert.pem
   (umask 077; {
     echo "APP_KEY=base64:$(openssl rand -base64 32)"
     echo "ANONADDY_SECRET=$(openssl rand -hex 32)"
     echo "DB_PASSWORD=$(openssl rand -hex 32)"
     echo "DB_ROOT_PASSWORD=$(openssl rand -hex 32)"
     echo "RSPAMD_WEB_PASSWORD=$(openssl rand -hex 32)"
     echo "POSTFIX_RELAYHOST_USERNAME="
     echo "POSTFIX_RELAYHOST_PASSWORD="
   } > .env)
   nano .env
   ```

   In the last two lines of `.env`, enter the SMTP username and password of `ses-addy`.

5. Start addy.io. This opens port 25 to the internet. Wait about a minute, until the log shows `daemon started`:

   ```zsh
   docker compose up -d
   docker compose logs -f addy
   ```

   Then check it:

   ```zsh
   docker compose exec addy postconf -h smtpd_milters                       # inet:127.0.0.1:11332. Replies from masks need Rspamd
   docker compose exec addy rspamadm configdump dkim_signing                # enabled = false
   openssl s_client -starttls smtp -connect localhost:25 -brief </dev/null  # CONNECTION ESTABLISHED
   free -h                                                                  # at least 150 MB available
   docker ps                                                                # pangolin is healthy
   ```

6. Publish the web page as a resource in the Pangolin dashboard:

   1. Open Sites, and create a site with the type Local. The Newt site is for TrueNAS, but addy.io runs on the VPS.
   2. Open Public Resources, and create an HTTP(S) resource for `addy.homelab.raaedkabir.com`. Add a target with the Local site and the address `http://addy:8000`.
   3. Keep Platform SSO on, so that the login page of addy.io is not open to the internet.
   4. Open the Access Rules tab of the resource, turn on Enable Rules, and add two rules with the action Bypass Auth and the match type Path:

      | Value            | What uses it                                                                                |
      | ---------------- | ------------------------------------------------------------------------------------------- |
      | `/api/v1/*`      | The Bitwarden apps. addy.io checks their API key                                            |
      | `/*-one-click/*` | The Unsubscribe button of your email provider. addy.io checks the signature in each request |

   Check it on your computer. addy.io must answer the first request, and Pangolin the second:

   ```zsh
   curl https://addy.homelab.raaedkabir.com/api/v1/aliases -H 'Accept: application/json'  # {"message":"Unauthenticated."}
   curl https://addy.homelab.raaedkabir.com/login                                         # Unauthorized
   ```

7. When SES shows `mask.raaedkabir.com` as verified, create your account. The username can have only letters and digits:

   ```zsh
   cd /opt/addy
   docker compose exec addy anonaddy anonaddy:create-user "<username>" "<your-email-address>"
   ```

   The `user_id` in the output is your first password. Open the link in the verification email, and log in to Pangolin and then to addy.io. Then open Settings > Security, change the password, and turn on two-factor authentication.

8. Connect Vaultwarden:

   1. In addy.io, open Settings > API and create an API key.
   2. In a Bitwarden app, open Generator > Username and select Forwarded email alias. Select the service Addy.io, and enter the API key, the email domain `mask.raaedkabir.com`, and the self-host server URL `https://addy.homelab.raaedkabir.com`.
   3. In the environment variables of Vaultwarden on TrueNAS, set `ALLOWED_CONNECT_SRC` to `https://addy.homelab.raaedkabir.com`. Without it, the web vault blocks the requests to addy.io. The browser extension, the desktop app, and the mobile apps do not need it.

9. Test it. Create a mask, send an email to it from another address, and reply to that email. If nothing arrives, look at the mail log:

   ```zsh
   docker compose exec addy tail -n 50 /data/postfix/mail.log
   ```

The [releases](https://github.com/anonaddy/docker/releases) have a suffix that the image tags do not have. For example, the image of release `1.7.5-r1` is `1.7.5`. A later `-r` release replaces that image, and it can fix vulnerabilities. To update addy.io, change the tag in `compose.yaml` if there is a new version, and run this in `/opt/addy`:

```zsh
docker compose pull
docker compose up -d
```

## Back up the VPS to TrueNAS

`backup.sh` runs one script for each app. Each script saves its app in an archive in `/var/backups/vps`, and the app keeps running:

- `backup-pangolin.sh` makes `pangolin.tar.gz`. It has `/opt/pangolin` and a copy of its database (`db.sqlite`), but not the old database copies
- `backup-addy.sh` makes `addy.tar.gz`. It has `/opt/addy` and an export of its database (`anonaddy.sql`), but not the raw database files, the Redis data, and the mail queue

Every night, a TrueNAS Rsync Task connects to the VPS with its own SSH key. The key can only run `backup.sh` and then read the two archives. So the task always gets new archives, and the VPS has no login for TrueNAS. If the backup fails, the task fails too. TrueNAS then shows an alert and keeps the last archives.

The archives contain passwords and private keys. Keep them out of network shares, and out of cloud uploads that are not encrypted.

1. In TrueNAS, open Datasets and create a dataset for the archives, for example `Backup/pangolin-vps`. Each run replaces the last archives, so make sure that a periodic snapshot task includes the dataset. The snapshots keep the older archives.

2. Open Credentials > Backup Credentials and add an SSH connection:

   | Setting         | Value                          |
   | --------------- | ------------------------------ |
   | Connection Name | `Pangolin VPS`                 |
   | Setup Method    | Manual                         |
   | Host            | `vps.homelab.raaedkabir.com`   |
   | Username        | `root`                         |
   | Private Key     | Generate New                   |
   | Remote Host Key | Click Discover Remote Host Key |

   Then open the new key pair under SSH Keypairs, and copy its public key.

3. In this folder, copy the three scripts to the VPS, where `backup.sh` gets the name `vps-backup`. Then SSH in and open the list of allowed keys:

   ```zsh
   scp -i pangolin-vps-key backup-pangolin.sh backup-addy.sh root@<vps-ip>:/usr/local/sbin/
   scp -i pangolin-vps-key backup.sh root@<vps-ip>:/usr/local/sbin/vps-backup
   ssh -i pangolin-vps-key root@<vps-ip>
   nano /root/.ssh/authorized_keys
   ```

   Add the public key from TrueNAS with the text below in front of it. [rrsync](https://manpages.ubuntu.com/manpages/noble/man1/rrsync.1.html) lets the key read only the folder with the archives. Keep everything on one line, because a key on a line of its own has full access to the VPS. Do not change the other lines:

   ```text
   restrict,command="/usr/local/sbin/vps-backup && exec rrsync -ro /var/backups/vps" <public-key>
   ```

4. In TrueNAS, open Data Protection and add an Rsync Task:

   | Setting              | Value                                                                |
   | -------------------- | -------------------------------------------------------------------- |
   | Path                 | `/mnt/Backup/pangolin-vps`                                           |
   | User                 | `root`                                                               |
   | Direction            | Pull                                                                 |
   | Rsync Mode           | SSH                                                                  |
   | Connect using        | SSH connection from the keychain                                     |
   | SSH Connection       | `Pangolin VPS`                                                       |
   | Remote Path          | `/` instead of `/mnt`. The key makes this the folder of the archives |
   | Validate Remote Path | Off. The key refuses this check                                      |
   | Schedule             | Custom, shortly before the snapshot task, for example at 23:30       |
   | Quiet                | Off. If it is on, TrueNAS does not show an alert when the task fails |

5. Run the task once. Then make sure that both archives are in the dataset.

### Restore the VPS

On a new VPS, do steps 1 to 4 of the [deployment steps](#deployment-steps), but do not run the installer. To go back to an older archive on the same VPS, run `docker compose down` in `/opt/addy` and then in `/opt/pangolin`, and rename both folders.

1. In the TrueNAS shell, copy the archives to the VPS. Older archives are in `/mnt/Backup/pangolin-vps/.zfs/snapshot/<snapshot>/`:

   ```zsh
   sudo scp /mnt/Backup/pangolin-vps/*.tar.gz root@<vps-ip>:/root/
   ```

2. SSH in. On a new VPS, install Docker:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip>
   curl -fsSL https://get.docker.com | sh
   ```

3. Restore Pangolin first, because addy.io uses its Docker network:

   ```zsh
   tar -xzf /root/pangolin.tar.gz -C /opt
   mv /opt/db.sqlite /opt/pangolin/config/db/
   cd /opt/pangolin && docker compose up -d
   ```

4. Unpack addy.io and start its empty database. Wait until the log shows `ready for connections` with `port: 3306`:

   ```zsh
   tar -xzf /root/addy.tar.gz -C /opt
   cd /opt/addy && docker compose up -d db
   docker compose logs -f db
   ```

5. Load the export, and start addy.io:

   ```zsh
   docker compose exec -T db sh -c 'mariadb -u root -p"$MARIADB_ROOT_PASSWORD" anonaddy' < /opt/anonaddy.sql
   docker compose up -d
   ```

6. Make sure that the sites are online in the Pangolin dashboard and that your masks are in addy.io. Then delete the unpacked export and the copies of the archives:

   ```zsh
   rm /opt/anonaddy.sql /root/pangolin.tar.gz /root/addy.tar.gz
   ```

On a new VPS, do step 3 of the backup setup again too. Then open the SSH connection in TrueNAS and click Discover Remote Host Key again, because a new VPS has a new host key.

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

Pangolin's guide recommends that you go up one version at a time. Install the latest release of each minor version between yours and the newest one. For example, from 1.24.0, install 1.25.3, 1.26.0, 1.27.2, and then 1.28.3. Use the tags that have only the version. Tags with `ee` are for the Enterprise Edition.

1. SSH in, and download the image of each version while Pangolin still runs. This makes the downtime shorter:

   ```zsh
   ssh -i pangolin-vps-key root@<vps-ip>
   cd /opt/pangolin
   for t in 1.25.3 1.26.0 1.27.2 1.28.3; do docker pull docker.io/fosrl/pangolin:$t; done
   ```

2. Stop the stack and back up the install folder. The migrations change the database, and you cannot easily downgrade without this backup. Use `stop`, not `down`, because `down` also tries to remove the Docker network that addy.io shares:

   ```zsh
   docker compose stop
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
docker compose stop
cd /opt && rm -rf pangolin && cp -a pangolin-backup-<date> pangolin
cd /opt/pangolin && docker compose up -d
```

## Notes

- Docker opens the ports that it publishes, even if ufw blocks them. To see the ports that Pangolin publishes, run `docker port gerbil`.
- The installer puts Pangolin in `/opt/pangolin`. Its data is in `/opt/pangolin/config` and `/opt/pangolin/docker-compose.yml`. All data of addy.io is in `/opt/addy`. If you lose it, your masks stop working, and password reset emails for the accounts that use them do not arrive. See [Back up the VPS to TrueNAS](#back-up-the-vps-to-truenas).
- TrueNAS and Beszel use the name `vps.homelab.raaedkabir.com` instead of the IP address. The `*.homelab` record covers this name, so it needs no record of its own. If the IP address changes, set `vpsIp` in `lib/settings.ts` and deploy `PangolinVpsStack` again.
