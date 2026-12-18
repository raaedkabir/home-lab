# Route 53 DDNS

This Docker Compose stack keeps the `nas.raaedkabir.com` A record on the public IPv4 address of the home network. The CDK app in the repo root creates the hosted zone and the `route53-ddns` IAM user that the updater uses. GitHub Actions builds the image of the updater and pushes it to GHCR as `ghcr.io/raaedkabir/route53-ddns`.

## What the updater does

- Every 300 seconds (`CHECK_INTERVAL`, minimum 60), it gets the public IPv4 address from `https://ipv4.myexternalip.com/raw`. That site allows 30 requests a minute. If it fails, the updater tries `https://ipv4.icanhazip.com`, then `https://api.ipify.org`. To use other URLs, set `IP_URL` to a list separated by commas. The updater tries them in order
- It reads the A record of each name in `RECORD_NAMES` from Route 53, and it UPSERTs the records that are wrong or missing in one change batch. Route 53 is the source of truth, so the updater keeps no state, and a restart or a manual edit is safe
- It does not change alias records. It rejects answers that are not public IPv4 addresses, for example a captive portal page or a carrier-grade NAT address
- It logs when the public IP address changes, when it changes a record, and when a check fails

## Deployment steps

1. Publish the image: push this folder to `main` on GitHub. The `route53-ddns` workflow runs the tests, then pushes the image. The first time, make the package public: on GitHub, open the `route53-ddns` package, then Package settings, and change the visibility to Public. GitHub creates new packages as private, and the NAS cannot pull a private image without a login.

2. Deploy the CDK stack in the repo root (see the root `README.md`). Its outputs have the zone ID and the command that creates the access key.

3. On the NAS, create a Docker Compose stack with the name `route53-ddns` from `compose.yaml`. The stack needs no other files.

4. In the `.env` file of the stack, set the variables from `.env.example`:

   - `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`: the output of `aws iam create-access-key --user-name route53-ddns`
   - `HOSTED_ZONE_ID`: the `HostedZoneId` output of the CDK stack
   - `RECORD_NAMES`: `nas.raaedkabir.com`

5. In the folder of the stack, run the updater once. This checks the settings, and it creates the A record if the record does not exist. The exit code is 0 if the check succeeds:

   ```zsh
   docker compose run --rm route53-ddns --once
   ```

6. Start the stack: `docker compose up -d`.

## Notes

- Keep the updater on a normal Docker network. With `network_mode: service:<VPN container>`, or on a host whose traffic goes through a VPN, the IP lookup sites report the address of the VPN, and the record points to the VPN.
- `RECORD_NAMES` can contain only names from `ddnsRecordNames` in `lib/settings.ts` in the repo root. The IAM policy refuses other names. It also refuses `*.nas.raaedkabir.com`, which the CDK stack owns.
- To see the changes without making them, add `--dry-run`: `docker compose run --rm route53-ddns --once --dry-run`.
- To run the updater without Docker, install [uv](https://docs.astral.sh/uv/), set the same environment variables, and run `uv run --no-dev r53_ddns.py` in this folder. uv installs the dependencies from `uv.lock`. Or run `uv run --directory <this folder> --no-dev r53_ddns.py --once` from cron.
- The `route53-ddns` workflow (`.github/workflows/route53-ddns.yml`) runs on each push to `main` that changes this folder. It runs the tests, then pushes the image with the tags `latest` and `sha-<commit>`. To test a branch, start the workflow by hand on that branch. That run pushes only the `sha-<commit>` tag, so `latest` stays on `main`. To roll back, set the image in `compose.yaml` to a `sha-<commit>` tag.
- To get a newer image on the NAS, run `docker compose pull && docker compose up -d`.
- To build the image on your computer, run `docker build -t route53-ddns .` in this folder.
- `.dockerignore` sends only `pyproject.toml`, `uv.lock`, and `r53_ddns.py` to the image build, so `.env` is never in the image.
- To change a dependency, run `uv add` or `uv remove` in this folder. They update `pyproject.toml` and `uv.lock`. The image build stops if `uv.lock` does not match `pyproject.toml`.
- The updater calls Route 53, whose API calls count as us-east-1. If an SCP or IAM policy denies other regions, see the notes in the root `README.md`.
- To run the tests, which use moto and not AWS:

  ```zsh
  uv run pytest
  ```

  uv installs the dependencies from `uv.lock`, with the test tools in the `dev` group.
