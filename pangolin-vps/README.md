# Pangolin VPS

`PangolinVpsStack`, in the CDK app in the repo root, runs [Pangolin](https://github.com/fosrl/pangolin) on EC2 so the TrueNAS home server can be reached at `*.homelab.raaedkabir.com` without opening any ports at home.

Newt runs on TrueNAS and connects to Pangolin through a WireGuard tunnel, and Pangolin proxies requests back through that tunnel.

## Deployment steps

1. In this folder, generate the SSH key pair. The stack reads `my-key-pair.pub` from this folder, and `.gitignore` keeps the key pair out of git:

   ```zsh
   ssh-keygen -m PEM -b 4096 -f ./my-key-pair -t rsa
   chmod 400 my-key-pair
   ```

2. Deploy `PangolinVpsStack`, as "Deploy PangolinVpsStack" in the root `README.md` describes.

3. In this folder, SSH in with the `SSHCommand` stack output and run the installer:

   ```zsh
   ssh -i my-key-pair ubuntu@<elastic-ip>
   sudo ./installer
   ```

   - Base domain: `homelab.raaedkabir.com`
   - Dashboard domain: `pangolin.homelab.raaedkabir.com` (the default)
   - Install Gerbil for tunneling: yes
   - Install Docker if it asks

   If `./installer` is missing, first boot may still be running (check with `cloud-init status --wait`). Otherwise if the installer is still missing, run `curl -fsSL https://static.pangolin.net/get-installer.sh | bash`.

4. Open `https://pangolin.homelab.raaedkabir.com/auth/initial-setup` and create the admin account with the setup token from the installer output (also in `sudo docker compose logs pangolin`). The Let's Encrypt certificate can take a few minutes to be issued.

5. In the dashboard, create a Newt site and run Newt on TrueNAS as a custom app using the Docker Compose snippet the dashboard shows. Then add a resource for each TrueNAS service that you want to expose.

