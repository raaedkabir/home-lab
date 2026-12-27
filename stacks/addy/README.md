# addy.io

This Docker Compose stack runs [addy.io](https://github.com/anonaddy/docker) on the Pangolin VPS. It makes email masks in `mask.raaedkabir.com`, forwards their mail to your real inbox, and lets you reply from a mask. `AddyStack` in the CDK app in the repo root creates its DNS records and its Amazon SES identity.

## How the mail moves

- Incoming: the MX record of `mask.raaedkabir.com` points to `addy.homelab.raaedkabir.com`, which is the VPS. addy.io takes the mail on port 25. It runs on the VPS and not behind the Pangolin tunnel, because its spam and DMARC checks need the IP address of the sender
- Outgoing: addy.io sends forwarded mail and replies through SES on port 587, so the VPS needs no reverse DNS record and no reputation as a mail sender
- SES signs the mail with DKIM. `rspamd/disabled.conf` turns off the signatures of addy.io, because [SES can reject mail with more than one](https://github.com/stalwartlabs/stalwart/discussions/2229)
- Only masks that you make first get mail. addy.io rejects mail for all other names

## Deployment steps

1. Check that the SES account can send to any address. The output must be `true`. If it is `false`, the account is in the SES sandbox: masks can forward to your verified addresses, but replies to other people fail until AWS gives [production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html):

   ```zsh
   aws sesv2 get-account --region ca-central-1 --query ProductionAccessEnabled
   ```

2. In the SES console in ca-central-1, choose SMTP settings, select IAM SMTP credentials, and enter `ses-addy` as the user name. Keep the SMTP username and password.

3. In the repo root, deploy the stacks. `NasDnsStack` adds `ses-addy` to the `home-lab` group:

   ```zsh
   npx cdk deploy NasDnsStack AddyStack
   ```

4. Copy this folder to the VPS, and SSH in. Run the command in `pangolin-vps`, where the SSH key is:

   ```zsh
   scp -i pangolin-vps-key -r ../stacks/addy root@<vps-ip>:/opt/addy
   ssh -i pangolin-vps-key root@<vps-ip>
   ```

5. On the VPS, check the network and port 25. The first command must print `pangolin_frontend`. If it prints another name, change `name` under `networks` in `compose.yaml`. The second command must print only its header line:

   ```bash
   docker inspect gerbil --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}'
   ss -ltn 'sport = :25'
   ufw allow 25/tcp comment 'addy.io incoming mail'
   ```

6. Make the certificate for incoming mail. It is self-signed, because mail servers encrypt to port 25 without a check of the certificate. Then copy `.env.example` to `.env`, and set each variable as its comment says:

   ```bash
   cd /opt/addy
   mkdir -p tls
   openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=addy.homelab.raaedkabir.com \
     -keyout tls/key.pem -out tls/cert.pem
   cp .env.example .env
   chmod 600 .env
   nano .env
   ```

7. Start the stack. The first start takes a few minutes. Then check the memory that the VPS has left:

   ```bash
   docker compose up -d
   docker compose logs -f addy
   docker stats --no-stream
   free -h
   ```

8. In `/opt/pangolin/config/traefik/dynamic_config.yml`, add the two routers under `http.routers` and the service under `http.services`. The Bitwarden and addy.io apps use this address, so it has no Pangolin login:

   ```yaml
       addy-router-redirect:
         rule: "Host(`addy.homelab.raaedkabir.com`)"
         service: addy-service
         entryPoints:
           - web
         middlewares:
           - redirect-to-https

       addy-router:
         rule: "Host(`addy.homelab.raaedkabir.com`)"
         service: addy-service
         entryPoints:
           - websecure
         tls:
           certResolver: letsencrypt
   ```

   ```yaml
       addy-service:
         loadBalancer:
           servers:
             - url: "http://addy:8000"
   ```

   Then run `docker compose restart traefik` in `/opt/pangolin`.

9. Create your account. Registration on the site is off:

   ```bash
   cd /opt/addy
   docker compose exec addy anonaddy anonaddy:create-user "<username>" "<your real email address>"
   ```

   Open `https://addy.homelab.raaedkabir.com` and sign in. The first password is the `user_id` that the command prints. Change it, turn on two-factor authentication, and open the link in the verification email. addy.io forwards nothing until you do.

10. Make a mask, and send an email to it from an address that is not yours. Reply to the forwarded email, and check that the reply comes from the mask.

## Use it with Bitwarden

In addy.io, create an API key under Settings. In the generator of a Bitwarden app, choose Username, then Forwarded email alias, then Addy.io. Enter the API key, `mask.raaedkabir.com` as the domain, and `https://addy.homelab.raaedkabir.com` as the server URL.

## Back up

Without the database, all masks stop. Without `.env`, the backup of the database is not complete, because `APP_KEY` encrypts part of it. Run this on the VPS, and keep `addy.sql` and `.env` somewhere else:

```bash
cd /opt/addy
docker compose exec -T db sh -c 'mariadb-dump -u anonaddy -p"$MARIADB_PASSWORD" --single-transaction anonaddy' > addy.sql
```

## Update

Read the [releases](https://github.com/anonaddy/docker/releases), back up, and change the image tag in `compose.yaml`. Then run `docker compose pull` and `docker compose up -d`.
